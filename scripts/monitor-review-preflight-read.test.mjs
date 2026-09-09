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

function validValues(account) {
  const accountId = String(account).replace(/^@/, '');
  return {
    [ids.seq]: 1,
    [ids.account]: account,
    [ids.profileLink]: `https://www.tiktok.com/@${accountId}`,
    [ids.bloggerType]: '热门案件',
    [ids.note]: '测试',
    [ids.monitoringStatus]: '监控中（正常执行）',
    [ids.monitoringAdvice]: '',
  };
}

test('review preflight reads only the main table through injected read operations', async () => {
  const calls = [];
  const config = {
    tableId: 'main-table',
    viewId: 'visible-view',
    maxRecordsPerRun: 10,
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3,
  };
  const fields = new Map([
    ['序号', { id: ids.seq }],
    ['原博主id（自填）', { id: ids.account }],
    ['主页链接（自填）', { id: ids.profileLink }],
    ['博主类型（自填）', { id: ids.bloggerType }],
    ['备注（自填）', { id: ids.note }],
    ['监控状态', { id: ids.monitoringStatus }],
    ['监控建议', { id: ids.monitoringAdvice }],
  ]);

  const result = await reviewPreflight.readReviewPreflight({
    config,
    listFields: async (requestedConfig) => {
      calls.push({ operation: 'field-list', tableId: requestedConfig.tableId });
      return { byName: fields };
    },
    listRecords: async (requestedConfig, fieldIds) => {
      calls.push({
        operation: 'record-list',
        tableId: requestedConfig.tableId,
        viewId: requestedConfig.viewId,
        fieldIds,
      });
      if (requestedConfig.viewId === undefined) {
        return [
          record('rec-1', { [ids.account]: 'only-main-table' }),
          record('rec-outside-view', { [ids.account]: '@ONLY-MAIN-TABLE' }),
        ];
      }
      return [record('rec-1', validValues('only-main-table'))];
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
  assert.deepEqual(calls, [
    { operation: 'field-list', tableId: 'main-table' },
    {
      operation: 'record-list',
      tableId: 'main-table',
      viewId: undefined,
      fieldIds: [ids.account],
    },
    {
      operation: 'record-list',
      tableId: 'main-table',
      viewId: 'visible-view',
      fieldIds: [
        ids.seq,
        ids.account,
        ids.profileLink,
        ids.bloggerType,
        ids.note,
        ids.monitoringStatus,
        ids.monitoringAdvice,
      ],
    },
  ]);
});

test('review preflight rejects an invalid cost configuration before any Base read', async () => {
  let reads = 0;

  await assert.rejects(
    reviewPreflight.readReviewPreflight({
      config: {
        tikhubUnitCost: 0,
        maxCostMultiplier: 3,
      },
      listFields: async () => {
        reads += 1;
        return { byName: new Map() };
      },
      listRecords: async () => {
        reads += 1;
        return [];
      },
    }),
    /TikHub 单次 API 调用成本 tikhubUnitCost 必须是有限正数，当前值：0/,
  );
  assert.equal(reads, 0);
});

test('review preflight treats an empty cached mapping as uncached', () => {
  const result = reviewPreflight.createReviewPreflight({
    records: [record('rec-1', validValues('empty-cache'))],
    ids,
    secUserIds: new Map([['empty-cache', '']]),
    config: { maxRecordsPerRun: 10, tikhubUnitCost: 0.01, maxCostMultiplier: 3 },
  });

  assert.equal(result.cachedUniqueAccounts, 0);
  assert.equal(result.uncachedUniqueAccounts, 1);
});
