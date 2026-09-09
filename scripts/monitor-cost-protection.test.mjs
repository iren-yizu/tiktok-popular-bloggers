import assert from 'node:assert/strict';
import test from 'node:test';

import * as costProtection from './monitor-cost-protection.mjs';
import { MONITORING_STATUS_LABELS } from './monitor-option-labels.mjs';

test('cost guard stops the next TikHub call before it exceeds the configured ceiling', () => {
  assert.equal(typeof costProtection.createTikHubCostGuard, 'function');
  const guard = costProtection.createTikHubCostGuard({
    accountCount: 1,
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3,
  });

  for (let call = 0; call < 6; call += 1) guard.beforeApiCall();

  assert.throws(
    () => guard.beforeApiCall(),
    (error) => (
      error instanceof costProtection.CostProtectionError
      && error.actualCost === 0.06
      && error.estimatedCost === 0.02
      && /下一次 API 调用将超过成本上限/.test(error.message)
    ),
  );
  assert.deepEqual(guard.summary(), {
    estimatedCost: 0.02,
    actualCost: 0.06,
    maxAllowedCost: 0.06,
  });
});

test('cost estimate exposes the review preflight API-call count from the shared cost policy', () => {
  assert.equal(typeof costProtection.estimateTikHubCost, 'function');
  assert.deepEqual(costProtection.estimateTikHubCost({
    accountCount: 3,
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3,
  }), {
    estimatedApiCalls: 6,
    estimatedCost: 0.06,
    maxAllowedCost: 0.18,
  });
});

test('cost estimate subtracts cached accounts from baseline calls but keeps the conservative ceiling', () => {
  assert.deepEqual(costProtection.estimateTikHubCost({
    accountCount: 3,
    cachedAccountCount: 2,
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3,
  }), {
    estimatedApiCalls: 4,
    estimatedCost: 0.04,
    maxAllowedCost: 0.18,
  });
});

test('cost estimate rejects an invalid cached account count with its value', () => {
  for (const cachedAccountCount of [-1, 1.5, 4]) {
    assert.throws(
      () => costProtection.estimateTikHubCost({
        accountCount: 3,
        cachedAccountCount,
        tikhubUnitCost: 0.01,
        maxCostMultiplier: 3,
      }),
      new RegExp(`cachedAccountCount.*${String(cachedAccountCount).replace('.', '\\.')}`),
    );
  }
});

test('cost-protection pause updates preserve old metrics and dates for every unprocessed row', () => {
  assert.equal(typeof costProtection.costProtectionPauseUpdates, 'function');
  const error = new costProtection.CostProtectionError({
    actualCost: 0.06,
    estimatedCost: 0.02,
    maxAllowedCost: 0.06,
  });

  assert.deepEqual(
    costProtection.costProtectionPauseUpdates([
      { records: [{ recordId: 'record-1' }, { recordId: 'record-2' }] },
      { records: [{ recordId: 'record-3' }] },
    ], {
      viral100k: '100',
      viral300k: '300',
      viral500k: '500',
      monitoringStatus: 'monitoring-status',
      failReason: 'reason',
    }, error),
    [
      {
        recordId: 'record-1',
        fields: {
          'monitoring-status': MONITORING_STATUS_LABELS.costProtection,
          reason: '成本保护暂停：实际成本 0.06，预计成本 0.02，上限 0.06',
        },
      },
      {
        recordId: 'record-2',
        fields: {
          'monitoring-status': MONITORING_STATUS_LABELS.costProtection,
          reason: '成本保护暂停：实际成本 0.06，预计成本 0.02，上限 0.06',
        },
      },
      {
        recordId: 'record-3',
        fields: {
          'monitoring-status': MONITORING_STATUS_LABELS.costProtection,
          reason: '成本保护暂停：实际成本 0.06，预计成本 0.02，上限 0.06',
        },
      },
    ],
  );
});
