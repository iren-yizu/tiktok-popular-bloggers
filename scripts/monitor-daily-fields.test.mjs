import assert from 'node:assert/strict';
import test from 'node:test';
import { successfulMetricFields } from './monitor-daily-fields.mjs';

const ids = {
  viral50k: '50',
  viral100k: '100',
  viral300k: '300',
  viral1m: '1m',
  updatedDate: 'date',
};

test('successfulMetricFields writes daily thresholds and update date only', () => {
  const fields = successfulMetricFields(ids, {
    viral50kCount: 1,
    viral100kCount: 0,
    viral300kCount: 0,
    viral1mCount: 0,
  }, '2026-08-16 00:00:00');

  assert.deepEqual(fields, { 50: 1, 100: 0, 300: 0, '1m': 0, date: '2026-08-16 00:00:00' });
});
