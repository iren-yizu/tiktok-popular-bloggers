import test from 'node:test';
import assert from 'node:assert/strict';
import * as monitorLark from './monitor-lark.mjs';

test('record listing omits view-id when the table has no configured view', () => {
  assert.equal(typeof monitorLark.recordListArguments, 'function');
  const args = monitorLark.recordListArguments({ baseToken: 'base', tableId: 'tblTarget' }, ['fldSeq'], 0);

  assert.equal(args.includes('--view-id'), false);
  assert.deepEqual(args.slice(args.indexOf('--limit'), args.indexOf('--field-id')), [
    '--limit', '200', '--offset', '0', '--format', 'json',
  ]);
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
