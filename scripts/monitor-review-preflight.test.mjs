import assert from 'node:assert/strict';
import test from 'node:test';

import * as reviewPreflight from './monitor-review-preflight.mjs';

const ids = {
  seq: 'seq',
  account: 'account',
  profileLink: 'profile-link',
  bloggerType: 'blogger-type',
  note: 'note',
  monitoringStatus: 'monitoring-status',
  monitoringAdvice: 'monitoring-advice',
};

function record(recordId, values) {
  return { recordId, values };
}

function validValues({ account, monitoringStatus = '监控中（正常执行）', monitoringAdvice = '' }) {
  const accountId = String(account).replace(/^@/, '');
  return {
    [ids.seq]: 1,
    [ids.account]: account,
    [ids.profileLink]: `https://www.tiktok.com/@${accountId}`,
    [ids.bloggerType]: '热门案件',
    [ids.note]: '测试',
    [ids.monitoringStatus]: monitoringStatus,
    [ids.monitoringAdvice]: monitoringAdvice,
  };
}

test('review preflight mirrors review selection, truncation, validation, deduplication, and shared cost estimation', () => {
  assert.equal(typeof reviewPreflight.createReviewPreflight, 'function');
  const result = reviewPreflight.createReviewPreflight({
    records: [
      record('rec-paused', validValues({
        account: '@paused',
        monitoringStatus: '暂停监控（人工/重复账号）',
        monitoringAdvice: '暂不监控（7个监控日无10万+）',
      })),
      record('rec-runtime-ignored', validValues({
        account: 'active',
        monitoringStatus: '待修正（资料错误）',
      })),
      record('rec-delete', validValues({
        account: 'delete-me',
        monitoringAdvice: '建议删除（15个自然日未发视频）',
      })),
      record('rec-invalid', {
        ...validValues({ account: 'broken' }),
        [ids.profileLink]: 'https://www.tiktok.com/@another-account',
      }),
      record('rec-duplicate', validValues({ account: 'PAUSED' })),
      record('rec-truncated', validValues({ account: 'later' })),
    ],
    ids,
    config: {
      maxRecordsPerRun: 4,
      tikhubUnitCost: 0.01,
      maxCostMultiplier: 3,
    },
  });

  assert.deepEqual(result, {
    reviewPreflight: true,
    selectedRows: 5,
    limitedRows: 4,
    truncatedRows: 1,
    needsCorrectionRows: 1,
    duplicateRows: 1,
    duplicateAccountsBlocked: 1,
    duplicateRowsBlocked: 2,
    pendingUniqueAccounts: 1,
    cachedUniqueAccounts: 0,
    uncachedUniqueAccounts: 1,
    estimatedTikHubApiCalls: 2,
    estimatedCost: 0.02,
    maxAllowedCost: 0.06,
  });
});

test('review preflight blocks full-table duplicates across advice states and truncation before estimating cost', () => {
  assert.equal(typeof reviewPreflight.createReviewPreflight, 'function');
  const result = reviewPreflight.createReviewPreflight({
    records: [
      record('rec-different-advice', validValues({ account: '@different-advice' })),
      record('rec-unique', validValues({ account: 'unique' })),
      record('rec-truncated-peer', validValues({ account: '@truncated-peer' })),
      record('rec-truncated-duplicate', validValues({ account: 'TRUNCATED-PEER' })),
      record('rec-suggested-delete', validValues({
        account: 'DIFFERENT-ADVICE',
        monitoringAdvice: '建议删除（15个自然日未发视频）',
      })),
    ],
    ids,
    config: {
      maxRecordsPerRun: 3,
      tikhubUnitCost: 0.01,
      maxCostMultiplier: 3,
    },
  });

  assert.deepEqual(result, {
    reviewPreflight: true,
    selectedRows: 4,
    limitedRows: 3,
    truncatedRows: 1,
    needsCorrectionRows: 0,
    duplicateRows: 0,
    duplicateAccountsBlocked: 2,
    duplicateRowsBlocked: 2,
    pendingUniqueAccounts: 1,
    cachedUniqueAccounts: 0,
    uncachedUniqueAccounts: 1,
    estimatedTikHubApiCalls: 2,
    estimatedCost: 0.02,
    maxAllowedCost: 0.06,
  });
});

test('review preflight uses an unfiltered full-table account list to block a visible duplicate', () => {
  assert.equal(typeof reviewPreflight.createReviewPreflight, 'function');
  const visibleRecord = record('rec-visible', validValues({ account: 'visible-account' }));
  const result = reviewPreflight.createReviewPreflight({
    records: [visibleRecord],
    allRecords: [
      visibleRecord,
      record('rec-outside-view', { [ids.account]: '@VISIBLE-ACCOUNT' }),
    ],
    ids,
    config: {
      maxRecordsPerRun: 10,
      tikhubUnitCost: 0.01,
      maxCostMultiplier: 3,
    },
  });

  assert.deepEqual(result, {
    reviewPreflight: true,
    selectedRows: 1,
    limitedRows: 1,
    truncatedRows: 0,
    needsCorrectionRows: 0,
    duplicateRows: 0,
    duplicateAccountsBlocked: 1,
    duplicateRowsBlocked: 1,
    pendingUniqueAccounts: 0,
    cachedUniqueAccounts: 0,
    uncachedUniqueAccounts: 0,
    estimatedTikHubApiCalls: 0,
    estimatedCost: 0,
    maxAllowedCost: 0,
  });
});

test('review preflight counts cached hits after validation, duplicate blocking, and unique grouping', () => {
  assert.equal(typeof reviewPreflight.createReviewPreflight, 'function');
  const result = reviewPreflight.createReviewPreflight({
    records: [
      record('rec-cached-one', validValues({ account: '@cached-one' })),
      record('rec-cached-two', validValues({ account: 'cached-two' })),
      record('rec-uncached', validValues({ account: 'uncached' })),
    ],
    ids,
    secUserIds: new Map([
      ['cached-one', 'sec-cached-one'],
      ['cached-two', 'sec-cached-two'],
    ]),
    config: {
      maxRecordsPerRun: 10,
      tikhubUnitCost: 0.01,
      maxCostMultiplier: 3,
    },
  });

  assert.deepEqual(result, {
    reviewPreflight: true,
    selectedRows: 3,
    limitedRows: 3,
    truncatedRows: 0,
    needsCorrectionRows: 0,
    duplicateRows: 0,
    duplicateAccountsBlocked: 0,
    duplicateRowsBlocked: 0,
    pendingUniqueAccounts: 3,
    cachedUniqueAccounts: 2,
    uncachedUniqueAccounts: 1,
    estimatedTikHubApiCalls: 4,
    estimatedCost: 0.04,
    maxAllowedCost: 0.18,
  });
});
