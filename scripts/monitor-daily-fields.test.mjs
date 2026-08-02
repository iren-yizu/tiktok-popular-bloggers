import assert from 'node:assert/strict';
import test from 'node:test';
import { failedMetricFields, successfulMetricFields } from './monitor-daily-fields.mjs';

const ids = { viral10k: '10', viral30k: '30', viral100k: '100' };

test('successfulMetricFields writes only the three current metrics', () => {
  const fields = successfulMetricFields(ids, {
    viral10kCount: 2,
    viral30kCount: 1,
    viral100kCount: 0,
  });

  assert.deepEqual(fields, { 10: 2, 30: 1, 100: 0 });
});

test('failedMetricFields clears only the three current metrics', () => {
  assert.deepEqual(failedMetricFields(ids), { 10: null, 30: null, 100: null });
});
