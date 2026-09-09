import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateAnalysisBatchRecords } from './candidate-analysis-batch.mjs';
import { candidateUpserts, candidatesFromProfiles } from './monitor-candidates.mjs';

function candidate(overrides = {}) {
  return {
    title: 'current title',
    coverUrl: 'https://media.example/cover.jpg',
    mediaUrl: 'https://media.example/video.mp4',
    nativeCaptionText: 'current caption',
    rawTags: ['RawTag'],
    videoTags: '#videotag',
    analysisStatus: '待分析（已入选未处理）',
    ...overrides,
  };
}

function expectedRecord(recordId, sourceCandidate) {
  return {
    recordId,
    title: sourceCandidate.title,
    coverUrl: sourceCandidate.coverUrl,
    mediaUrl: sourceCandidate.mediaUrl,
    nativeCaptionText: sourceCandidate.nativeCaptionText,
    rawTags: sourceCandidate.rawTags,
    videoTags: sourceCandidate.videoTags,
  };
}

test('maps update ids and returned create ids to only the current candidate analysis fields', () => {
  const updatedCandidate = candidate({ title: 'updated title' });
  const createdCandidate = candidate({ title: 'created title', rawTags: ['new'] });
  const candidateUpserts = {
    updates: [{ recordId: 'rec123', candidate: updatedCandidate }],
    creates: [createdCandidate],
  };
  const before = structuredClone(candidateUpserts);

  assert.deepEqual(candidateAnalysisBatchRecords(candidateUpserts, ['recCreated']), [
    expectedRecord('rec123', updatedCandidate),
    expectedRecord('recCreated', createdCandidate),
  ]);
  assert.deepEqual(candidateUpserts, before);
});

test('requires one returned record id for every created candidate', () => {
  const candidateUpserts = { updates: [], creates: [candidate(), candidate()] };

  assert.throws(
    () => candidateAnalysisBatchRecords(candidateUpserts, ['recOnlyOne']),
    /创建候选 2.*记录 ID 1/u,
  );
  assert.throws(
    () => candidateAnalysisBatchRecords({ updates: [], creates: [] }, ['recUnexpected']),
    /创建候选 0.*记录 ID 1/u,
  );
});

test('skips completed candidates and keeps the first occurrence of each base record id', () => {
  const first = candidate({ title: 'first' });
  const duplicateUpdate = candidate({ title: 'duplicate update' });
  const completed = candidate({ title: 'completed', analysisStatus: '已完成（全部字段已验证）' });
  const duplicateCreate = candidate({ title: 'duplicate create' });
  const created = candidate({ title: 'created' });

  assert.deepEqual(candidateAnalysisBatchRecords({
    updates: [
      { recordId: 'recA', candidate: first },
      { recordId: 'recA', candidate: duplicateUpdate },
      { recordId: 'recDone', candidate: completed },
    ],
    creates: [duplicateCreate, completed, created],
  }, ['recA', 'recCreatedDone', 'recB']), [
    expectedRecord('recA', first),
    expectedRecord('recB', created),
  ]);
});

test('fails fast when an update or created mapping lacks a base record id', () => {
  assert.throws(
    () => candidateAnalysisBatchRecords({ updates: [{ candidate: candidate() }], creates: [] }, []),
    /更新候选.*索引 0.*类型 undefined/u,
  );
  assert.throws(
    () => candidateAnalysisBatchRecords({
      updates: [{ recordId: 'video123', candidate: candidate() }],
      creates: [],
    }, []),
    /更新候选.*索引 0.*类型 string.*长度 8/u,
  );
  assert.throws(
    () => candidateAnalysisBatchRecords({ updates: [], creates: [candidate()] }, ['video123']),
    /创建候选.*索引 0.*类型 string.*长度 8/u,
  );
  for (const invalidRecordId of ['rec', 'rec bad', 'rec-bad']) {
    assert.throws(
      () => candidateAnalysisBatchRecords({
        updates: [{ recordId: invalidRecordId, candidate: candidate() }],
        creates: [],
      }, []),
      new RegExp(`更新候选.*索引 0.*类型 string.*长度 ${invalidRecordId.length}`, 'u'),
    );
    assert.throws(
      () => candidateAnalysisBatchRecords({ updates: [], creates: [candidate()] }, [invalidRecordId]),
      new RegExp(`创建候选.*索引 0.*类型 string.*长度 ${invalidRecordId.length}`, 'u'),
    );
  }

  const secretRecordId = 'https://user:pass@host/private?token=1';
  assert.throws(
    () => candidateAnalysisBatchRecords({ updates: [], creates: [candidate()] }, [secretRecordId]),
    (error) => {
      assert.match(error.message, /创建候选.*索引 0.*类型 string/u);
      assert.doesNotMatch(error.message, /https|user|pass|host|private|token/u);
      return true;
    },
  );
});

test('carries merged API and title hashtags through candidates, upserts, and batch records', () => {
  const nowMs = Date.UTC(2026, 8, 8, 12, 0, 0);
  const eligibleVideo = {
    createTime: Math.floor((nowMs - 60_000) / 1000), playCount: 100_000,
    duration: 60, videoLink: 'https://www.tiktok.com/video/one',
  };
  const candidates = candidatesFromProfiles([{
    accountId: 'creator', bloggerType: '日常', note: '',
    videos: [
      { ...eligibleVideo, videoId: 'one', title: 'News #TitleTag #dup', rawTags: ['ApiTag', 'DUP', '中文'] },
      { ...eligibleVideo, videoId: 'two', videoLink: 'https://www.tiktok.com/video/two', title: '无标签', rawTags: ['中文'] },
    ],
  }], { nowMs });
  const upserts = candidateUpserts(candidates, []);

  const records = candidateAnalysisBatchRecords(upserts, ['recOne', 'recTwo']);

  assert.deepEqual(records.map(({ recordId, videoTags }) => ({ recordId, videoTags })), [
    { recordId: 'recOne', videoTags: '#ApiTag #DUP #TitleTag' },
    { recordId: 'recTwo', videoTags: '' },
  ]);
});

test('rejects invalid rawTags and videoTags without serializing candidate source URLs', () => {
  const secret = 'https://user:pass@cdn.example/private.jpg?sig=SECRET';
  const cases = [
    { source: candidate({ videoTags: ['tag'] }), field: 'videoTags', actualType: 'array' },
    { source: candidate({ videoTags: undefined }), field: 'videoTags', actualType: 'undefined' },
    { source: candidate({ rawTags: { url: secret } }), field: 'rawTags', actualType: 'object' },
    { source: candidate({ rawTags: [{ url: secret }] }), field: 'rawTags.*索引 0', actualType: 'object' },
  ];
  for (const { source, field, actualType } of cases) {
    Object.assign(source, {
      coverUrl: 'https://user:pass@cdn.example/private.jpg?sig=SECRET',
    });
    assert.throws(
      () => candidateAnalysisBatchRecords({ updates: [], creates: [source] }, ['recUnsafe']),
      (error) => {
        assert.match(error.message, /recUnsafe/u);
        assert.match(error.message, new RegExp(field, 'u'));
        assert.match(error.message, new RegExp(actualType, 'u'));
        assert.doesNotMatch(error.message, /SECRET|cdn\.example|coverUrl/u);
        return true;
      },
    );
  }
});
