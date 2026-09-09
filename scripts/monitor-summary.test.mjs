import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CANDIDATE_STATUS_LABELS,
  MONITORING_ADVICE_LABELS,
  MONITORING_STATUS_LABELS,
} from './monitor-option-labels.mjs';

const summary = await import('./monitor-summary.mjs').catch(() => ({}));

test('summarizes candidate categories and groups candidates by blogger', () => {
  assert.equal(typeof summary.candidateSummary, 'function');
  assert.deepEqual(summary.candidateSummary([
    { accountId: 'case-creator', bloggerType: '案件解说', videoId: 'case', suggestedStatus: CANDIDATE_STATUS_LABELS.confirm },
    { accountId: 'hot-creator', bloggerType: '热点新闻', videoId: 'hot', suggestedStatus: CANDIDATE_STATUS_LABELS.confirm },
    { accountId: 'daily-creator', bloggerType: '日常', videoId: 'daily', suggestedStatus: CANDIDATE_STATUS_LABELS.pending },
  ]), {
    total: 3,
    byCategory: { 案件: 1, 热点: 1, 其他: 1 },
    recommendedByCategory: { 案件: 1, 热点: 1, 其他: 0 },
    byBlogger: [
      {
        accountId: 'case-creator',
        bloggerType: '案件解说',
        candidates: [{ accountId: 'case-creator', bloggerType: '案件解说', videoId: 'case', suggestedStatus: CANDIDATE_STATUS_LABELS.confirm }],
      },
      {
        accountId: 'hot-creator',
        bloggerType: '热点新闻',
        candidates: [{ accountId: 'hot-creator', bloggerType: '热点新闻', videoId: 'hot', suggestedStatus: CANDIDATE_STATUS_LABELS.confirm }],
      },
      {
        accountId: 'daily-creator',
        bloggerType: '日常',
        candidates: [{ accountId: 'daily-creator', bloggerType: '日常', videoId: 'daily', suggestedStatus: CANDIDATE_STATUS_LABELS.pending }],
      },
    ],
  });
});

test('counts a legacy candidate confirmation in the same summary category', () => {
  assert.deepEqual(summary.candidateSummary([
    { accountId: 'legacy-case', bloggerType: '案件', suggestedStatus: '建议确认剪辑' },
  ]).recommendedByCategory, { 案件: 1, 热点: 0, 其他: 0 });
});

test('keeps the reviewedPreviouslyPaused summary for successful re-fetches of previously 暂不监控 accounts', () => {
  assert.equal(typeof summary.reviewedPreviouslyPaused, 'function');

  const monitoringAdviceFieldId = 'monitoring-advice';
  assert.equal(summary.reviewedPreviouslyPaused([
    {
      status: '成功',
      accountId: 'previously-paused',
      group: { records: [{ values: { [monitoringAdviceFieldId]: [MONITORING_ADVICE_LABELS.pause] } }] },
      fields: { [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.continue },
    },
    {
      status: '成功',
      accountId: 'newly-paused',
      group: { records: [{ values: { [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.continue } }] },
      fields: { [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.pause },
    },
    {
      status: '待重试',
      accountId: 'failed-paused',
      group: { records: [{ values: { [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.pause } }] },
      fields: { [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.continue },
    },
    {
      status: '成功',
      accountId: 'previously-paused',
      group: { records: [{ values: { [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.pause } }] },
      fields: { [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.continue },
    },
  ], monitoringAdviceFieldId), 1);
});

test('counts a legacy previously-paused advice value during review', () => {
  const monitoringAdviceFieldId = 'monitoring-advice';
  assert.equal(summary.reviewedPreviouslyPaused([{
    status: '成功',
    accountId: 'legacy-paused',
    group: { records: [{ values: { [monitoringAdviceFieldId]: '暂不监控' } }] },
  }], monitoringAdviceFieldId), 1);
});

test('counts every current-view legacy-paused record that remains 持续监控 after a review', () => {
  assert.equal(typeof summary.legacyPausedStillContinuous, 'function');

  const monitoringStatusFieldId = 'monitoring-status';
  const monitoringAdviceFieldId = 'monitoring-advice';
  const records = [
    {
      recordId: 'rec-successful',
      values: {
        [monitoringStatusFieldId]: [MONITORING_STATUS_LABELS.paused],
        [monitoringAdviceFieldId]: [MONITORING_ADVICE_LABELS.continue],
      },
    },
    {
      recordId: 'rec-unselected',
      values: {
        [monitoringStatusFieldId]: MONITORING_STATUS_LABELS.paused,
        [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.continue,
      },
    },
    {
      recordId: 'rec-failed-but-unchanged',
      values: {
        [monitoringStatusFieldId]: MONITORING_STATUS_LABELS.paused,
        [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.continue,
      },
    },
    {
      recordId: 'rec-input-corrected',
      values: {
        [monitoringStatusFieldId]: MONITORING_STATUS_LABELS.correction,
        [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.continue,
      },
    },
    {
      recordId: 'rec-cost-protected',
      values: {
        [monitoringStatusFieldId]: MONITORING_STATUS_LABELS.costProtection,
        [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.continue,
      },
    },
    {
      recordId: 'rec-newly-paused-advice',
      values: {
        [monitoringStatusFieldId]: MONITORING_STATUS_LABELS.paused,
        [monitoringAdviceFieldId]: MONITORING_ADVICE_LABELS.pause,
      },
    },
  ];

  assert.equal(summary.legacyPausedStillContinuous({
    review: true,
    records,
    monitoringStatusFieldId,
    monitoringAdviceFieldId,
  }), 3);
});

test('counts legacy paused-and-continuous labels during review', () => {
  assert.equal(summary.legacyPausedStillContinuous({
    review: true,
    monitoringStatusFieldId: 'monitoring-status',
    monitoringAdviceFieldId: 'monitoring-advice',
    records: [{
      values: {
        'monitoring-status': '暂停监控',
        'monitoring-advice': '持续监控',
      },
    }],
  }), 1);
});

test('returns zero legacy-paused migration candidates outside a review run', () => {
  assert.equal(summary.legacyPausedStillContinuous({
    review: false,
    monitoringStatusFieldId: 'monitoring-status',
    monitoringAdviceFieldId: 'monitoring-advice',
    records: [{
      recordId: 'rec-legacy-paused',
      status: '成功',
      values: {
        'monitoring-status': MONITORING_STATUS_LABELS.paused,
        'monitoring-advice': MONITORING_ADVICE_LABELS.continue,
      },
    }],
  }), 0);
});
