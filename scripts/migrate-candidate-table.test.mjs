import assert from 'node:assert/strict';
import test from 'node:test';

import {
  backfillHistoricalCandidates,
  migrateCandidateFields,
} from './migrate-candidate-table.mjs';
import { candidateTableSchema } from './profile-schema.mjs';

const config = { baseToken: 'base-token', candidateTableId: 'candidate-table' };

function startingFields() {
  return candidateTableSchema.fields.slice(0, 13).map((field, index) => ({
    ...structuredClone(field),
    id: `fld${index}`,
    name: field.name === '时长' ? '视频时长' : field.name,
    ...(field.name === '建议状态' ? {
      options: [{ name: '建议确认剪辑' }, { name: '待定' }, { name: '已过期' }],
    } : {}),
  }));
}

function fakeFieldApi({ failCreateName, transientGetMisses = {} } = {}) {
  const fields = startingFields();
  const events = [];
  const runLark = async (args) => {
    const command = args[1];
    events.push({ command, args: [...args] });
    if (command === '+field-list') return { data: { fields: structuredClone(fields) } };
    if (command === '+field-get') {
      const id = args[args.indexOf('--field-id') + 1];
      if (transientGetMisses[id] > 0) {
        transientGetMisses[id] -= 1;
        throw new Error('code 800030201: not_found');
      }
      return { data: { field: structuredClone(fields.find((field) => field.id === id || field.name === id)) } };
    }
    if (command === '+field-update') {
      const id = args[args.indexOf('--field-id') + 1];
      Object.assign(fields.find((field) => field.id === id), JSON.parse(args[args.indexOf('--json') + 1]));
      return { data: {} };
    }
    if (command === '+field-create') {
      const definition = JSON.parse(args[args.indexOf('--json') + 1]);
      if (definition.name === failCreateName) throw new Error(`create failed: ${definition.name}`);
      fields.push({ ...definition, id: `fld${fields.length}` });
      return { data: {} };
    }
    throw new Error(`unexpected command: ${command}`);
  };
  return { events, fields, runLark };
}

test('field migration renames in place, creates only missing fields, verifies each write, and is idempotent', async () => {
  const fake = fakeFieldApi();

  const first = await migrateCandidateFields({ config, runLark: fake.runLark });
  const writes = fake.events.filter(({ command }) => ['+field-update', '+field-create'].includes(command));
  assert.equal(first.renamed, true);
  assert.equal(first.created.length, 11);
  assert.equal(fake.fields.length, 24);
  assert.equal(fake.fields.find(({ name }) => name === '时长').id, 'fld6');
  assert.equal(fake.fields.filter(({ name }) => name === '时长').length, 1);
  assert.equal(fake.fields.filter(({ name }) => name === '视频时长').length, 0);
  assert.equal(writes.length, 12);

  for (const write of writes) {
    const writeIndex = fake.events.indexOf(write);
    assert.equal(fake.events[writeIndex + 1].command, '+field-get');
  }
  const rename = writes.find(({ command }) => command === '+field-update');
  assert.ok(rename.args.includes('--yes'));
  assert.equal(rename.args[rename.args.indexOf('--field-id') + 1], 'fld6');

  const formulaWrite = writes.find(({ args }) => args.some((value) => value.includes('播放量显示')));
  assert.ok(formulaWrite.args.includes('--i-have-read-guide'));
  const formulaDefinition = JSON.parse(formulaWrite.args[formulaWrite.args.indexOf('--json') + 1]);
  assert.equal(formulaDefinition.type, 'formula');
  assert.equal(typeof formulaDefinition.expression, 'string');
  assert.equal('formula' in formulaDefinition, false);

  const eventCount = fake.events.length;
  const second = await migrateCandidateFields({ config, runLark: fake.runLark });
  assert.deepEqual(second, { renamed: false, created: [] });
  assert.deepEqual(fake.events.slice(eventCount).map(({ command }) => command), ['+field-list']);
});

test('field migration retries only transient field visibility failures', async () => {
  const fake = fakeFieldApi({ transientGetMisses: { 入选依据: 2 } });
  let waits = 0;
  const result = await migrateCandidateFields({
    config,
    runLark: fake.runLark,
    waitForVisibility: async () => { waits += 1; },
  });
  assert.equal(result.created.length, 11);
  assert.equal(waits, 2);
  assert.equal(fake.events.filter(({ command }) => command === '+field-create').length, 11);
});

test('field migration fails immediately and does not continue after a write failure', async () => {
  const fake = fakeFieldApi({ failCreateName: '入选依据' });
  await assert.rejects(
    migrateCandidateFields({ config, runLark: fake.runLark }),
    /create failed: 入选依据/,
  );
  const creates = fake.events.filter(({ command }) => command === '+field-create');
  assert.equal(creates.length, 1);
});

test('historical backfill is local-only, verifies readback, and becomes a no-op', async () => {
  const names = ['视频 ID', '视频链接', '播放量', '时长', '入选依据', '分析状态', '分析说明'];
  const fields = names.map((name, index) => ({ id: `fld-${index}`, name }));
  const ids = Object.fromEntries(fields.map(({ id, name }) => [name, id]));
  const records = [
    { recordId: 'recOne', values: {
      [ids['视频 ID']]: 'video-1', [ids['视频链接']]: 'https://example.com/1',
      [ids['播放量']]: 168580, [ids['时长']]: '80',
    } },
    { recordId: 'recTwo', values: {
      [ids['视频 ID']]: 'video-2', [ids['视频链接']]: 'https://example.com/2',
      [ids['播放量']]: 116176, [ids['时长']]: '时长缺失',
    } },
  ];
  const staleRecords = structuredClone(records);
  let updateCalls = 0;
  let readbackCalls = 0;
  let waits = 0;
  const listFields = async () => ({ fields, byName: new Map(fields.map((field) => [field.name, field])) });
  const listRecords = async () => structuredClone(records);
  const updateRecords = async (_candidateConfig, updates) => {
    updateCalls += 1;
    for (const update of updates) {
      Object.assign(records.find(({ recordId }) => recordId === update.recordId).values, update.fields);
    }
  };
  const getRecordsById = async (_candidateConfig, recordIds) => {
    readbackCalls += 1;
    if (readbackCalls === 1) return staleRecords;
    return structuredClone(records.filter(({ recordId }) => recordIds.includes(recordId))).map((record) => ({
      ...record,
      values: { ...record.values, [ids['分析状态']]: [record.values[ids['分析状态']]] },
    }));
  };
  const options = {
    config, listFields, listRecords, updateRecords, getRecordsById,
    waitForReadback: async () => { waits += 1; },
  };

  const first = await backfillHistoricalCandidates(options);
  assert.deepEqual(first, { updated: 2 });
  assert.equal(updateCalls, 1);
  assert.equal(readbackCalls, 2);
  assert.equal(waits, 1);
  assert.equal(records[0].values[ids['时长']], '1min20s');
  assert.equal(records[1].values[ids['时长']], '时长缺失');
  for (const record of records) {
    assert.equal(record.values[ids['入选依据']], '24h内｜10万+｜≥60秒/时长缺失｜有链接｜非置顶');
    assert.equal(record.values[ids['分析状态']], '待人工补充（缺封面/媒体/字幕）');
    assert.equal(record.values[ids['分析说明']], '历史候选无本轮 TikHub 同次响应，未补调接口');
  }

  const second = await backfillHistoricalCandidates(options);
  assert.deepEqual(second, { updated: 0 });
  assert.equal(updateCalls, 1);
  assert.equal(readbackCalls, 2);
});
