import { compactTextValue } from './monitor-metrics.mjs';
import { createRecords, deleteRecords, listFields, listRecords } from './monitor-lark.mjs';

function fieldId(fieldsByName, name) {
  const field = fieldsByName.get(name);
  if (!field) throw new Error(`Missing Feishu field: ${name}`);
  return field.id;
}

export function clipQueueRecordsFromSource(records, ids) {
  return records
    .filter((record) => compactTextValue(record.values[ids.needsEditing]) === '是')
    .map((record) => {
      const priority = compactTextValue(record.values[ids.priority]);
      if (!priority) throw new Error(`Editing row ${record.recordId} has no clip priority`);
      return {
        accountId: compactTextValue(record.values[ids.account]),
        nickname: compactTextValue(record.values[ids.nickname]),
        profileUrl: compactTextValue(record.values[ids.profileUrl]),
        priority,
      };
    });
}

export async function rebuildDailyClipQueue(config, sourceRecords, sourceIds) {
  const targetConfig = config.dailyClipTarget;
  if (!targetConfig?.baseToken || !targetConfig.tableId) throw new Error('Missing dailyClipTarget configuration');
  const { byName } = await listFields(targetConfig);
  const targetIds = {
    sequence: fieldId(byName, '序号'),
    account: fieldId(byName, '原博主id'),
    nickname: fieldId(byName, '昵称'),
    profileUrl: fieldId(byName, '主页链接'),
    priority: fieldId(byName, '剪辑优先级'),
  };
  const queueRecords = clipQueueRecordsFromSource(sourceRecords, sourceIds);
  const existingRecords = await listRecords(targetConfig, [targetIds.sequence]);
  await deleteRecords(targetConfig, existingRecords.map((record) => record.recordId));
  await createRecords(targetConfig, queueRecords.map((record) => ({
    [targetIds.account]: record.accountId,
    [targetIds.nickname]: record.nickname,
    [targetIds.profileUrl]: record.profileUrl,
    [targetIds.priority]: [record.priority],
  })));
  return { cleared: existingRecords.length, created: queueRecords.length };
}
