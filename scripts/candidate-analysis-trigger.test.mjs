import assert from 'node:assert/strict';
import test from 'node:test';

import { analysisBatchForRun } from './candidate-analysis-trigger.mjs';

const batchId = '11111111-1111-4111-8111-111111111111';
const candidate = {
  title: 'title', coverUrl: 'https://example.test/cover',
  mediaUrl: 'https://example.test/media', nativeCaptionText: 'caption',
  rawTags: ['news'], videoTags: '#news',
  analysisStatus: '待分析（已入选未处理）',
};

function options(overrides = {}) {
  return {
    command: 'daily-monitor-complete', review: false, markNotified: '',
    candidateChanges: {
      updates: [{ recordId: 'recA', candidate }], creates: [],
    },
    createdRecordIds: [], baseToken: 'baseToken', tableId: 'tblCandidate',
    batchId, ...overrides,
  };
}

test('only a completed daily monitor run creates an analysis batch', () => {
  const job = analysisBatchForRun(options());
  assert.equal(job.batchId, batchId);
  assert.deepEqual(job.records.map(({ recordId }) => recordId), ['recA']);

  for (const command of ['environment-check', 'gateway-start', 'ordinary-message']) {
    assert.equal(analysisBatchForRun(options({ command })), null);
  }
  assert.equal(analysisBatchForRun(options({ review: true })), null);
  assert.equal(analysisBatchForRun(options({ markNotified: 'id:video' })), null);
});

test('skips completed and duplicate records and does not queue an empty batch', () => {
  const completed = { ...candidate, analysisStatus: '已完成（全部字段已验证）' };
  assert.equal(analysisBatchForRun(options({
    candidateChanges: {
      updates: [
        { recordId: 'recA', candidate: completed },
        { recordId: 'recA', candidate },
      ], creates: [],
    },
  })), null);
  assert.equal(analysisBatchForRun(options({
    candidateChanges: { updates: [], creates: [] },
  })), null);
});
