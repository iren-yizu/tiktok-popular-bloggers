import { normalizeAccountId } from './monitor-metrics.mjs';

export function duplicateSelections(selectedRecords, allRecords, ids) {
  const firstRecordByAccount = new Map();
  const sortedRecords = [...allRecords].sort((left, right) => Number(left.values[ids.seq]) - Number(right.values[ids.seq]));
  for (const record of sortedRecords) {
    const accountId = normalizeAccountId(record.values[ids.account]);
    if (accountId && !firstRecordByAccount.has(accountId)) firstRecordByAccount.set(accountId, record);
  }
  return selectedRecords.flatMap((record) => {
    const accountId = normalizeAccountId(record.values[ids.account]);
    const originalRecord = firstRecordByAccount.get(accountId);
    if (!accountId || !originalRecord || originalRecord.recordId === record.recordId) return [];
    return [{
      record,
      accountId,
      originalRecord,
      originalSeq: Number(originalRecord.values[ids.seq]),
    }];
  });
}
