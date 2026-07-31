import { compactTextValue, datePart, selectValue } from './monitor-metrics.mjs';
import { createRecords, deleteRecords, listFields, listRecords } from './monitor-lark.mjs';

function fieldId(fieldsByName, name) {
  const field = fieldsByName.get(name);
  if (!field) throw new Error(`Missing Feishu field: ${name}`);
  return field.id;
}

export function clipPriorityFromCounts(record, ids) {
  if (Number(record.values[ids.viral100k] || 0) > 0) return '100k，一级优先';
  if (Number(record.values[ids.viral30k] || 0) > 0) return '30k，二级优先';
  if (Number(record.values[ids.viral10k] || 0) > 0) return '10k，三级优先';
  return '';
}

export function clipQueueRecordsFromSource(records, ids, today) {
  return records
    .filter((record) => datePart(record.values[ids.date]) === datePart(today))
    .filter((record) => selectValue(record.values[ids.runStatus]) === '成功')
    .filter((record) => compactTextValue(record.values[ids.needsEditing]) === '是')
    .map((record) => {
      const priority = clipPriorityFromCounts(record, ids);
      if (!priority) throw new Error(`Editing row ${record.recordId} has no qualifying viral count`);
      return {
        accountId: compactTextValue(record.values[ids.account]),
        profileUrl: compactTextValue(record.values[ids.profileUrl]),
        priority,
      };
    });
}

export async function rebuildDailyClipQueue(config, sourceRecords, sourceIds, today) {
  const targetConfig = config.dailyClipTarget;
  if (!targetConfig?.baseToken || !targetConfig.tableId) throw new Error('Missing dailyClipTarget configuration');
  const { byName } = await listFields(targetConfig);
  const targetIds = {
    sequence: fieldId(byName, '序号'),
    account: fieldId(byName, '原博主id'),
    profileUrl: fieldId(byName, '原博主主页链接'),
    priority: fieldId(byName, '剪辑优先级'),
  };
  const queueRecords = clipQueueRecordsFromSource(sourceRecords, sourceIds, today);
  const existingRecords = await listRecords(targetConfig, [targetIds.sequence]);
  await deleteRecords(targetConfig, existingRecords.map((record) => record.recordId));
  await createRecords(targetConfig, queueRecords.map((record) => ({
    [targetIds.account]: record.accountId,
    [targetIds.profileUrl]: record.profileUrl,
    [targetIds.priority]: [record.priority],
  })));
  return { cleared: existingRecords.length, created: queueRecords.length };
}
