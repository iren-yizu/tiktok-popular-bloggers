import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MONITORING_ADVICE_LABELS,
  MONITORING_STATUS_LABELS,
} from './monitor-option-labels.mjs';

const selection = await import('./monitor-selection.mjs').catch(() => ({}));

test('selects cost-protection-paused records only after explicit manual resumption', () => {
  assert.equal(typeof selection.canMonitorStatus, 'function');
  assert.equal(selection.canMonitorStatus(MONITORING_STATUS_LABELS.active, false), true);
  assert.equal(selection.canMonitorStatus(MONITORING_STATUS_LABELS.costProtection, false), false);
  assert.equal(selection.canMonitorStatus(MONITORING_STATUS_LABELS.costProtection, true), true);
  assert.equal(selection.canMonitorStatus(MONITORING_STATUS_LABELS.paused, true), false);
});

test('selects daily monitoring records only when the runtime status and advice allow it', () => {
  assert.equal(typeof selection.canDailyMonitor, 'function');
  assert.equal(selection.canDailyMonitor(MONITORING_STATUS_LABELS.active, ''), true);
  assert.equal(selection.canDailyMonitor(
    MONITORING_STATUS_LABELS.active,
    MONITORING_ADVICE_LABELS.continue,
  ), true);
  assert.equal(selection.canDailyMonitor(
    MONITORING_STATUS_LABELS.active,
    MONITORING_ADVICE_LABELS.pause,
  ), false);
  assert.equal(selection.canDailyMonitor(
    MONITORING_STATUS_LABELS.active,
    MONITORING_ADVICE_LABELS.delete,
  ), false);
  assert.equal(selection.canDailyMonitor(
    MONITORING_STATUS_LABELS.paused,
    MONITORING_ADVICE_LABELS.continue,
  ), false);
  assert.equal(selection.canDailyMonitor(
    MONITORING_STATUS_LABELS.costProtection,
    MONITORING_ADVICE_LABELS.continue,
    false,
  ), false);
  assert.equal(selection.canDailyMonitor(
    MONITORING_STATUS_LABELS.costProtection,
    MONITORING_ADVICE_LABELS.continue,
    true,
  ), true);
  assert.equal(selection.canDailyMonitor(
    MONITORING_STATUS_LABELS.costProtection,
    MONITORING_ADVICE_LABELS.delete,
    true,
  ), false);
});

test('selects all reviewable advice states without considering runtime status', () => {
  assert.equal(typeof selection.canReviewMonitor, 'function');
  assert.equal(selection.canReviewMonitor(MONITORING_STATUS_LABELS.active, ''), true);
  assert.equal(selection.canReviewMonitor(
    MONITORING_STATUS_LABELS.costProtection,
    MONITORING_ADVICE_LABELS.continue,
  ), true);
  assert.equal(selection.canReviewMonitor(
    MONITORING_STATUS_LABELS.paused,
    MONITORING_ADVICE_LABELS.pause,
  ), true);
  assert.equal(selection.canReviewMonitor(
    MONITORING_STATUS_LABELS.active,
    MONITORING_ADVICE_LABELS.delete,
  ), false);
});

test('keeps legacy status and advice labels compatible with current selection rules', () => {
  assert.equal(selection.canMonitorStatus('监控中', false), true);
  assert.equal(selection.canMonitorStatus('成本保护暂停', true), true);
  assert.equal(selection.canDailyMonitor('监控中', '持续监控'), true);
  assert.equal(selection.canDailyMonitor('监控中', '暂不监控'), false);
  assert.equal(selection.canReviewMonitor('暂停监控', '暂不监控'), true);
  assert.equal(selection.canReviewMonitor('监控中', '建议删除'), false);
});
