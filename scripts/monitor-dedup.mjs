import { normalizeAccountId } from './monitor-metrics.mjs';
import { MONITORING_STATUS_LABELS } from './monitor-option-labels.mjs';

// A5: 按归一化后的账号给行分组，同名账号只抓一次 TikHub，结果复制到组内所有行。
export function groupRecordsByAccount(records, getAccount) {
  const groups = [];
  const byAccount = new Map();
  let countedRows = 0;
  for (const record of records) {
    const account = normalizeAccountId(getAccount(record));
    if (!account) continue;
    countedRows += 1;
    let group = byAccount.get(account);
    if (!group) {
      group = { accountId: account, records: [] };
      byAccount.set(account, group);
      groups.push(group);
    }
    group.records.push(record);
  }
  return {
    groups,
    duplicateRows: countedRows - groups.length,
    duplicateGroups: groups.filter((group) => group.records.length > 1),
  };
}

export function findGlobalDuplicateBlocks({ allRecords, scopedRecords, getAccount }) {
  const { duplicateGroups } = groupRecordsByAccount(allRecords, getAccount);
  const duplicateAccountIds = new Set(duplicateGroups.map((group) => group.accountId));
  const blockedGroupsByAccount = new Map();
  const blockedRecords = [];

  for (const record of scopedRecords) {
    const accountId = normalizeAccountId(getAccount(record));
    if (!accountId || !duplicateAccountIds.has(accountId)) continue;

    let group = blockedGroupsByAccount.get(accountId);
    if (!group) {
      group = { accountId, records: [] };
      blockedGroupsByAccount.set(accountId, group);
    }
    group.records.push(record);
    blockedRecords.push(record);
  }

  const blockedGroups = [...blockedGroupsByAccount.values()];
  return {
    blockedGroups,
    blockedRecords,
    duplicateAccountsBlocked: blockedGroups.length,
    duplicateRowsBlocked: blockedRecords.length,
  };
}

export function duplicateAccountPauseUpdates(duplicateGroups, ids) {
  return duplicateGroups.flatMap((group) => group.records.map((record) => ({
    recordId: record.recordId,
    fields: {
      [ids.monitoringStatus]: MONITORING_STATUS_LABELS.paused,
      [ids.failReason]: `重复账号 ID：@${group.accountId}；等待人工确认`,
    },
  })));
}

export function duplicateAccountUpdatesForRun(
  duplicateGroups,
  ids,
  { review = false, excludedRecordIds = [] } = {},
) {
  if (review) return [];
  const excluded = new Set(excludedRecordIds);
  return duplicateAccountPauseUpdates(duplicateGroups, ids)
    .filter((update) => !excluded.has(update.recordId));
}
