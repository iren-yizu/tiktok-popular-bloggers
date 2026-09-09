import { unlinkSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analysisBatchForRun } from './candidate-analysis-trigger.mjs';
import { launchCandidateAnalysis } from './candidate-analysis-launcher.mjs';
import { assertCandidateWritesPersisted } from './candidate-write-verification.mjs';
import { classifyError } from './error-classify.mjs';
import {
  candidateRecordFields,
  candidateNotificationMark,
  candidateUpserts,
  candidatesFromProfiles,
  duplicateCandidateIdentities,
  expireableCandidates,
  latestVideoCreateTime,
  monitoringAdvice,
  nextConsecutiveNo100k,
} from './monitor-candidates.mjs';
import {
  correctionRecordFields,
  failedRecordFields,
  successfulMetricFields,
} from './monitor-daily-fields.mjs';
import {
  CostProtectionError,
  assertValidCostConfiguration,
  costProtectionPauseUpdates,
  createTikHubCostGuard,
} from './monitor-cost-protection.mjs';
import {
  duplicateAccountUpdatesForRun,
  findGlobalDuplicateBlocks,
  groupRecordsByAccount,
} from './monitor-dedup.mjs';
import { createRecords, getRecordsById, listFields, listRecords, readJsonFile, updateRecords } from './monitor-lark.mjs';
import { metricsFromVideos, normalizeAccountId, todayDateTime } from './monitor-metrics.mjs';
import { validateProfileMonitorInput } from './monitor-profile-input.mjs';
import { parseMonitorRunArguments } from './monitor-run-arguments.mjs';
import { acquireMonitorRunLock } from './monitor-run-lock.mjs';
import {
  CANDIDATE_STATUS_LABELS,
  MONITORING_STATUS_LABELS,
  canonicalSelectLabel,
} from './monitor-option-labels.mjs';
import { canDailyMonitor, canReviewMonitor } from './monitor-selection.mjs';
import { candidateSummary, legacyPausedStillContinuous, reviewedPreviouslyPaused } from './monitor-summary.mjs';
import { redactSensitiveText } from './sensitive-text.mjs';
import { envValue } from './tikhub-env.mjs';
import {
  readSecUserIds,
  SecUserIdCacheWriteError,
  writeSecUserIds,
} from './tikhub-sec-user-id-cache.mjs';
import { readTikHubProfile } from './tikhub-profile-reader.mjs';
import {
  assertPersistedTierCounts,
  assertPersistedTrackingFields,
  previousMetricAndDateUpdates,
  writeVerificationFailureReason,
} from './monitor-write-verification.mjs';

const args = parseMonitorRunArguments(process.argv.slice(2));
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = args.config || 'config/tikhub-monitor.config.json';
const config = await readJsonFile(path.resolve(configPath));
assertValidCostConfiguration(config);
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const runDirectory = path.join(process.cwd(), 'tmp', 'monitor-runs', runId);
const secUserIdsPath = path.join(process.cwd(), 'tmp', 'tikhub-sec-user-ids.json');
const lockPath = path.join(process.cwd(), 'tmp', 'monitor-runs', 'active.lock');
const runStartedAt = Date.now();
await mkdir(runDirectory, { recursive: true });
const runLock = await acquireMonitorRunLock(lockPath, runId);
let runLockReleased = false;
process.once('exit', () => {
  if (!runLockReleased) unlinkSync(lockPath);
});

function readTimestampCell(value) {
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return value;
}

function fieldId(fieldsByName, name) {
  const field = fieldsByName.get(name);
  if (!field) throw new Error(`Missing Feishu field: ${name}`);
  return field.id;
}

function shouldRun(record, fieldIds) {
  const seq = Number(record.values[fieldIds.seq]);
  const monitoringStatus = record.values[fieldIds.monitoringStatus];
  const recordMonitoringAdvice = record.values[fieldIds.monitoringAdvice];
  const allowed = args.review
    ? canReviewMonitor(monitoringStatus, recordMonitoringAdvice)
    : canDailyMonitor(monitoringStatus, recordMonitoringAdvice, args.resumeCostProtection);
  if (!allowed) return false;
  if (args.seqs.length > 0 && !args.seqs.includes(seq)) return false;
  if (Number.isFinite(args.seqStart) && seq < args.seqStart) return false;
  if (Number.isFinite(args.seqEnd) && seq > args.seqEnd) return false;
  return true;
}

function shortReason(error) {
  return redactSensitiveText(error?.message || error).slice(0, 500);
}

const { byName } = await listFields(config);
const ids = {
  seq: fieldId(byName, '序号'),
  account: fieldId(byName, '原博主id（自填）'),
  profileLink: fieldId(byName, '主页链接（自填）'),
  bloggerType: fieldId(byName, '博主类型（自填）'),
  note: fieldId(byName, '备注（自填）'),
  viral100k: fieldId(byName, '24h内100k爆款数'),
  viral300k: fieldId(byName, '24h内300k爆款数'),
  viral500k: fieldId(byName, '24h内500k爆款数'),
  updatedDate: fieldId(byName, '更新日期'),
  status: fieldId(byName, '运行状态'),
  failReason: fieldId(byName, '失败原因'),
  viralLinks: fieldId(byName, '爆款视频链接'),
  monitoringStatus: fieldId(byName, '监控状态'),
  monitoringAdvice: fieldId(byName, '监控建议'),
  consecutiveNo100k: fieldId(byName, '连续无100k+次数'),
  latestVideoPublishedAt: fieldId(byName, '最新视频发布时间'),
};
const candidateWorkflowEnabled = !args.review;
let candidateConfig;
let candidateIds;
let existingCandidates = [];
if (candidateWorkflowEnabled) {
  if (!config.candidateTableId) throw new Error('Missing candidateTableId in monitor config');
  candidateConfig = { ...config, tableId: config.candidateTableId, viewId: undefined };
  const { byName: candidateFieldsByName } = await listFields(candidateConfig);
  candidateIds = {
    videoId: fieldId(candidateFieldsByName, '视频 ID'),
    account: fieldId(candidateFieldsByName, '原博主 ID'),
    bloggerType: fieldId(candidateFieldsByName, '博主类型'),
    title: fieldId(candidateFieldsByName, '原始标题'),
    videoLink: fieldId(candidateFieldsByName, '视频链接'),
    publishedAt: fieldId(candidateFieldsByName, '发布时间'),
    duration: fieldId(candidateFieldsByName, '时长'),
    playCount: fieldId(candidateFieldsByName, '播放量'),
    note: fieldId(candidateFieldsByName, '备注快照'),
    suggestedStatus: fieldId(candidateFieldsByName, '建议状态'),
    firstFoundAt: fieldId(candidateFieldsByName, '首次发现时间'),
    lastReminderAt: fieldId(candidateFieldsByName, '最后提醒时间'),
    confirmedAt: fieldId(candidateFieldsByName, '确认时间'),
    entryBasis: fieldId(candidateFieldsByName, '入选依据'),
    analysisStatus: fieldId(candidateFieldsByName, '分析状态'),
  };
}
const allAccountRecords = args.markNotified
  ? []
  : config.viewId
    ? await listRecords({ ...config, viewId: undefined }, [ids.account])
    : null;
const records = args.markNotified ? [] : await listRecords(config, [...new Set(Object.values(ids))]);
if (candidateWorkflowEnabled) {
  existingCandidates = (await listRecords(candidateConfig, [
    candidateIds.videoId,
    candidateIds.videoLink,
    candidateIds.suggestedStatus,
    candidateIds.firstFoundAt,
    candidateIds.lastReminderAt,
    candidateIds.analysisStatus,
  ])).map((record) => ({
    recordId: record.recordId,
    videoId: record.values[candidateIds.videoId],
    videoLink: record.values[candidateIds.videoLink],
    suggestedStatus: canonicalSelectLabel(record.values[candidateIds.suggestedStatus]),
    firstFoundAt: readTimestampCell(record.values[candidateIds.firstFoundAt]),
    lastReminderAt: readTimestampCell(record.values[candidateIds.lastReminderAt]),
    analysisStatus: canonicalSelectLabel(record.values[candidateIds.analysisStatus]),
  }));
}
const selectedRecords = records.filter((record) => shouldRun(record, ids));
const limitedRecords = selectedRecords.slice(0, config.maxRecordsPerRun || 300);
const duplicateBlocks = findGlobalDuplicateBlocks({
  allRecords: allAccountRecords || records,
  scopedRecords: limitedRecords,
  getAccount: (record) => record.values[ids.account],
});
const blockedRecords = new Set(duplicateBlocks.blockedRecords);
const inputResults = limitedRecords.map((record) => ({
  record,
  validation: validateProfileMonitorInput({
    account: record.values[ids.account],
    profileLink: record.values[ids.profileLink],
    bloggerType: record.values[ids.bloggerType],
    note: record.values[ids.note],
  }),
}));
const invalidInputs = inputResults.filter(({ validation }) => !validation.valid);
const correctionUpdates = invalidInputs.map(({ record, validation }) => ({
  recordId: record.recordId,
  fields: correctionRecordFields(ids, validation.reason),
}));
const validRecords = inputResults
  .filter(({ record, validation }) => validation.valid && !blockedRecords.has(record))
  .map(({ record }) => record);
const { groups: groupedRecords } = groupRecordsByAccount(
  validRecords,
  (record) => record.values[ids.account],
);
const duplicateUpdates = duplicateAccountUpdatesForRun(duplicateBlocks.blockedGroups, ids, {
  review: args.review,
  excludedRecordIds: invalidInputs.map(({ record }) => record.recordId),
});
if (correctionUpdates.length + duplicateUpdates.length > 0) {
  await updateRecords(config, [...correctionUpdates, ...duplicateUpdates]);
}
const groups = groupedRecords.filter((group) => group.records.length === 1);
const costGuard = createTikHubCostGuard({
  accountCount: groups.length,
  tikhubUnitCost: config.tikhubUnitCost,
  maxCostMultiplier: config.maxCostMultiplier,
});
let apiToken;
let secUserIds;

async function refreshGroup(group) {
  const seqs = group.records.map((record) => Number(record.values[ids.seq]));
  try {
    const queryTimeMs = Date.now();
    const profile = await readTikHubProfile(group.accountId, {
      apiToken,
      secUserIds,
      onApiCall: () => costGuard.beforeApiCall(),
      onSecUserIdResolved: () => writeSecUserIds(secUserIdsPath, secUserIds),
    });
    const metrics = metricsFromVideos(profile.videos, { queryTimeMs });
    metrics.viralLinks = (metrics.qualifyingVideos || []).map((video) => video.videoLink).filter(Boolean);
    const latestCreateTime = latestVideoCreateTime(profile.videos);
    const record = group.records[0];
    const consecutiveNo100k = nextConsecutiveNo100k({
      previousConsecutiveNo100k: record.values[ids.consecutiveNo100k],
      has100kVideo: metrics.qualifyingVideos.length > 0,
      previousSuccessfulAt: record.values[ids.updatedDate],
      nowMs: queryTimeMs,
    });
    const fields = successfulMetricFields(ids, metrics, '');
    fields[ids.consecutiveNo100k] = consecutiveNo100k;
    if (latestCreateTime !== null) fields[ids.latestVideoPublishedAt] = latestCreateTime * 1000;
    if (args.review) {
      fields[ids.monitoringAdvice] = monitoringAdvice({
        consecutiveNo100k,
        latestVideoCreateTime: latestCreateTime === null ? null : latestCreateTime * 1000,
        nowMs: queryTimeMs,
      });
    } else if (
      args.resumeCostProtection
      && canonicalSelectLabel(record.values[ids.monitoringStatus]) === MONITORING_STATUS_LABELS.costProtection
    ) {
      fields[ids.monitoringStatus] = MONITORING_STATUS_LABELS.active;
    }
    return {
      group,
      seqs,
      accountId: group.accountId,
      status: '成功',
      fields,
      metrics,
      videos: profile.videos,
      queryTimeMs,
    };
  } catch (error) {
    if (error instanceof CostProtectionError || error instanceof SecUserIdCacheWriteError) throw error;
    return {
      group,
      seqs,
      accountId: group.accountId,
      status: '待重试',
      kind: classifyError(error),
      reason: shortReason(error),
    };
  }
}

const results = [];
const runMode = args.review ? 'review' : 'daily';
let retried = 0;
let permanentFailures = 0;
let totalSkippedVideos = 0;
let profileRowsWritten = 0;
let costProtectionError = null;
let firstUnprocessedGroupIndex = groups.length;
if (groups.length > 0) {
  const apiTokenPath = path.resolve(config.tikhubEnvPath || 'mishi.env');
  apiToken = envValue(await readFile(apiTokenPath, 'utf8'), 'TIKHUB_API_KEY');
  secUserIds = await readSecUserIds(secUserIdsPath);
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const group = groups[groupIndex];
    let result;
    try {
      result = await refreshGroup(group);
      console.log(`[${runMode}][${result.seqs.join(',')}] @${result.accountId} ${result.status}`);
      if (result.status === '待重试' && result.kind !== 'permanent') {
        retried += 1;
        result = await refreshGroup(group);
        console.log(`[${runMode}][${result.seqs.join(',')}] @${result.accountId} ${result.status}${result.reason ? `: ${result.reason}` : ''}`);
      }
    } catch (error) {
      if (error instanceof CostProtectionError) {
        costProtectionError = error;
        firstUnprocessedGroupIndex = groupIndex;
        break;
      }
      throw error;
    }
    results.push(result);
    if (result.status === '成功') {
      const previousUpdates = previousMetricAndDateUpdates(result.group.records, ids);
      const successfulUpdates = result.group.records.map((record) => ({
        recordId: record.recordId,
        fields: {
          ...result.fields,
          [ids.updatedDate]: todayDateTime(config.timezone || 'Asia/Shanghai'),
        },
      }));
      try {
        await updateRecords(config, successfulUpdates);
        const persistedRecords = await getRecordsById(
          config,
          successfulUpdates.map((update) => update.recordId),
          [...new Set(successfulUpdates.flatMap((update) => Object.keys(update.fields)))],
        );
        if (persistedRecords.length !== successfulUpdates.length) {
          throw new Error(`成功写回回读记录数不一致：预期 ${successfulUpdates.length}，实际 ${persistedRecords.length}`);
        }
        assertPersistedTierCounts(persistedRecords, ids, result.metrics.tierCounts);
        assertPersistedTrackingFields(persistedRecords, ids, successfulUpdates);
        totalSkippedVideos += result.metrics.skippedVideos || 0;
        profileRowsWritten += successfulUpdates.length;
        continue;
      } catch (error) {
        let failureReason = writeVerificationFailureReason(shortReason(error));
        try {
          await updateRecords(config, previousUpdates);
          profileRowsWritten += previousUpdates.length;
        } catch (rollbackError) {
          failureReason = writeVerificationFailureReason(shortReason(error), shortReason(rollbackError));
        }
        result.status = '待重试';
        result.kind = 'transient';
        result.reason = failureReason;
      }
    }
    if (result.kind === 'permanent') permanentFailures += 1;
    const reasonPrefix = result.kind === 'permanent' ? '疑似永久：' : '';
    const failed = failedRecordFields(ids, `${reasonPrefix}${result.reason}`);
    const failedUpdates = result.group.records.map((record) => ({ recordId: record.recordId, fields: failed }));
    await updateRecords(config, failedUpdates);
    profileRowsWritten += failedUpdates.length;
  }
}
if (groups.length > 0) await writeSecUserIds(secUserIdsPath, secUserIds);
const costProtectionUpdates = costProtectionError
  ? costProtectionPauseUpdates(groups.slice(firstUnprocessedGroupIndex), ids, costProtectionError)
  : [];
if (costProtectionUpdates.length > 0) {
  await updateRecords(config, costProtectionUpdates);
  profileRowsWritten += costProtectionUpdates.length;
}

let candidates = [];
let candidateChanges = { creates: [], updates: [], notifications: [] };
let candidateUpdates = [];
let candidateCreates = [];
let createdCandidateRecordIds = [];
let markedNotified = '';
if (candidateWorkflowEnabled) {
  const candidateNowMs = Date.now();
  if (args.markNotified) {
    const notificationUpdate = candidateNotificationMark(
      existingCandidates,
      args.markNotified,
      candidateIds.lastReminderAt,
      candidateNowMs,
    );
    await updateRecords(candidateConfig, [notificationUpdate]);
    markedNotified = args.markNotified;
  } else {
    candidates = candidatesFromProfiles(
      results
        .filter((result) => result.status === '成功')
        .map((result) => ({
          accountId: result.accountId,
          bloggerType: result.group.records[0].values[ids.bloggerType],
          note: result.group.records[0].values[ids.note],
          videos: result.videos,
          queryTimeMs: result.queryTimeMs,
        })),
      { nowMs: candidateNowMs },
    );
    candidateChanges = candidateUpserts(candidates, existingCandidates);
    const currentCandidateRecordIds = new Set(candidateChanges.updates.map((update) => update.recordId));
    candidateUpdates = [
      ...expireableCandidates(existingCandidates, { nowMs: candidateNowMs })
        .filter((candidate) => !currentCandidateRecordIds.has(candidate.recordId))
        .map((candidate) => ({
          recordId: candidate.recordId,
          fields: { [candidateIds.suggestedStatus]: CANDIDATE_STATUS_LABELS.expired },
        })),
      ...candidateChanges.updates.map((update) => ({
        recordId: update.recordId,
        fields: candidateRecordFields(candidateIds, update.candidate, {
          firstFoundAt: Number(update.existing.firstFoundAt) || candidateNowMs,
        }),
      })),
    ];
    candidateCreates = candidateChanges.creates.map((candidate) => ({
      fields: candidateRecordFields(candidateIds, candidate, {
        firstFoundAt: candidateNowMs,
      }),
    }));
    if (candidateUpdates.length > 0) await updateRecords(candidateConfig, candidateUpdates);
    if (candidateCreates.length > 0) {
      createdCandidateRecordIds = await createRecords(candidateConfig, candidateCreates);
    }
    const candidateWrites = [
      ...candidateUpdates,
      ...candidateCreates.map((record, index) => ({
        recordId: createdCandidateRecordIds[index], fields: record.fields,
      })),
    ];
    if (candidateWrites.length > 0) {
      const persistedCandidates = await getRecordsById(
        candidateConfig,
        candidateWrites.map(({ recordId }) => recordId),
        [...new Set(candidateWrites.flatMap(({ fields }) => Object.keys(fields)))],
      );
      assertCandidateWritesPersisted(persistedCandidates, candidateWrites);
    }
  }
}
let candidateAnalysis = { status: '未启用', recordCount: 0 };
if (candidateWorkflowEnabled && config.candidateAnalysisEnabled === true) {
  if (!path.isAbsolute(config.candidateAnalysisProfileRoot || '')) {
    throw new Error('candidateAnalysisProfileRoot 必须是绝对路径');
  }
  const job = analysisBatchForRun({
    command: 'daily-monitor-complete', review: args.review,
    markNotified: args.markNotified, candidateChanges, createdRecordIds: createdCandidateRecordIds,
    baseToken: config.baseToken, tableId: candidateConfig.tableId,
    batchId: randomUUID(),
  });
  if (job) {
    await launchCandidateAnalysis({
      profileRoot: config.candidateAnalysisProfileRoot, job, projectRoot,
    });
    candidateAnalysis = {
      status: '已排队', batchId: job.batchId, recordCount: job.records.length,
    };
  } else {
    candidateAnalysis = { status: '无需分析', recordCount: 0 };
  }
}
const candidateDetails = candidateSummary(candidates);
const pendingCandidateDetails = candidateSummary(candidateChanges.notifications);
const currentReviewRecords = args.review
  ? await listRecords(config, [ids.monitoringStatus, ids.monitoringAdvice])
  : [];
const reviewAdvice = args.review
  ? results
    .filter((result) => result.status === '成功')
    .flatMap((result) => result.group.records.map((record) => ({
      seq: Number(record.values[ids.seq]),
      accountId: result.accountId,
      advice: result.fields[ids.monitoringAdvice],
    })))
  : [];

const summary = {
  runDirectory,
  review: Boolean(args.review),
  reviewAdvice,
  reviewedPreviouslyPaused: args.review
    ? reviewedPreviouslyPaused(results, ids.monitoringAdvice)
    : 0,
  legacyPausedStillContinuous: legacyPausedStillContinuous({
    review: args.review,
    records: currentReviewRecords,
    monitoringStatusFieldId: ids.monitoringStatus,
    monitoringAdviceFieldId: ids.monitoringAdvice,
  }),
  selected: selectedRecords.length,
  processed: results.length,
  groups: groups.length,
  duplicateRowsPaused: duplicateUpdates.length,
  duplicateAccountsBlocked: duplicateBlocks.duplicateAccountsBlocked,
  duplicateRowsBlocked: duplicateBlocks.duplicateRowsBlocked,
  duplicateCandidateIdentities: duplicateCandidateIdentities(existingCandidates),
  rowsWritten: correctionUpdates.length + duplicateUpdates.length + profileRowsWritten + candidateUpdates.length + candidateCreates.length + Number(Boolean(markedNotified)),
  successful: results.filter((result) => result.status === '成功').length,
  needsCorrection: invalidInputs.map(({ record, validation }) => ({
    seq: Number(record.values[ids.seq]),
    accountId: normalizeAccountId(record.values[ids.account]),
    reason: validation.reason,
  })),
  retried,
  permanentFailures,
  skippedVideos: totalSkippedVideos,
  cost: costGuard.summary(),
  elapsedMs: Date.now() - runStartedAt,
  candidates: candidateDetails,
  candidateAnalysis,
  pendingCandidateGroups: pendingCandidateDetails.byBlogger,
  candidateNotificationStatus: !candidateWorkflowEnabled
    ? ''
    : markedNotified
      ? '仅记录提醒时间；脚本未发送 Hermes 消息'
      : '未发送：未配置 Hermes 消息适配器，最后提醒时间未更新',
  markedNotified,
  pendingCandidates: candidateChanges.notifications,
  pendingRetry: results
    .filter((result) => result.status === '待重试')
    .flatMap((result) => result.group.records.map((record) => ({
      seq: Number(record.values[ids.seq]),
      accountId: result.accountId,
      reason: result.reason,
    }))),
};
await writeFile(path.join(runDirectory, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
await runLock.release();
runLockReleased = true;
