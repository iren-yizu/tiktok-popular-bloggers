import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MONITORING_ADVICE_LABELS,
  MONITORING_STATUS_LABELS,
  RUN_STATUS_LABELS,
} from './monitor-option-labels.mjs';

const verification = await import('./monitor-write-verification.mjs').catch(() => ({}));

test('rejects a successful write whose readback does not match the three tier counts', () => {
  assert.equal(typeof verification.assertPersistedTierCounts, 'function');
  const ids = { viral100k: '100', viral300k: '300', viral500k: '500' };

  assert.throws(
    () => verification.assertPersistedTierCounts([
      { recordId: 'rec-1', values: { 100: 1, 300: 0, 500: 1 } },
    ], ids, { viral100k: 1, viral300k: 1, viral500k: 1 }),
    /rec-1 三档爆款数回读不一致.*24h内300k爆款数 预期 1，实际 0/,
  );
});

test('rejects an empty tier-count readback when zero was written while accepting actual zero', () => {
  const ids = { viral100k: '100', viral300k: '300', viral500k: '500' };
  const tierCounts = { viral100k: 0, viral300k: 0, viral500k: 0 };

  assert.throws(
    () => verification.assertPersistedTierCounts([
      { recordId: 'rec-1', values: { 100: null, 300: 0, 500: 0 } },
    ], ids, tierCounts),
    /rec-1 三档爆款数回读不一致：24h内100k爆款数 预期 0，实际/,
  );
  assert.doesNotThrow(() => verification.assertPersistedTierCounts([
    { recordId: 'rec-1', values: { 100: 0, 300: 0, 500: 0 } },
  ], ids, tierCounts));
});

test('captures all successful-write tracking fields before a write attempt for rollback', () => {
  assert.equal(typeof verification.previousMetricAndDateUpdates, 'function');
  const ids = {
    viral100k: '100',
    viral300k: '300',
    viral500k: '500',
    updatedDate: 'date',
    consecutiveNo100k: 'consecutive',
    latestVideoPublishedAt: 'latest',
    monitoringAdvice: 'advice',
    monitoringStatus: 'monitoring-status',
    status: 'status',
    failReason: 'reason',
    viralLinks: 'links',
  };

  assert.deepEqual(verification.previousMetricAndDateUpdates([
    {
      recordId: 'rec-one',
      values: {
        100: 2,
        300: 3,
        500: 4,
        date: '2026-09-06 00:00:00',
        consecutive: 4,
        latest: 1757116800000,
        advice: [MONITORING_ADVICE_LABELS.continue],
        'monitoring-status': [MONITORING_STATUS_LABELS.active],
        status: [RUN_STATUS_LABELS.success],
        reason: '旧失败原因',
        links: '[查看视频](https://www.tiktok.com/@before/video/1)',
      },
    },
    { recordId: 'rec-two', values: { 100: 0, 300: 0, 500: 0, date: undefined } },
  ], ids), [
    {
      recordId: 'rec-one',
      fields: {
        100: 2,
        300: 3,
        500: 4,
        date: '2026-09-06 00:00:00',
        consecutive: 4,
        latest: 1757116800000,
        advice: MONITORING_ADVICE_LABELS.continue,
        'monitoring-status': MONITORING_STATUS_LABELS.active,
        status: RUN_STATUS_LABELS.success,
        reason: '旧失败原因',
        links: '[查看视频](https://www.tiktok.com/@before/video/1)',
      },
    },
    {
      recordId: 'rec-two',
      fields: {
        100: 0,
        300: 0,
        500: 0,
        date: null,
        consecutive: null,
        latest: null,
        advice: null,
        'monitoring-status': null,
        status: null,
        reason: null,
        links: null,
      },
    },
  ]);
});

test('normalizes legacy status and advice values when constructing rollback updates', () => {
  const ids = {
    viral100k: '100',
    viral300k: '300',
    viral500k: '500',
    updatedDate: 'date',
    consecutiveNo100k: 'consecutive',
    latestVideoPublishedAt: 'latest',
    monitoringAdvice: 'advice',
    monitoringStatus: 'monitoring-status',
    status: 'status',
    failReason: 'reason',
    viralLinks: 'links',
  };

  const [update] = verification.previousMetricAndDateUpdates([{
    recordId: 'rec-legacy',
    values: {
      advice: ['暂不监控'],
      'monitoring-status': ['监控中'],
      status: ['待重试'],
      reason: '上次抓取失败',
    },
  }], ids);

  assert.equal(update.fields.advice, MONITORING_ADVICE_LABELS.pause);
  assert.equal(update.fields['monitoring-status'], MONITORING_STATUS_LABELS.active);
  assert.equal(update.fields.status, RUN_STATUS_LABELS.retry);
  assert.equal(update.fields.reason, '上次抓取失败');
});

test('rejects a mismatched viral-link readback while retaining the original link in rollback payload', () => {
  const rollbackIds = {
    viral100k: '100',
    viral300k: '300',
    viral500k: '500',
    updatedDate: 'date',
    consecutiveNo100k: 'consecutive',
    latestVideoPublishedAt: 'latest',
    monitoringAdvice: 'advice',
    monitoringStatus: 'monitoring-status',
    status: 'status',
    failReason: 'reason',
    viralLinks: 'links',
  };
  const originalLink = '[查看视频](https://www.tiktok.com/@before/video/1)';
  const replacementLink = '[查看视频](https://www.tiktok.com/@after/video/2)';
  const rollbackUpdates = verification.previousMetricAndDateUpdates([{
    recordId: 'rec-1',
    values: {
      100: 1,
      300: 0,
      500: 0,
      date: '2026-09-07 00:00:00',
      consecutive: 0,
      latest: 1788710400000,
      advice: [MONITORING_ADVICE_LABELS.continue],
      'monitoring-status': [MONITORING_STATUS_LABELS.active],
      status: [RUN_STATUS_LABELS.success],
      reason: '旧失败原因',
      links: originalLink,
    },
  }], rollbackIds);

  assert.deepEqual(rollbackUpdates, [{
    recordId: 'rec-1',
    fields: {
      100: 1,
      300: 0,
      500: 0,
      date: '2026-09-07 00:00:00',
      consecutive: 0,
      latest: 1788710400000,
      advice: MONITORING_ADVICE_LABELS.continue,
      'monitoring-status': MONITORING_STATUS_LABELS.active,
      status: RUN_STATUS_LABELS.success,
      reason: '旧失败原因',
      links: originalLink,
    },
  }]);
  assert.throws(
    () => verification.assertPersistedTrackingFields([{
      recordId: 'rec-1',
      values: { links: replacementLink },
    }], { viralLinks: 'links' }, [{
      recordId: 'rec-1',
      fields: { links: originalLink },
    }]),
    /rec-1 追踪字段回读不一致：爆款视频链接 预期 \[查看视频\]\(https:\/\/www\.tiktok\.com\/@before\/video\/1\)，实际 \[查看视频\]\(https:\/\/www\.tiktok\.com\/@after\/video\/2\)/,
  );
});

test('rejects a successful write whose run-status readback changed to retry', () => {
  assert.throws(
    () => verification.assertPersistedTrackingFields([{
      recordId: 'rec-1',
      values: { status: RUN_STATUS_LABELS.retry },
    }], { status: 'status' }, [{
      recordId: 'rec-1',
      fields: { status: RUN_STATUS_LABELS.success },
    }]),
    /rec-1 追踪字段回读不一致：运行状态 预期 成功（写回已验证），实际 待重试（抓取\/写回失败）/,
  );
});

test('rejects a successful write whose cleared failure reason remains in readback', () => {
  assert.throws(
    () => verification.assertPersistedTrackingFields([{
      recordId: 'rec-1',
      values: { reason: '上次抓取失败' },
    }], { failReason: 'reason' }, [{
      recordId: 'rec-1',
      fields: { reason: '' },
    }]),
    /rec-1 追踪字段回读不一致：失败原因 预期 ，实际 上次抓取失败/,
  );
});

test('rejects a multi-value run-status readback and identifies the conflicting values', () => {
  assert.throws(
    () => verification.assertPersistedTrackingFields([{
      recordId: 'rec-1',
      values: { status: ['成功', '待重试'] },
    }], { status: 'status' }, [{
      recordId: 'rec-1',
      fields: { status: RUN_STATUS_LABELS.success },
    }]),
    /成功.*待重试/,
  );
});

test('rejects a multi-value previous run status before constructing rollback updates', () => {
  assert.throws(
    () => verification.previousMetricAndDateUpdates([{
      recordId: 'rec-1',
      values: { status: ['成功', '待重试'] },
    }], { status: 'status' }),
    /成功.*待重试/,
  );
});

test('rejects a successful write whose review tracking fields do not match readback', () => {
  assert.equal(typeof verification.assertPersistedTrackingFields, 'function');
  const ids = {
    viral100k: '100',
    viral300k: '300',
    viral500k: '500',
    updatedDate: 'date',
    consecutiveNo100k: 'consecutive',
    latestVideoPublishedAt: 'latest',
    monitoringAdvice: 'advice',
    monitoringStatus: 'monitoring-status',
  };
  const successfulUpdates = [{
    recordId: 'rec-1',
    fields: {
      100: 1,
      300: 0,
      500: 0,
      date: '2026-09-07 00:00:00',
      consecutive: 7,
      latest: 1757203200000,
      advice: MONITORING_ADVICE_LABELS.pause,
      'monitoring-status': MONITORING_STATUS_LABELS.active,
    },
  }];

  assert.throws(
    () => verification.assertPersistedTrackingFields([
      {
        recordId: 'rec-1',
        values: {
          100: 1,
          300: 0,
          500: 0,
          date: '2026-09-07 00:00:00',
          consecutive: 7,
          latest: 1757203200000,
          advice: MONITORING_ADVICE_LABELS.continue,
          'monitoring-status': MONITORING_STATUS_LABELS.active,
        },
      },
    ], ids, successfulUpdates),
    /rec-1 追踪字段回读不一致：监控建议 预期 暂不监控（7个监控日无10万\+），实际 持续监控（其余\/数据不足）/,
  );
});

test('keeps successful-write readback strict when a legacy label has the same semantics', () => {
  assert.throws(
    () => verification.assertPersistedTrackingFields([{
      recordId: 'rec-1',
      values: { advice: '暂不监控' },
    }], { monitoringAdvice: 'advice' }, [{
      recordId: 'rec-1',
      fields: { advice: MONITORING_ADVICE_LABELS.pause },
    }]),
    /rec-1 追踪字段回读不一致：监控建议/,
  );
});

test('accepts an ISO readback for an equivalent update-date string', () => {
  const ids = { updatedDate: 'date' };
  const successfulUpdates = [{
    recordId: 'rec-1',
    fields: { date: '2026-09-06T16:00:00Z' },
  }];

  assert.doesNotThrow(() => verification.assertPersistedTrackingFields([
    { recordId: 'rec-1', values: { date: '2026-09-07T00:00:00+08:00' } },
  ], ids, successfulUpdates));
});

test('accepts China bare date readbacks with day, minute, or second precision', () => {
  const ids = { updatedDate: 'date' };
  const successfulUpdates = [{
    recordId: 'rec-1',
    fields: { date: '2026-09-06T16:00:00Z' },
  }];

  for (const readback of ['2026-09-07', '2026-09-07 00:00', '2026-09-07 00:00:00']) {
    assert.doesNotThrow(() => verification.assertPersistedTrackingFields([
      { recordId: 'rec-1', values: { date: readback } },
    ], ids, successfulUpdates));
  }
});

test('rejects invalid China bare date readbacks instead of normalizing them', () => {
  const ids = { updatedDate: 'date' };

  for (const [readback, expected] of [
    ['2026-02-30', '2026-03-02 00:00:00'],
    ['2026-09-07 24:00', '2026-09-08 00:00:00'],
    ['2026-02-30T00:00:00+08:00', '2026-03-02 00:00:00'],
  ]) {
    assert.throws(
      () => verification.assertPersistedTrackingFields([
        { recordId: 'rec-1', values: { date: readback } },
      ], ids, [{ recordId: 'rec-1', fields: { date: expected } }]),
      /rec-1 追踪字段回读不一致：更新日期/,
    );
  }
});

test('accepts a Z ISO readback for an equivalent Asia/Shanghai datetime', () => {
  const ids = { updatedDate: 'date' };
  const successfulUpdates = [{
    recordId: 'rec-1',
    fields: { date: '2026-09-07 08:00:00' },
  }];

  assert.doesNotThrow(() => verification.assertPersistedTrackingFields([
    { recordId: 'rec-1', values: { date: '2026-09-07T00:00:00Z' } },
  ], ids, successfulUpdates));
});

test('accepts ISO Z and offset datetimes when seconds are omitted or fractional seconds are present', () => {
  const ids = { updatedDate: 'date' };

  for (const [expected, actual] of [
    ['2026-09-07T00:00Z', '2026-09-07 08:00'],
    ['2026-09-07T00:00+00:00', '2026-09-07 08:00'],
    ['2026-09-07T08:00:00.123+08:00', '2026-09-07T00:00:00.123Z'],
  ]) {
    assert.doesNotThrow(() => verification.assertPersistedTrackingFields([
      { recordId: 'rec-1', values: { date: actual } },
    ], ids, [{ recordId: 'rec-1', fields: { date: expected } }]));
  }
});

test('rejects ISO datetimes with an invalid UTC offset on either side of write verification', () => {
  const ids = { updatedDate: 'date' };

  for (const invalidDateTime of [
    '2026-09-07T14:01+14:01',
    '2026-09-07T15:00+15:00',
    '2026-09-07T23:59+23:59',
  ]) {
    for (const [expected, actual] of [
      [invalidDateTime, '2026-09-07T00:00Z'],
      ['2026-09-07T00:00Z', invalidDateTime],
      [invalidDateTime, invalidDateTime],
    ]) {
      assert.throws(
        () => verification.assertPersistedTrackingFields([
          { recordId: 'rec-1', values: { date: actual } },
        ], ids, [{ recordId: 'rec-1', fields: { date: expected } }]),
        /rec-1 追踪字段回读不一致：更新日期/,
        `${expected} / ${actual}`,
      );
    }
  }
});

test('rejects identical invalid datetime text instead of falling back to string equality', () => {
  const ids = { updatedDate: 'date' };

  for (const invalidDateTime of [
    '2026-02-30',
    '2026-09-07 24:00',
    '2026-09-07 23:60:00',
    '2026-09-07T24:00+08:00',
  ]) {
    assert.throws(
      () => verification.assertPersistedTrackingFields([
        { recordId: 'rec-1', values: { date: invalidDateTime } },
      ], ids, [{ recordId: 'rec-1', fields: { date: invalidDateTime } }]),
      /rec-1 追踪字段回读不一致：更新日期/,
    );
  }
});

test('accepts an ISO readback for an equivalent epoch-millisecond timestamp', () => {
  const ids = { latestVideoPublishedAt: 'latest' };
  const successfulUpdates = [{
    recordId: 'rec-1',
    fields: { latest: 1788710400000 },
  }];

  assert.doesNotThrow(() => verification.assertPersistedTrackingFields([
    { recordId: 'rec-1', values: { latest: '2026-09-07T00:00:00+08:00' } },
  ], ids, successfulUpdates));
});

test('rejects an empty tracking-number readback when zero was written while accepting actual zero', () => {
  const ids = { consecutiveNo100k: 'consecutive' };
  const successfulUpdates = [{
    recordId: 'rec-1',
    fields: { consecutive: 0 },
  }];

  assert.throws(
    () => verification.assertPersistedTrackingFields([
      { recordId: 'rec-1', values: { consecutive: null } },
    ], ids, successfulUpdates),
    /rec-1 追踪字段回读不一致：连续无100k\+次数 预期 0，实际 null/,
  );
  assert.doesNotThrow(() => verification.assertPersistedTrackingFields([
    { recordId: 'rec-1', values: { consecutive: 0 } },
  ], ids, successfulUpdates));
});

test('keeps a rollback failure in the recordable write-verification reason', () => {
  assert.equal(typeof verification.writeVerificationFailureReason, 'function');
  assert.equal(
    verification.writeVerificationFailureReason('三档爆款数回读不一致', '飞书批量更新失败'),
    '写回或回读校验失败：三档爆款数回读不一致；回滚失败：飞书批量更新失败',
  );
});
