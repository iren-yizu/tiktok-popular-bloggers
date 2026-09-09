import { assertValidCostConfiguration, estimateTikHubCost } from './monitor-cost-protection.mjs';
import { findGlobalDuplicateBlocks, groupRecordsByAccount } from './monitor-dedup.mjs';
import { validateProfileMonitorInput } from './monitor-profile-input.mjs';
import { canReviewMonitor } from './monitor-selection.mjs';

function fieldId(fieldsByName, name) {
  const field = fieldsByName.get(name);
  if (!field) throw new Error(`Missing Feishu field: ${name}`);
  return field.id;
}

export function createReviewPreflight({
  records,
  allRecords = records,
  ids,
  config,
  secUserIds = new Map(),
}) {
  assertValidCostConfiguration(config);
  const selectedRecords = records.filter((record) => canReviewMonitor(
    record.values[ids.monitoringStatus],
    record.values[ids.monitoringAdvice],
  ));
  const limitedRecords = selectedRecords.slice(0, config.maxRecordsPerRun || 300);
  const duplicateBlocks = findGlobalDuplicateBlocks({
    allRecords,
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
  const validRecords = inputResults
    .filter(({ validation }) => validation.valid)
    .map(({ record }) => record);
  const { duplicateRows } = groupRecordsByAccount(
    validRecords,
    (record) => record.values[ids.account],
  );
  const { groups } = groupRecordsByAccount(
    validRecords.filter((record) => !blockedRecords.has(record)),
    (record) => record.values[ids.account],
  );
  const pendingUniqueAccounts = groups.filter((group) => group.records.length === 1).length;
  const cachedUniqueAccounts = groups.filter(
    (group) => group.records.length === 1 && secUserIds.get(group.accountId),
  ).length;
  const uncachedUniqueAccounts = pendingUniqueAccounts - cachedUniqueAccounts;
  const cost = estimateTikHubCost({
    accountCount: pendingUniqueAccounts,
    cachedAccountCount: cachedUniqueAccounts,
    tikhubUnitCost: config.tikhubUnitCost,
    maxCostMultiplier: config.maxCostMultiplier,
  });

  return {
    reviewPreflight: true,
    selectedRows: selectedRecords.length,
    limitedRows: limitedRecords.length,
    truncatedRows: selectedRecords.length - limitedRecords.length,
    needsCorrectionRows: invalidInputs.length,
    duplicateRows,
    duplicateAccountsBlocked: duplicateBlocks.duplicateAccountsBlocked,
    duplicateRowsBlocked: duplicateBlocks.duplicateRowsBlocked,
    pendingUniqueAccounts,
    cachedUniqueAccounts,
    uncachedUniqueAccounts,
    estimatedTikHubApiCalls: cost.estimatedApiCalls,
    estimatedCost: cost.estimatedCost,
    maxAllowedCost: cost.maxAllowedCost,
  };
}

export async function readReviewPreflight({ config, listFields, listRecords, secUserIds = new Map() }) {
  assertValidCostConfiguration(config);
  const { byName } = await listFields(config);
  const ids = {
    seq: fieldId(byName, '序号'),
    account: fieldId(byName, '原博主id（自填）'),
    profileLink: fieldId(byName, '主页链接（自填）'),
    bloggerType: fieldId(byName, '博主类型（自填）'),
    note: fieldId(byName, '备注（自填）'),
    monitoringStatus: fieldId(byName, '监控状态'),
    monitoringAdvice: fieldId(byName, '监控建议'),
  };
  const allRecords = config.viewId
    ? await listRecords({ ...config, viewId: undefined }, [ids.account])
    : null;
  const records = await listRecords(config, Object.values(ids));
  return createReviewPreflight({ records, allRecords: allRecords || records, ids, config, secUserIds });
}
