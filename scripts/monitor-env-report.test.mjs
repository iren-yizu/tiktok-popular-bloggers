import assert from 'node:assert/strict';
import test from 'node:test';
import {
  monitorEnvironmentExitCode,
  monitorEnvironmentReport,
  safeEnvironmentErrorSummary,
} from './monitor-env-report.mjs';

test('monitorEnvironmentReport returns only a successful status and field list when ready', () => {
  const report = monitorEnvironmentReport({
    apiTokenConfigured: true,
    missingFields: [],
    schemaErrors: [],
    errorSummary: '',
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3,
  });

  assert.deepEqual(report, {
    ok: true,
    apiTokenConfigured: true,
    missingFields: [],
    schemaErrors: [],
    errorSummary: '',
  });
  assert.equal(monitorEnvironmentExitCode(report), 0);
});

test('monitorEnvironmentReport fails when credentials or required fields are missing', () => {
  const report = monitorEnvironmentReport({
    apiTokenConfigured: false,
    missingFields: ['监控状态'],
    schemaErrors: [],
    errorSummary: '',
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3,
  });

  assert.deepEqual(report, {
    ok: false,
    apiTokenConfigured: false,
    missingFields: ['监控状态'],
    schemaErrors: [],
    errorSummary: '未配置 TikHub API 密钥',
  });
  assert.equal(monitorEnvironmentExitCode(report), 1);
});

test('monitorEnvironmentReport rejects a missing TikHub unit cost instead of estimating one', () => {
  const report = monitorEnvironmentReport({
    apiTokenConfigured: true,
    missingFields: [],
    schemaErrors: [],
    errorSummary: '',
    tikhubUnitCost: 0,
    maxCostMultiplier: 3,
  });

  assert.deepEqual(report, {
    ok: false,
    apiTokenConfigured: true,
    missingFields: [],
    schemaErrors: [],
    errorSummary: 'TikHub 单次 API 调用成本 tikhubUnitCost 必须是有限正数，当前值：0',
  });
  assert.equal(monitorEnvironmentExitCode(report), 1);
});

test('monitorEnvironmentReport fails when a required field definition differs from the Profile schema', () => {
  const report = monitorEnvironmentReport({
    apiTokenConfigured: true,
    missingFields: [],
    schemaErrors: ['待剪辑清单.视频链接：style.type 应为 url，实际为 plain'],
    errorSummary: '',
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3,
  });

  assert.deepEqual(report, {
    ok: false,
    apiTokenConfigured: true,
    missingFields: [],
    schemaErrors: ['待剪辑清单.视频链接：style.type 应为 url，实际为 plain'],
    errorSummary: '',
  });
  assert.equal(monitorEnvironmentExitCode(report), 1);
});

test('monitorEnvironmentReport rejects a cost multiplier above the safety ceiling', () => {
  const report = monitorEnvironmentReport({
    apiTokenConfigured: true,
    missingFields: [],
    errorSummary: '',
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3.1,
  });

  assert.equal(report.ok, false);
  assert.equal(
    report.errorSummary,
    '成本上限倍数 maxCostMultiplier 必须是有限正数且不大于 3，当前值：3.1',
  );
  assert.equal(monitorEnvironmentExitCode(report), 1);
});

test('safeEnvironmentErrorSummary redacts credentials before they reach the report', () => {
  const summary = safeEnvironmentErrorSummary(
    new Error('lark-cli failed: --base-token base-secret; Bearer api-secret; token=other-secret'),
  );

  assert.equal(
    summary,
    'lark-cli failed: --base-token [redacted] Bearer [redacted] token=[redacted]',
  );
  assert.equal(summary.includes('secret'), false);
});

test('safeEnvironmentErrorSummary redacts camel-case Base tokens too', () => {
  const summary = safeEnvironmentErrorSummary(new Error('Base request failed: baseToken=base-secret'));

  assert.equal(summary, 'Base request failed: baseToken=[redacted]');
  assert.equal(summary.includes('secret'), false);
});
