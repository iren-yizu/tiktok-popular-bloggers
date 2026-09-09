import assert from 'node:assert/strict';
import test from 'node:test';

import { assertCandidateWritesPersisted } from './candidate-write-verification.mjs';

test('candidate write verification accepts lark scalar wrappers and exact values', () => {
  const writes = [{
    recordId: 'recA', fields: {
      fldId: 'video-1', fldStatus: '待分析（已入选未处理）',
      fldCount: 100000, fldTime: Date.parse('2026-09-09T12:00:00+08:00'),
      fldLink: 'https://www.tiktok.com/video/1',
    },
  }];
  assert.doesNotThrow(() => assertCandidateWritesPersisted([{
    recordId: 'recA', values: {
      fldId: ['video-1'], fldStatus: ['待分析（已入选未处理）'],
      fldCount: '100000', fldTime: '2026-09-09 12:00:00',
      fldLink: { text: '查看视频', link: 'https://www.tiktok.com/video/1' },
    },
  }], writes));
});

test('candidate write verification fails on missing or mismatched records', () => {
  const writes = [{ recordId: 'recA', fields: { fldId: 'video-1' } }];
  assert.throws(() => assertCandidateWritesPersisted([], writes), /数量/u);
  assert.throws(() => assertCandidateWritesPersisted([{
    recordId: 'recA', values: { fldId: 'different' },
  }], writes), /recA.*fldId/u);
});
