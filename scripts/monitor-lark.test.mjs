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
