const expectedApiCallsPerAccount = 2;

function roundedCost(value) {
  return Number(value.toFixed(12));
}

export function costConfigurationError({ tikhubUnitCost, maxCostMultiplier }) {
  if (!Number.isFinite(tikhubUnitCost) || tikhubUnitCost <= 0) {
    return `TikHub 单次 API 调用成本 tikhubUnitCost 必须是有限正数，当前值：${String(tikhubUnitCost)}`;
  }
  if (!Number.isFinite(maxCostMultiplier) || maxCostMultiplier <= 0 || maxCostMultiplier > 3) {
    return `成本上限倍数 maxCostMultiplier 必须是有限正数且不大于 3，当前值：${String(maxCostMultiplier)}`;
  }
  return '';
}

export function assertValidCostConfiguration(config) {
  const error = costConfigurationError(config);
  if (error) throw new Error(error);
}

export class CostProtectionError extends Error {
  constructor({ actualCost, estimatedCost, maxAllowedCost }) {
    super(`下一次 API 调用将超过成本上限：实际成本 ${actualCost}，预计成本 ${estimatedCost}，上限 ${maxAllowedCost}`);
    this.name = 'CostProtectionError';
    this.actualCost = actualCost;
    this.estimatedCost = estimatedCost;
    this.maxAllowedCost = maxAllowedCost;
  }
}

export function createTikHubCostGuard({ accountCount, tikhubUnitCost, maxCostMultiplier }) {
  const estimatedCost = roundedCost(accountCount * expectedApiCallsPerAccount * tikhubUnitCost);
  const maxAllowedCost = roundedCost(estimatedCost * maxCostMultiplier);
  let actualCost = 0;

  return {
    beforeApiCall() {
      const nextCost = roundedCost(actualCost + tikhubUnitCost);
      if (nextCost > maxAllowedCost) {
        throw new CostProtectionError({ actualCost, estimatedCost, maxAllowedCost });
      }
      actualCost = nextCost;
    },
    summary() {
      return { estimatedCost, actualCost, maxAllowedCost };
    },
  };
}

export function estimateTikHubCost({
  accountCount,
  cachedAccountCount = 0,
  tikhubUnitCost,
  maxCostMultiplier,
}) {
  if (!Number.isInteger(cachedAccountCount) || cachedAccountCount < 0 || cachedAccountCount > accountCount) {
    throw new Error(
      `cachedAccountCount 必须是大于等于 0 且不大于 accountCount 的整数，当前值：${String(cachedAccountCount)}`,
    );
  }

  const estimatedApiCalls = accountCount * expectedApiCallsPerAccount - cachedAccountCount;
  const estimatedCost = roundedCost(estimatedApiCalls * tikhubUnitCost);
  const maxAllowedCost = roundedCost(
    accountCount * expectedApiCallsPerAccount * tikhubUnitCost * maxCostMultiplier,
  );
  return {
    estimatedApiCalls,
    estimatedCost,
    maxAllowedCost,
  };
}

export function costProtectionPauseUpdates(groups, ids, error) {
  const reason = `成本保护暂停：实际成本 ${error.actualCost}，预计成本 ${error.estimatedCost}，上限 ${error.maxAllowedCost}`;
  return groups.flatMap((group) => group.records.map((record) => ({
    recordId: record.recordId,
    fields: costProtectionPausedFields(ids, reason),
  })));
}
import { costProtectionPausedFields } from './monitor-daily-fields.mjs';
