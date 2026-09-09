import assert from 'node:assert/strict';
import test from 'node:test';
import * as monitorDailyFields from './monitor-daily-fields.mjs';
import {
  MAX_VIRAL_LINKS,
  correctionRecordFields,
  failedRecordFields,
  successfulMetricFields,
} from './monitor-daily-fields.mjs';
import { MONITORING_STATUS_LABELS, RUN_STATUS_LABELS } from './monitor-option-labels.mjs';

const ids = {
  viral100k: '100',
  viral300k: '300',
  viral500k: '500',
  updatedDate: 'date',
  status: 'status',
  monitoringStatus: 'monitoring-status',
  failReason: 'reason',
  viralLinks: 'links',
};

test('successfulMetricFields writes three tier counts, update date, success status, cleared reason and links', () => {
  const fields = successfulMetricFields(ids, {
    tierCounts: { viral100k: 1, viral300k: 2, viral500k: 3 },
    viralLinks: [
      'https://www.tiktok.com/@abc/video/1',
      'https://www.tiktok.com/@abc/video/2',
    ],
  }, '2026-08-28 00:00:00');

  assert.deepEqual(fields, {
    100: 1,
    300: 2,
    500: 3,
    date: '2026-08-28 00:00:00',
    status: RUN_STATUS_LABELS.success,
    reason: '',
    links: '[查看视频](https://www.tiktok.com/@abc/video/1)\n[查看视频](https://www.tiktok.com/@abc/video/2)',
  });
});

test('successfulMetricFields writes every viral link with the 查看视频 label', () => {
  const fields = successfulMetricFields(ids, {
    tierCounts: { viral100k: 1, viral300k: 1, viral500k: 0 },
    viralLinks: [
      'https://www.tiktok.com/@abc/video/1',
      'https://www.tiktok.com/@abc/video/2',
    ],
  }, '2026-09-06 00:00:00');

  assert.equal(
    fields.links,
    '[查看视频](https://www.tiktok.com/@abc/video/1)\n[查看视频](https://www.tiktok.com/@abc/video/2)',
  );
});

test('successfulMetricFields caps viral links and leaves empty cell when none', () => {
  const many = Array.from({ length: MAX_VIRAL_LINKS + 5 }, (_, i) => `https://x/${i}`);
  const fields = successfulMetricFields(ids, {
    tierCounts: { viral100k: many.length, viral300k: 0, viral500k: 0 },
    viralLinks: many,
  }, '2026-08-28 00:00:00');
  const lines = fields.links.split('\n');
  assert.equal(lines.length, MAX_VIRAL_LINKS);

  const empty = successfulMetricFields(ids, {
    tierCounts: { viral100k: 0, viral300k: 0, viral500k: 0 }, viralLinks: [],
  }, '2026-08-28 00:00:00');
  assert.equal(empty.links, '');
});

test('failedRecordFields writes retry status and real reason only, never counts or date', () => {
  const fields = failedRecordFields(ids, 'TikHub video list HTTP 500: boom');
  assert.deepEqual(fields, {
    status: RUN_STATUS_LABELS.retry,
    reason: 'TikHub video list HTTP 500: boom',
  });
});

test('failedRecordFields maps legacy write failure status to the canonical label', () => {
  assert.deepEqual(failedRecordFields(ids, 'Lark write failed', '写入失败'), {
    status: RUN_STATUS_LABELS.writeFailure,
    reason: 'Lark write failed',
  });
});

test('correctionRecordFields writes monitoring status and real reason only', () => {
  const fields = correctionRecordFields(
    ids,
    '主页链接账号 @beta 与原博主id @alpha 不一致',
  );
  assert.deepEqual(fields, {
    'monitoring-status': MONITORING_STATUS_LABELS.correction,
    reason: '主页链接账号 @beta 与原博主id @alpha 不一致',
  });
});

test('does not export an automatic pause metric-clearing helper', () => {
  assert.equal('pausedMetricFields' in monitorDailyFields, false);
});

test('costProtectionPausedFields pauses monitoring without changing update date or run status', () => {
  assert.equal(typeof monitorDailyFields.costProtectionPausedFields, 'function');
  assert.deepEqual(
    monitorDailyFields.costProtectionPausedFields(ids, '成本保护暂停：实际成本 0.06，预计成本 0.02'),
    {
      'monitoring-status': MONITORING_STATUS_LABELS.costProtection,
      reason: '成本保护暂停：实际成本 0.06，预计成本 0.02',
    },
  );
});
