import path from 'node:path';
import { candidateTableSchema } from './profile-schema.mjs';
import {
  getRecordsById as getRecordsByIdFromBase,
  listFields as listFieldsFromBase,
  listRecords as listRecordsFromBase,
  readJsonFile,
  runLark as runLarkCli,
  updateRecords as updateRecordsInBase,
} from './monitor-lark.mjs';
const ENTRY_BASIS = '24h内｜10万+｜≥60秒/时长缺失｜有链接｜非置顶';
const HISTORICAL_STATUS = '待人工补充（缺封面/媒体/字幕）';
const HISTORICAL_EXPLANATION = '历史候选无本轮 TikHub 同次响应，未补调接口';
function candidateConfig(config) {
  if (!config.candidateTableId) throw new Error('Missing candidateTableId');
  return { ...config, tableId: config.candidateTableId, viewId: undefined };
}

function createDefinition(schemaField) {
  if (schemaField.type !== 'formula') return structuredClone(schemaField);
  const { formula, ...definition } = schemaField;
  return { ...definition, expression: formula };
}

function fieldFromGet(result, identifier) {
  const field = result?.data?.field ?? result?.data;
  if (!field || typeof field !== 'object' || !field.name) {
    throw new Error(`字段回读失败：${identifier}`);
  }
  return field;
}

function fieldArguments(command, config) {
  return [
    'base', command, '--as', 'user', '--base-token', config.baseToken,
    '--table-id', config.tableId,
  ];
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function verifyField(runLark, config, identifier, expected, waitForVisibility) {
  let result;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      result = await runLark([
        ...fieldArguments('+field-get', config), '--field-id', identifier, '--format', 'json',
      ]);
      break;
    } catch (error) {
      if (attempt === 6 || !/800030201|not_found/i.test(String(error))) throw error;
      await waitForVisibility(1000);
    }
  }
  const field = fieldFromGet(result, identifier);
  if (field.name !== expected.name || String(field.type) !== String(expected.type)) {
    throw new Error(
      `字段回读不一致：${identifier}；预期 ${expected.name}/${expected.type}，实际 ${field.name}/${field.type}`,
    );
  }
  return field;
}

export async function migrateCandidateFields({
  config, runLark = runLarkCli, waitForVisibility = wait,
}) {
  const target = candidateConfig(config);
  const listed = await runLark([...fieldArguments('+field-list', target), '--limit', '200']);
  const fields = listed?.data?.fields;
  if (!Array.isArray(fields)) throw new Error('候选表字段列表无效');
  const fieldsByName = new Map(fields.map((field) => [field.name, field]));
  let renamed = false;

  if (!fieldsByName.has('时长')) {
    const oldDuration = fieldsByName.get('视频时长');
    if (!oldDuration) throw new Error('找不到待原位重命名的“视频时长”字段');
    const definition = {
      name: '时长', type: oldDuration.type,
      ...(oldDuration.style ? { style: oldDuration.style } : {}),
    };
    await runLark([
      ...fieldArguments('+field-update', target), '--field-id', oldDuration.id,
      '--json', JSON.stringify(definition), '--yes',
    ]);
    const verified = await verifyField(
      runLark, target, oldDuration.id, definition, waitForVisibility,
    );
    fieldsByName.delete('视频时长');
    fieldsByName.set('时长', verified);
    renamed = true;
  }

  const created = [];
  for (const schemaField of candidateTableSchema.fields) {
    if (fieldsByName.has(schemaField.name)) continue;
    const definition = createDefinition(schemaField);
    const args = [...fieldArguments('+field-create', target), '--json', JSON.stringify(definition)];
    if (definition.type === 'formula') args.push('--i-have-read-guide');
    await runLark(args);
    const verified = await verifyField(
      runLark, target, definition.name, definition, waitForVisibility,
    );
    fieldsByName.set(definition.name, verified);
    created.push(definition.name);
  }
  return { renamed, created };
}

function durationDisplay(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return value;
  const seconds = Number(value.trim());
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes ? `${minutes}min${remainder}s` : `${remainder}s`;
}

function changedFields(record, ids) {
  const changed = {};
  const values = record.values;
  if (!values[ids.entryBasis]) changed[ids.entryBasis] = ENTRY_BASIS;
  const duration = durationDisplay(values[ids.duration]);
  if (duration !== values[ids.duration]) changed[ids.duration] = duration;
  if (!values[ids.analysisStatus]) {
    changed[ids.analysisStatus] = HISTORICAL_STATUS;
    changed[ids.analysisExplanation] = HISTORICAL_EXPLANATION;
  }
  return changed;
}

function cellMatches(actual, expected) {
  return actual === expected || (Array.isArray(actual) && actual.length === 1 && actual[0] === expected);
}

function updateMismatch(updates, readback) {
  const byId = new Map(readback.map((record) => [record.recordId, record]));
  for (const update of updates) {
    const actual = byId.get(update.recordId);
    if (!actual) return `历史回填回读缺少记录：${update.recordId}`;
    for (const [fieldId, expected] of Object.entries(update.fields)) {
      if (!cellMatches(actual.values[fieldId], expected)) {
        return `历史回填回读不一致：${update.recordId}/${fieldId}`;
      }
    }
  }
  return null;
}

export async function backfillHistoricalCandidates({
  config,
  listFields = listFieldsFromBase,
  listRecords = listRecordsFromBase,
  updateRecords = updateRecordsInBase,
  getRecordsById = getRecordsByIdFromBase,
  waitForReadback = wait,
}) {
  const target = candidateConfig(config);
  const { fields, byName } = await listFields(target);
  const required = ['时长', '入选依据', '分析状态', '分析说明'];
  for (const name of required) if (!byName.has(name)) throw new Error(`缺少候选字段：${name}`);
  const ids = {
    duration: byName.get('时长').id,
    entryBasis: byName.get('入选依据').id,
    analysisStatus: byName.get('分析状态').id,
    analysisExplanation: byName.get('分析说明').id,
  };
  const records = await listRecords(target, fields.map(({ id }) => id));
  const updates = records.map((record) => ({ recordId: record.recordId, fields: changedFields(record, ids) }))
    .filter(({ fields: changed }) => Object.keys(changed).length);
  if (!updates.length) return { updated: 0 };
  await updateRecords(target, updates);
  let mismatch;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const readback = await getRecordsById(
      target, updates.map(({ recordId }) => recordId), Object.values(ids),
    );
    mismatch = updateMismatch(updates, readback);
    if (!mismatch) return { updated: updates.length };
    if (attempt < 6) await waitForReadback(1000);
  }
  throw new Error(mismatch);
}

function optionValue(argv, name, fallback) {
  const index = argv.indexOf(name);
  return index === -1 ? fallback : argv[index + 1];
}

if (import.meta.url === `file:///${process.argv[1]?.replaceAll('\\', '/')}`) {
  const configPath = optionValue(process.argv, '--config', 'config/tikhub-monitor.config.json');
  const mode = optionValue(process.argv, '--mode', 'fields');
  const config = await readJsonFile(path.resolve(configPath));
  const result = mode === 'fields'
    ? await migrateCandidateFields({ config })
    : await backfillHistoricalCandidates({ config });
  console.log(JSON.stringify(result, null, 2));
}
