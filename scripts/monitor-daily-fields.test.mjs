import assert from 'node:assert/strict';
import test from 'node:test';
import { failedMetricFields, successfulMetricFields } from './monitor-daily-fields.mjs';

const ids = { viral50k: '50', viral100k: '100' };

test('successfulMetricFields writes only the 50k and 100k metrics', () => {
  const fields = successfulMetricFields(ids, {
    viral50kCount: 1,
    viral100kCount: 0,
  });

  assert.deepEqual(fields, { 50: 1, 100: 0 });
});

test('failedMetricFields clears only the 50k and 100k metrics', () => {
  assert.deepEqual(failedMetricFields(ids), { 50: null, 100: null });
});
