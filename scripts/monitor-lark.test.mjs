import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as monitorLark from './monitor-lark.mjs';

test('record listing omits view-id when the table has no configured view', () => {
  assert.equal(typeof monitorLark.recordListArguments, 'function');
  const args = monitorLark.recordListArguments({ baseToken: 'base', tableId: 'tblTarget' }, ['fldSeq'], 0);

  assert.equal(args.includes('--view-id'), false);
  assert.deepEqual(args.slice(args.indexOf('--limit'), args.indexOf('--field-id')), [
    '--limit', '200', '--offset', '0', '--format', 'json',
  ]);
});

test('record readback gets only requested records and metric fields', () => {
  assert.equal(typeof monitorLark.recordGetArguments, 'function');
  assert.deepEqual(
    monitorLark.recordGetArguments({ baseToken: 'base', tableId: 'tblTarget' }, ['recA', 'recB'], ['fld100', 'fld300']),
    [
      'base', '+record-get', '--as', 'user',
      '--base-token', 'base',
      '--table-id', 'tblTarget',
      '--record-id', 'recA',
      '--record-id', 'recB',
      '--field-id', 'fld100',
      '--field-id', 'fld300',
      '--format', 'json',
    ],
  );
});

test('batch update payload groups only record ids and requested field values', () => {
  assert.equal(typeof monitorLark.batchUpdatePayload, 'function');
  assert.deepEqual(monitorLark.batchUpdatePayload([
    { recordId: 'recA', fields: { fld50k: 1 } },
    { recordId: 'recB', fields: { fld50k: 0, fldDate: '2026-08-16 00:00:00' } },
  ]), {
    update_records: {
      recA: { fld50k: 1 },
      recB: { fld50k: 0, fldDate: '2026-08-16 00:00:00' },
    },
  });
});

test('batch create payload wraps field maps in create_records and splits writes into at most 200 records', () => {
  assert.equal(typeof monitorLark.batchCreatePayload, 'function');
  assert.equal(typeof monitorLark.recordBatches, 'function');
  const records = Array.from({ length: 201 }, (_, index) => ({ fields: { fldVideoId: `video-${index}` } }));

  assert.deepEqual(monitorLark.batchCreatePayload(records.slice(0, 2)), {
    create_records: [
      { fldVideoId: 'video-0' },
      { fldVideoId: 'video-1' },
    ],
  });
  assert.deepEqual(monitorLark.recordBatches(records).map((batch) => batch.length), [200, 1]);
});

test('created record ids require an exact valid record id list', () => {
  assert.equal(typeof monitorLark.createdRecordIds, 'function');
  assert.deepEqual(
    monitorLark.createdRecordIds({ data: { record_id_list: ['recA', 'rec123'] } }, 2),
    ['recA', 'rec123'],
  );
  assert.throws(
    () => monitorLark.createdRecordIds({ data: { record_id_list: ['recA'] } }, 2),
    /预期 2.*实际 1/u,
  );
  assert.throws(
    () => monitorLark.createdRecordIds({ data: { record_id_list: 'recA' } }, 1),
    /预期 1.*实际.*非数组/u,
  );
  assert.throws(
    () => monitorLark.createdRecordIds({ data: { record_id_list: ['recA', 'bad-id'] } }, 2),
    /预期 2.*实际 2.*索引 1.*bad-id/u,
  );
  for (const invalidRecordId of ['rec', 'rec bad', 'rec-bad']) {
    assert.throws(
      () => monitorLark.createdRecordIds({ data: { record_id_list: ['recA', invalidRecordId] } }, 2),
      new RegExp(`预期 2.*实际 2.*索引 1.*${invalidRecordId}`, 'u'),
    );
  }
});

test('create records returns valid ids in request order across batches without network', async () => {
  const fakeCliDirectory = await mkdtemp(path.join(tmpdir(), 'monitor-lark-test-'));
  const fakeCliPath = path.join(fakeCliDirectory, 'fake-lark-cli.mjs');
  const previousCliPath = process.env.LARK_CLI_JS;
  await writeFile(fakeCliPath, `
    import { readFileSync, unlinkSync } from 'node:fs';
    const jsonArgument = process.argv[process.argv.indexOf('--json') + 1].slice(1);
    const payload = JSON.parse(readFileSync(jsonArgument, 'utf8'));
    unlinkSync(jsonArgument);
    const record_id_list = payload.create_records.map((record) => \`rec\${record.sequence}\`);
    console.log(JSON.stringify({ data: { record_id_list } }));
  `);
  process.env.LARK_CLI_JS = fakeCliPath;
  try {
    const records = Array.from({ length: 201 }, (_, sequence) => ({ fields: { sequence } }));
    assert.deepEqual(
      await monitorLark.createRecords({ baseToken: 'base', tableId: 'table' }, records),
      records.map((_, sequence) => `rec${sequence}`),
    );
  } finally {
    if (previousCliPath === undefined) delete process.env.LARK_CLI_JS;
    else process.env.LARK_CLI_JS = previousCliPath;
    await rm(fakeCliDirectory, { recursive: true, force: true });
  }
});

test('create records returns an empty list without running lark for zero records', async () => {
  const fakeCliDirectory = await mkdtemp(path.join(tmpdir(), 'monitor-lark-zero-test-'));
  const markerPath = path.join(fakeCliDirectory, 'called.txt');
  const fakeCliPath = path.join(fakeCliDirectory, 'fake-lark-cli.mjs');
  const previousCliPath = process.env.LARK_CLI_JS;
  await writeFile(fakeCliPath, `
    import { writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(markerPath)}, 'called');
    console.log(JSON.stringify({ data: { record_id_list: [] } }));
  `);
  process.env.LARK_CLI_JS = fakeCliPath;
  try {
    assert.deepEqual(await monitorLark.createRecords({ baseToken: 'base', tableId: 'table' }, []), []);
    assert.equal(existsSync(markerPath), false);
  } finally {
    if (previousCliPath === undefined) delete process.env.LARK_CLI_JS;
    else process.env.LARK_CLI_JS = previousCliPath;
    await rm(fakeCliDirectory, { recursive: true, force: true });
  }
});
