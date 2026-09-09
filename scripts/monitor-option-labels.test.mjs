import assert from 'node:assert/strict';
import test from 'node:test';

import * as optionLabels from './monitor-option-labels.mjs';

const {
  CANDIDATE_STATUS_LABELS,
  MONITORING_ADVICE_LABELS,
  MONITORING_STATUS_LABELS,
  RUN_STATUS_LABELS,
  canonicalSelectLabel,
} = optionLabels;

test('exports the thirteen canonical select labels in exact order', () => {
  assert.equal(MONITORING_STATUS_LABELS.active, '监控中（正常执行）');
  assert.equal(MONITORING_STATUS_LABELS.paused, '暂停监控（人工/重复账号）');
  assert.equal(MONITORING_STATUS_LABELS.correction, '待修正（资料错误）');
  assert.equal(MONITORING_STATUS_LABELS.costProtection, '成本保护暂停（达到成本上限）');
  assert.equal(MONITORING_ADVICE_LABELS.continue, '持续监控（其余/数据不足）');
  assert.equal(MONITORING_ADVICE_LABELS.pause, '暂不监控（7个监控日无10万+）');
  assert.equal(MONITORING_ADVICE_LABELS.delete, '建议删除（15个自然日未发视频）');
  assert.equal(CANDIDATE_STATUS_LABELS.confirm, '建议确认剪辑（案件/热点20万+；其他30万+）');
  assert.equal(CANDIDATE_STATUS_LABELS.pending, '待定（10万+未达确认线）');
  assert.equal(CANDIDATE_STATUS_LABELS.expired, '已过期（发现超24小时）');
  assert.deepEqual(Object.entries(RUN_STATUS_LABELS || {}), [
    ['success', '成功（写回已验证）'],
    ['retry', '待重试（抓取/写回失败）'],
    ['writeFailure', '写入失败（当前未使用）'],
  ]);
  assert.equal(Object.isFrozen(RUN_STATUS_LABELS), true);
});

test('maps all thirteen legacy select labels to their canonical values', () => {
  const legacyMappings = new Map([
    ['监控中', MONITORING_STATUS_LABELS.active],
    ['暂停监控', MONITORING_STATUS_LABELS.paused],
    ['待修正', MONITORING_STATUS_LABELS.correction],
    ['成本保护暂停', MONITORING_STATUS_LABELS.costProtection],
    ['持续监控', MONITORING_ADVICE_LABELS.continue],
    ['暂不监控', MONITORING_ADVICE_LABELS.pause],
    ['建议删除', MONITORING_ADVICE_LABELS.delete],
    ['建议确认剪辑', CANDIDATE_STATUS_LABELS.confirm],
    ['待定', CANDIDATE_STATUS_LABELS.pending],
    ['已过期', CANDIDATE_STATUS_LABELS.expired],
    ['成功', RUN_STATUS_LABELS.success],
    ['待重试', RUN_STATUS_LABELS.retry],
    ['写入失败', RUN_STATUS_LABELS.writeFailure],
  ]);

  assert.equal(legacyMappings.size, 13);

  for (const [legacyLabel, canonicalLabel] of legacyMappings) {
    assert.equal(canonicalSelectLabel(legacyLabel), canonicalLabel);
  }
});

test('normalizes a one-element select array and surrounding whitespace', () => {
  assert.equal(canonicalSelectLabel(['  暂不监控  ']), MONITORING_ADVICE_LABELS.pause);
});

test('rejects a multi-element select array and identifies the conflicting values', () => {
  assert.throws(
    () => canonicalSelectLabel(['成功', '待重试']),
    /成功.*待重试/,
  );
});

test('keeps a current label unchanged after trimming', () => {
  assert.equal(
    canonicalSelectLabel(`  ${CANDIDATE_STATUS_LABELS.confirm}  `),
    CANDIDATE_STATUS_LABELS.confirm,
  );
});

test('returns an empty string for empty input', () => {
  assert.equal(canonicalSelectLabel('   '), '');
  assert.equal(canonicalSelectLabel([]), '');
});

test('keeps an unknown label unchanged after trimming', () => {
  assert.equal(canonicalSelectLabel('  未知状态  '), '未知状态');
});
