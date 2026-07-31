import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readTikTokProfile } from './tiktok-profile-reader.mjs';
import { rebuildDailyClipQueue } from './monitor-clip-queue.mjs';
import { duplicateSelections } from './monitor-dedupe.mjs';
import { failureStatusFromReason } from './monitor-failure.mjs';
import { deleteRecords, listFields, listRecords, readJsonFile, updateRecord, uploadAttachment } from './monitor-lark.mjs';
import {
  compactTextValue,
  datePart,
  metricsFromVideos,
  nicknameFromProfile,
  normalizeAccountId,
  selectValue,
  shouldInitializeProfile,
  shouldRefreshProfileMetadata,
  todayDateTime,
} from './monitor-metrics.mjs';
import { wait } from './monitor-cdp.mjs';

const args = parseArgs(process.argv.slice(2));
const configPath = args.config || 'config/monitor.config.json';
const config = await readJsonFile(path.resolve(configPath));
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const runDirectory = path.join(process.cwd(), 'tmp', 'monitor-runs', runId);
await mkdir(runDirectory, { recursive: true });

function parseArgs(argv) {
  const parsed = { seqs: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--seq') parsed.seqs.push(Number(argv[++index]));
    else if (item === '--seq-start') parsed.seqStart = Number(argv[++index]);
    else if (item === '--seq-end') parsed.seqEnd = Number(argv[++index]);
    else if (item === '--config') parsed.config = argv[++index];
    else if (item === '--only-needs-run') parsed.onlyNeedsRun = true;
    else if (item === '--force') parsed.force = true;
    else throw new Error(`Unknown argument ${item}`);
  }
  return parsed;
}

function fieldId(fieldsByName, name, required = false) {
  const field = fieldsByName.get(name);
  if (!field && required) throw new Error(`Missing Feishu field: ${name}`);
  return field?.id || null;
}

const { byName } = await listFields(config);
const ids = {
  seq: fieldId(byName, '序号', true),
  account: fieldId(byName, '原博主id', true),
  avatar: fieldId(byName, '原博主头像'),
  date: fieldId(byName, '日期', true),
  profileUrl: fieldId(byName, '原博主主页链接', true),
  followers: fieldId(byName, '原博主粉丝数', true),
  likes: fieldId(byName, '点赞量', true),
  frequency: fieldId(byName, '原博主更新频率', true),
  nickname: fieldId(byName, '原博主昵称', true),
  viral10k: fieldId(byName, '24h内10k爆款数', true),
  viral30k: fieldId(byName, '24h内30k爆款数', true),
  viral100k: fieldId(byName, '24h内100k爆款数', true),
  needsEditing: fieldId(byName, '今日是否剪辑', true),
  priority: fieldId(byName, '剪辑优先级', true),
  runStatus: fieldId(byName, '运行状态', true),
  monitorStatus: fieldId(byName, '监控状态'),
  failureReason: fieldId(byName, '失败原因', true),
};
const projection = [...new Set(Object.values(ids).filter(Boolean))];
const records = await listRecords(config, projection);
const today = todayDateTime(config.timezone);
const selectedRecords = records.filter((record) => shouldRun(record, ids, today));
const duplicateRecords = duplicateSelections(selectedRecords, records, ids);
const duplicateRecordIds = new Set(duplicateRecords.map((item) => item.record.recordId));
const runnableRecords = selectedRecords.filter((record) => !duplicateRecordIds.has(record.recordId));
const limitedRecords = runnableRecords.slice(0, config.maxRecordsPerRun || 300);
const results = [];

function shouldRun(record, fieldIds, todayValue) {
  const seq = Number(record.values[fieldIds.seq]);
  const account = normalizeAccountId(record.values[fieldIds.account]);
  if (!account) return false;
  if (args.seqs.length > 0 && !args.seqs.includes(seq)) return false;
  if (Number.isFinite(args.seqStart) && seq < args.seqStart) return false;
  if (Number.isFinite(args.seqEnd) && seq > args.seqEnd) return false;
  const monitorStatus = selectValue(record.values[fieldIds.monitorStatus]);
  if ((config.skipMonitorStatuses || []).includes(monitorStatus)) return false;
  if (args.force || !args.onlyNeedsRun) return true;
  const runDate = datePart(record.values[fieldIds.date]);
  const runStatus = selectValue(record.values[fieldIds.runStatus]);
  return runDate !== datePart(todayValue) || runStatus !== '成功';
}

function safeField(fields, id, value) {
  if (id) fields[id] = value;
}

async function writeFailure(record, failureStatus, reason) {
  const fields = {};
  safeField(fields, ids.date, today);
  safeField(fields, ids.runStatus, failureStatus.runStatus);
  if (failureStatus.monitorStatus) safeField(fields, ids.monitorStatus, failureStatus.monitorStatus);
  safeField(fields, ids.failureReason, reason.slice(0, 160));
  await updateRecord(config, record.recordId, fields);
}

await deleteRecords(config, duplicateRecords.map((duplicate) => duplicate.record.recordId));
for (const duplicate of duplicateRecords) {
  const seq = Number(duplicate.record.values[ids.seq]);
  console.log(`[${seq}] @${duplicate.accountId} duplicate of seq ${duplicate.originalSeq}`);
  results.push({ seq, accountId: duplicate.accountId, status: '已删除重复行', originalSeq: duplicate.originalSeq });
}

for (const record of limitedRecords) {
  const seq = Number(record.values[ids.seq]);
  const accountId = normalizeAccountId(record.values[ids.account]);
  console.log(`[${seq}] @${accountId}`);
  try {
    const avatarValue = record.values[ids.avatar];
    const hasAvatar = Array.isArray(avatarValue) && avatarValue.length > 0;
    const profile = await readTikTokProfile(accountId, { ...config, skipAvatarScreenshot: hasAvatar }, runDirectory);
    await writeFile(path.join(runDirectory, accountId, 'profile.json'), JSON.stringify(profile, null, 2));
    if (profile.accountMissing) throw new Error('账号不存在');
    if (profile.privateAccount) throw new Error('访问受限');
    if (profile.videoLoadFailed) throw new Error('视频加载失败');
    if (profile.videoStatsIncomplete) throw new Error('视频播放量读取失败');

    const metrics = metricsFromVideos(profile.videos, config.timezone);
    const initializeProfile = shouldInitializeProfile(record.values[ids.profileUrl], record.values[ids.runStatus]);
    const refreshProfileMetadata = initializeProfile || shouldRefreshProfileMetadata(
      record.values[ids.profileUrl], new Date(), config.timezone, config.weeklyProfileRefreshWeekday,
    );
    const fields = {};
    safeField(fields, ids.date, today);
    safeField(fields, ids.viral10k, metrics.viral10kCount);
    safeField(fields, ids.viral30k, metrics.viral30kCount);
    safeField(fields, ids.viral100k, metrics.viral100kCount);
    safeField(fields, ids.runStatus, '成功');
    safeField(fields, ids.failureReason, null);
    if (initializeProfile) {
      safeField(fields, ids.profileUrl, profile.profileUrl);
      safeField(fields, ids.nickname, nicknameFromProfile(profile));
    }
    if (refreshProfileMetadata) {
      safeField(fields, ids.followers, profile.followerCount || null);
      safeField(fields, ids.likes, profile.likeCount || null);
      safeField(fields, ids.frequency, [metrics.updateFrequency]);
    }
    await updateRecord(config, record.recordId, fields);

    if (initializeProfile && ids.avatar && (!Array.isArray(avatarValue) || avatarValue.length === 0) && profile.avatarScreenshotPath) {
      await uploadAttachment(config, record.recordId, ids.avatar, profile.avatarScreenshotPath);
    }
    results.push({ seq, accountId, status: '成功', ...metrics });
  } catch (error) {
    const reason = error.message || String(error);
    const failureStatus = failureStatusFromReason(reason);
    await writeFailure(record, failureStatus, reason);
    results.push({ seq, accountId, status: failureStatus.runStatus, reason });
  }
  await wait(config.delayBetweenProfilesMs || 4500);
}

const refreshedRecords = await listRecords(config, projection);
const clipQueue = await rebuildDailyClipQueue(config, refreshedRecords, ids, today);
await writeFile(path.join(runDirectory, 'summary.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify({
  runDirectory,
  selected: selectedRecords.length,
  duplicates: duplicateRecords.length,
  runnable: runnableRecords.length,
  processed: results.length,
  clipQueue,
  results,
}, null, 2));
