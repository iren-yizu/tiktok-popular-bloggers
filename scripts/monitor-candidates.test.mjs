import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { inspect } from 'node:util';
import * as monitorCandidates from './monitor-candidates.mjs';
import {
  candidateIdentity,
  candidateRecordFields,
  candidateUpserts,
  candidatesFromProfiles,
  expireableCandidates,
  latestVideoCreateTime,
  monitoringAdvice,
  nextConsecutiveNo100k,
} from './monitor-candidates.mjs';
import {
  CANDIDATE_STATUS_LABELS,
  MONITORING_ADVICE_LABELS,
} from './monitor-option-labels.mjs';

const nowMs = Date.UTC(2026, 8, 6, 12, 0, 0);
const recentSeconds = Math.floor((nowMs - 60_000) / 1000);

function video(overrides = {}) {
  return {
    videoId: 'video-1',
    createTime: recentSeconds,
    playCount: 100_000,
    duration: 60,
    videoLink: 'https://www.tiktok.com/share/video-1',
    ...overrides,
  };
}

test('keeps only recent 100k linked videos with eligible duration and normalizes display values', () => {
  const candidates = candidatesFromProfiles([{
    accountId: 'creator',
    bloggerType: '日常',
    note: '',
    videos: [
      video({ videoId: 'ready', playCount: 300_000, title: '' }),
      video({ videoId: 'missing-duration', duration: undefined, title: '无时长' }),
      video({ videoId: 'too-old', createTime: Math.floor((nowMs - 24 * 60 * 60 * 1000 - 1) / 1000) }),
      video({ videoId: 'short', duration: 59 }),
      video({ videoId: 'no-link', videoLink: '' }),
      video({ videoId: 'below-100k', playCount: 99_999 }),
    ],
  }], { nowMs });

  assert.deepEqual(candidates.map((candidate) => ({
    videoId: candidate.videoId,
    title: candidate.title,
    duration: candidate.duration,
    suggestedStatus: candidate.suggestedStatus,
  })), [
    {
      videoId: 'ready',
      title: '无标题',
      duration: '1min',
      suggestedStatus: CANDIDATE_STATUS_LABELS.confirm,
    },
    {
      videoId: 'missing-duration',
      title: '无时长',
      duration: '时长缺失',
      suggestedStatus: CANDIDATE_STATUS_LABELS.pending,
    },
  ]);
});

test('uses raw seconds for eligibility while preserving candidate source assets', () => {
  const candidates = candidatesFromProfiles([{
    accountId: 'creator',
    bloggerType: '日常',
    note: '',
    videos: [
      video({
        videoId: 'eligible',
        duration: 80,
        coverUrl: 'https://cdn.example/cover',
        mediaUrl: 'https://cdn.example/video',
        nativeCaptionText: 'native caption',
        rawTags: ['News', '中文', 'DUP'],
        title: 'Story #dup #Title_Tag #中文',
      }),
      video({ videoId: 'too-short', duration: 59 }),
    ],
  }], { nowMs });

  assert.equal(candidates.length, 1);
  assert.deepEqual({
    duration: candidates[0].duration,
    coverUrl: candidates[0].coverUrl,
    mediaUrl: candidates[0].mediaUrl,
    nativeCaptionText: candidates[0].nativeCaptionText,
    rawTags: candidates[0].rawTags,
    videoTags: candidates[0].videoTags,
  }, {
    duration: '1min20s',
    coverUrl: 'https://cdn.example/cover',
    mediaUrl: 'https://cdn.example/video',
    nativeCaptionText: 'native caption',
    rawTags: ['News', '中文', 'DUP'],
    videoTags: '#News #DUP #Title_Tag',
  });
  assert.doesNotMatch(JSON.stringify(candidates), /cdn\.example/);
  const inspectedCandidate = inspect(candidates[0]);
  assert.doesNotMatch(inspectedCandidate, /coverUrl|mediaUrl|cdn\.example/);
  assert.match(inspectedCandidate, /nativeCaptionText|rawTags/);
});

test('excludes profiles whose note says 不做 or 暂停', () => {
  const candidates = candidatesFromProfiles([
    { accountId: 'first', bloggerType: '日常', note: '不做剪辑', videos: [video()] },
    { accountId: 'second', bloggerType: '日常', note: '暂停候选', videos: [video()] },
    { accountId: 'third', bloggerType: '日常', note: '正常', videos: [video({ videoId: 'kept' })] },
  ], { nowMs });

  assert.deepEqual(candidates.map((candidate) => candidate.accountId), ['third']);
});

test('uses each profile query time instead of the batch completion time', () => {
  const queryTimeMs = nowMs - 2 * 60 * 60 * 1000;
  const candidates = candidatesFromProfiles([{
    accountId: 'creator',
    bloggerType: '日常',
    note: '',
    queryTimeMs,
    videos: [video({
      videoId: 'within-its-query-window',
      createTime: Math.floor((queryTimeMs - 23 * 60 * 60 * 1000) / 1000),
    })],
  }], { nowMs });

  assert.deepEqual(candidates.map((candidate) => candidate.videoId), ['within-its-query-window']);
});

test('uses 200k confirmation threshold for 案件 and 热点 and 300k for other types', () => {
  const candidates = candidatesFromProfiles([
    { accountId: 'case', bloggerType: '案件解说', note: '', videos: [video({ videoId: 'case', playCount: 200_000 })] },
    { accountId: 'hot', bloggerType: '热点新闻', note: '', videos: [video({ videoId: 'hot', playCount: 199_999 })] },
    { accountId: 'other', bloggerType: '日常', note: '', videos: [video({ videoId: 'other', playCount: 200_000 })] },
  ], { nowMs });

  assert.deepEqual(Object.fromEntries(candidates.map((candidate) => [candidate.videoId, candidate.suggestedStatus])), {
    case: CANDIDATE_STATUS_LABELS.confirm,
    hot: CANDIDATE_STATUS_LABELS.pending,
    other: CANDIDATE_STATUS_LABELS.pending,
  });
});

test('deduplicates by video id before normalized link and sorts priority types then play count', () => {
  const candidates = candidatesFromProfiles([
    { accountId: 'daily', bloggerType: '日常', note: '', videos: [video({ videoId: 'same', playCount: 900_000, videoLink: 'https://www.tiktok.com/share/a?b=1' })] },
    { accountId: 'case-low', bloggerType: '案件', note: '', videos: [video({ videoId: 'case-low', playCount: 200_000 })] },
    { accountId: 'hot-high', bloggerType: '热点', note: '', videos: [video({ videoId: 'hot-high', playCount: 500_000 })] },
    { accountId: 'same-id', bloggerType: '热点', note: '', videos: [video({ videoId: 'same', playCount: 400_000, videoLink: 'https://different.example/link' })] },
    { accountId: 'link-one', bloggerType: '日常', note: '', videos: [video({ videoId: '', playCount: 300_000, videoLink: 'HTTPS://EXAMPLE.COM/video/?a=1#fragment' })] },
    { accountId: 'link-two', bloggerType: '热点', note: '', videos: [video({ videoId: '', playCount: 200_000, videoLink: 'https://example.com/video?a=1' })] },
  ], { nowMs });

  assert.deepEqual(candidates.map((candidate) => candidate.videoId || candidate.accountId), [
    'hot-high', 'case-low', 'same', 'link-one',
  ]);
  assert.equal(candidateIdentity(candidates[2]), 'id:same');
  assert.equal(candidateIdentity(candidates[3]), 'link:https://example.com/video?a=1');
});

test('does not notify an unchanged candidate but notifies a pending candidate that reaches confirmation', () => {
  const candidates = candidatesFromProfiles([
    { accountId: 'creator', bloggerType: '日常', note: '', videos: [
      video({ videoId: 'unchanged', playCount: 300_000 }),
      video({ videoId: 'upgraded', playCount: 300_000 }),
    ] },
  ], { nowMs });
  const existing = [
    { recordId: 'rec-unchanged', videoId: 'unchanged', videoLink: 'https://old.example/unchanged', suggestedStatus: CANDIDATE_STATUS_LABELS.confirm, lastReminderAt: nowMs },
    { recordId: 'rec-upgraded', videoId: 'upgraded', videoLink: 'https://old.example/upgraded', suggestedStatus: CANDIDATE_STATUS_LABELS.pending, lastReminderAt: nowMs },
  ];

  const result = candidateUpserts(candidates, existing);

  assert.deepEqual(result.creates, []);
  assert.deepEqual(result.updates.map((update) => update.recordId), ['rec-unchanged', 'rec-upgraded']);
  assert.deepEqual(result.notifications.map((candidate) => candidate.videoId), ['upgraded']);
});

test('normalizes legacy candidate statuses before downgrade prevention and notification comparison', () => {
  const candidates = candidatesFromProfiles([{
    accountId: 'creator',
    bloggerType: '日常',
    note: '',
    videos: [
      video({ videoId: 'legacy-confirmed' }),
      video({ videoId: 'legacy-pending' }),
    ],
  }], { nowMs });
  const existing = [
    {
      recordId: 'rec-legacy-confirmed',
      videoId: 'legacy-confirmed',
      suggestedStatus: '建议确认剪辑',
      lastReminderAt: nowMs,
    },
    {
      recordId: 'rec-legacy-pending',
      videoId: 'legacy-pending',
      suggestedStatus: '待定',
      lastReminderAt: nowMs,
    },
  ];

  const result = candidateUpserts(candidates, existing);

  assert.deepEqual(result.updates.map(({ candidate, notify }) => ({
    videoId: candidate.videoId,
    suggestedStatus: candidate.suggestedStatus,
    notify,
  })), [
    {
      videoId: 'legacy-confirmed',
      suggestedStatus: CANDIDATE_STATUS_LABELS.confirm,
      notify: false,
    },
    {
      videoId: 'legacy-pending',
      suggestedStatus: CANDIDATE_STATUS_LABELS.pending,
      notify: false,
    },
  ]);
  assert.deepEqual(result.notifications, []);
});

test('keeps an unchanged candidate pending until Hermes has recorded its reminder time', () => {
  const candidates = candidatesFromProfiles([{
    accountId: 'creator', bloggerType: '日常', note: '', videos: [video({ videoId: 'unreminded' })],
  }], { nowMs });

  const result = candidateUpserts(candidates, [{
    recordId: 'rec-unreminded',
    videoId: 'unreminded',
    videoLink: 'https://old.example/unreminded',
    suggestedStatus: CANDIDATE_STATUS_LABELS.pending,
    lastReminderAt: '',
  }]);

  assert.deepEqual(result.notifications.map((candidate) => candidate.videoId), ['unreminded']);
});

test('creates a narrow update for the one candidate Hermes actually notified', () => {
  assert.equal(typeof monitorCandidates.candidateNotificationMark, 'function');
  assert.deepEqual(monitorCandidates.candidateNotificationMark([
    { recordId: 'rec-one', videoId: 'one', suggestedStatus: CANDIDATE_STATUS_LABELS.pending },
  ], 'id:one', 'last-reminder', nowMs), {
    recordId: 'rec-one',
    fields: { 'last-reminder': nowMs },
  });
  assert.throws(
    () => monitorCandidates.candidateNotificationMark([], 'id:missing', 'last-reminder', nowMs),
    /未找到唯一候选记录：id:missing/,
  );
});

test('accepts legacy candidate statuses when recording a notification', () => {
  for (const [videoId, suggestedStatus] of [
    ['legacy-confirm', '建议确认剪辑'],
    ['legacy-pending', '待定'],
  ]) {
    assert.deepEqual(monitorCandidates.candidateNotificationMark([
      { recordId: `rec-${videoId}`, videoId, suggestedStatus },
    ], `id:${videoId}`, 'last-reminder', nowMs), {
      recordId: `rec-${videoId}`,
      fields: { 'last-reminder': nowMs },
    });
  }
});

test('marks only unconfirmed candidates older than 24 hours as soft-expired', () => {
  const existing = [
    { recordId: 'old-pending', suggestedStatus: CANDIDATE_STATUS_LABELS.pending, firstFoundAt: nowMs - 24 * 60 * 60 * 1000 - 1 },
    { recordId: 'old-confirm', suggestedStatus: CANDIDATE_STATUS_LABELS.confirm, firstFoundAt: nowMs - 25 * 60 * 60 * 1000 },
    { recordId: 'new-pending', suggestedStatus: CANDIDATE_STATUS_LABELS.pending, firstFoundAt: nowMs - 24 * 60 * 60 * 1000 + 1 },
    { recordId: 'expired', suggestedStatus: CANDIDATE_STATUS_LABELS.expired, firstFoundAt: nowMs - 26 * 60 * 60 * 1000 },
  ];

  assert.deepEqual(expireableCandidates(existing, { nowMs }).map((candidate) => candidate.recordId), [
    'old-pending', 'old-confirm',
  ]);
});

test('accepts legacy candidate statuses when finding expireable candidates', () => {
  const oldEnough = nowMs - 24 * 60 * 60 * 1000 - 1;
  const existing = [
    { recordId: 'legacy-pending', suggestedStatus: '待定', firstFoundAt: oldEnough },
    { recordId: 'legacy-confirm', suggestedStatus: '建议确认剪辑', firstFoundAt: oldEnough },
    { recordId: 'legacy-expired', suggestedStatus: '已过期', firstFoundAt: oldEnough },
  ];

  assert.deepEqual(expireableCandidates(existing, { nowMs }).map(({ recordId }) => recordId), [
    'legacy-pending',
    'legacy-confirm',
  ]);
});

test('prefers 建议删除 after 15 days without a valid latest video, even when seven no-100k days apply', () => {
  assert.equal(typeof monitoringAdvice, 'function');
  assert.equal(monitoringAdvice({
    consecutiveNo100k: 7,
    latestVideoCreateTime: new Date(nowMs - 15 * 24 * 60 * 60 * 1000).toISOString(),
    nowMs,
  }), MONITORING_ADVICE_LABELS.delete);
});

test('advises 建议删除 after fifteen Asia/Shanghai calendar days even before fifteen 24-hour periods pass', () => {
  const latestAtChinaDayEnd = Date.parse('2026-09-01T15:59:00.000Z');
  const reviewAtNextFifteenthChinaDayStart = Date.parse('2026-09-15T16:00:00.000Z');

  assert.equal(
    monitoringAdvice({
      consecutiveNo100k: 0,
      latestVideoCreateTime: latestAtChinaDayEnd,
      nowMs: reviewAtNextFifteenthChinaDayStart,
    }),
    MONITORING_ADVICE_LABELS.delete,
  );
});

test('keeps 持续监控 until the fifteenth Asia/Shanghai calendar day is reached', () => {
  const latestAtChinaDayEnd = Date.parse('2026-09-01T15:59:00.000Z');
  const reviewAtFourteenthChinaDayEnd = Date.parse('2026-09-15T15:59:00.000Z');

  assert.equal(
    monitoringAdvice({
      consecutiveNo100k: 0,
      latestVideoCreateTime: latestAtChinaDayEnd,
      nowMs: reviewAtFourteenthChinaDayEnd,
    }),
    MONITORING_ADVICE_LABELS.continue,
  );
});

test('advises 暂不监控 after seven different successful monitoring days without 100k', () => {
  assert.equal(typeof nextConsecutiveNo100k, 'function');
  const consecutiveNo100k = nextConsecutiveNo100k({
    previousConsecutiveNo100k: 6,
    previousSuccessfulAt: '2026-09-05T15:59:59.999Z',
    has100kVideo: false,
    nowMs,
  });

  assert.equal(consecutiveNo100k, 7);
  assert.equal(monitoringAdvice({
    consecutiveNo100k,
    latestVideoCreateTime: recentSeconds,
    nowMs,
  }), MONITORING_ADVICE_LABELS.pause);
});

test('keeps 持续监控 advice when the latest video time is missing', () => {
  assert.equal(monitoringAdvice({
    consecutiveNo100k: 0,
    latestVideoCreateTime: '',
    nowMs,
  }), MONITORING_ADVICE_LABELS.continue);
});

test('keeps 持续监控 advice when the latest video time is missing after seven no-100k days', () => {
  assert.equal(monitoringAdvice({
    consecutiveNo100k: 7,
    latestVideoCreateTime: '',
    nowMs,
  }), MONITORING_ADVICE_LABELS.continue);
});

test('treats an invalid bare latest-video date as missing', () => {
  assert.equal(monitoringAdvice({
    consecutiveNo100k: 7,
    latestVideoCreateTime: '2026-02-30 23:30:00',
    nowMs: Date.parse('2026-03-20T00:00:00.000Z'),
  }), MONITORING_ADVICE_LABELS.continue);
});

test('treats invalid ISO latest-video date and time components as missing', () => {
  const reviewTime = Date.parse('2026-03-20T00:00:00.000Z');
  for (const latestVideoCreateTime of [
    '2026-02-30T00:00Z',
    '2026-02-28T24:00Z',
    '2026-02-28T23:60Z',
    '2026-02-28T23:59:60+08:00',
  ]) {
    assert.equal(monitoringAdvice({
      consecutiveNo100k: 7,
      latestVideoCreateTime,
      nowMs: reviewTime,
    }), MONITORING_ADVICE_LABELS.continue, latestVideoCreateTime);
  }
});

test('accepts minute-precision and fractional-second ISO latest-video times with offsets', () => {
  const reviewTime = Date.parse('2026-03-20T00:00:00.000Z');
  for (const latestVideoCreateTime of [
    '2026-02-28T12:30Z',
    '2026-02-28T12:30:45.123+08:00',
  ]) {
    assert.equal(monitoringAdvice({
      consecutiveNo100k: 0,
      latestVideoCreateTime,
      nowMs: reviewTime,
    }), MONITORING_ADVICE_LABELS.delete, latestVideoCreateTime);
  }
});

test('treats TikHub createTime values before 1200000000 as missing for monitoring advice', () => {
  const invalidLatestVideoTime = latestVideoCreateTime([
    { createTime: 1_199_999_999 },
    { createTime: 0 },
  ]);

  assert.equal(invalidLatestVideoTime, null);
  assert.equal(monitoringAdvice({
    consecutiveNo100k: 7,
    latestVideoCreateTime: invalidLatestVideoTime,
    nowMs,
  }), MONITORING_ADVICE_LABELS.continue);
  assert.equal(latestVideoCreateTime([
    { createTime: 1_199_999_999 },
    { createTime: 1_200_000_000 },
  ]), 1_200_000_000);
});

test('does not increment no-100k count twice on one China calendar day', () => {
  assert.equal(nextConsecutiveNo100k({
    previousConsecutiveNo100k: 4,
    previousSuccessfulAt: '2026-09-05T16:30:00.000Z',
    has100kVideo: false,
    nowMs,
  }), 4);
});

test('treats bare successful timestamps as Asia/Shanghai in a non-China runtime timezone', () => {
  const childSource = [
    "const { nextConsecutiveNo100k } = await import('./scripts/monitor-candidates.mjs');",
    'const [previousSuccessfulAt, nowMs] = process.argv.slice(1);',
    'console.log(nextConsecutiveNo100k({ previousConsecutiveNo100k: 4, previousSuccessfulAt, has100kVideo: false, nowMs: Number(nowMs) }));',
  ].join(' ');
  const nowMs = Date.parse('2026-09-06T15:31:00.000Z');

  for (const previousSuccessfulAt of ['2026-09-06 23:30:00', '2026-09-06 23:30']) {
    const count = Number(execFileSync(process.execPath, [
      '--input-type=module', '--eval', childSource, previousSuccessfulAt, String(nowMs),
    ], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, TZ: 'America/Los_Angeles' },
    }).trim());

    assert.equal(count, 4);
  }
});

test('resets no-100k count when a 100k video appears on the same China calendar day', () => {
  assert.equal(nextConsecutiveNo100k({
    previousConsecutiveNo100k: 6,
    previousSuccessfulAt: '2026-09-05T16:30:00.000Z',
    has100kVideo: true,
    nowMs,
  }), 0);
});

test('reports duplicate existing candidate identities without deleting or creating another candidate', () => {
  const existingCandidates = [
    { recordId: 'rec-first', videoId: 'same-video', videoLink: 'https://example.com/a' },
    { recordId: 'rec-second', videoId: 'same-video', videoLink: 'https://example.com/b' },
  ];

  assert.equal(typeof monitorCandidates.duplicateCandidateIdentities, 'function');
  assert.deepEqual(monitorCandidates.duplicateCandidateIdentities(existingCandidates), [{
    identity: 'id:same-video',
    recordIds: ['rec-first', 'rec-second'],
  }]);
});

test('writes candidate fields with ordinary Lark text, select, number and datetime cell values', () => {
  const candidate = candidatesFromProfiles([{
    accountId: 'creator',
    bloggerType: '日常',
    note: '保留备注',
    videos: [video({ videoId: 'candidate', duration: undefined, title: '' })],
  }], { nowMs })[0];
  const fields = candidateRecordFields({
    videoId: 'video-id', account: 'account', bloggerType: 'type', title: 'title', videoLink: 'link',
    publishedAt: 'published', duration: 'duration', playCount: 'plays', note: 'note',
    suggestedStatus: 'status', firstFoundAt: 'first', lastReminderAt: 'last',
    entryBasis: 'entry-basis', analysisStatus: 'analysis-status',
  }, candidate, { firstFoundAt: nowMs, lastReminderAt: nowMs });

  assert.deepEqual(fields, {
    'video-id': 'candidate',
    account: 'creator',
    type: '日常',
    title: '无标题',
    link: 'https://www.tiktok.com/share/video-1',
    published: recentSeconds * 1000,
    duration: '时长缺失',
    plays: 100_000,
    note: '保留备注',
    status: CANDIDATE_STATUS_LABELS.pending,
    first: nowMs,
    last: nowMs,
    'entry-basis': '24h内｜10万+｜≥60秒/时长缺失｜有链接｜非置顶',
    'analysis-status': '待分析（已入选未处理）',
  });
});

test('does not overwrite optional candidate timestamps with undefined values', () => {
  const candidate = candidatesFromProfiles([{
    accountId: 'creator', bloggerType: '日常', note: '', videos: [video()],
  }], { nowMs })[0];
  const fields = candidateRecordFields({
    videoId: 'video-id', account: 'account', bloggerType: 'type', title: 'title', videoLink: 'link',
    publishedAt: 'published', duration: 'duration', playCount: 'plays', note: 'note',
    suggestedStatus: 'status', firstFoundAt: 'first', lastReminderAt: 'last',
    entryBasis: 'entry-basis', analysisStatus: 'analysis-status',
  }, candidate, { firstFoundAt: nowMs });

  assert.equal('last' in fields, false);
});

test('canonicalizes a legacy candidate status when constructing record fields', () => {
  const fields = candidateRecordFields({
    videoId: 'video-id', account: 'account', bloggerType: 'type', title: 'title', videoLink: 'link',
    publishedAt: 'published', duration: 'duration', playCount: 'plays', note: 'note',
    suggestedStatus: 'status', firstFoundAt: 'first', lastReminderAt: 'last',
    entryBasis: 'entry-basis', analysisStatus: 'analysis-status',
  }, {
    suggestedStatus: '待定',
  });

  assert.equal(fields.status, CANDIDATE_STATUS_LABELS.pending);
});

test('writes entry basis and defaults a missing analysis status', () => {
  const fields = candidateRecordFields({
    videoId: 'video-id', account: 'account', bloggerType: 'type', title: 'title', videoLink: 'link',
    publishedAt: 'published', duration: 'duration', playCount: 'plays', note: 'note',
    suggestedStatus: 'status', entryBasis: 'entry-basis', analysisStatus: 'analysis-status',
  }, {
    suggestedStatus: CANDIDATE_STATUS_LABELS.pending,
  });

  assert.equal(fields['entry-basis'], '24h内｜10万+｜≥60秒/时长缺失｜有链接｜非置顶');
  assert.equal(fields['analysis-status'], '待分析（已入选未处理）');
});

test('preserves an explicit analysis status without exposing source URLs in fields', () => {
  const baseFieldIds = {
    videoId: 'video-id', account: 'account', bloggerType: 'type', title: 'title', videoLink: 'link',
    publishedAt: 'published', duration: 'duration', playCount: 'plays', note: 'note',
    suggestedStatus: 'status', entryBasis: 'entry-basis', analysisStatus: 'analysis-status',
  };
  const candidate = {
    suggestedStatus: CANDIDATE_STATUS_LABELS.pending,
    analysisStatus: '已完成',
    coverUrl: 'https://cdn.example/cover',
    mediaUrl: 'https://cdn.example/video',
  };

  const fields = candidateRecordFields(baseFieldIds, candidate);
  assert.equal('undefined' in fields, false);
  assert.doesNotMatch(JSON.stringify(fields), /cdn\.example/);
  assert.equal(fields['analysis-status'], '已完成');
});


test('preserves an existing non-empty analysis status through the real upsert update path', () => {
  const candidate = candidatesFromProfiles([{
    accountId: 'creator', bloggerType: '日常', note: '', videos: [video({ videoId: 'analyzed' })],
  }], { nowMs })[0];
  candidate.analysisStatus = '待分析（已入选未处理）';

  for (const existingAnalysisStatus of ['已完成', '待重试']) {
    const { updates } = candidateUpserts([candidate], [{
      recordId: 'rec-analyzed',
      videoId: 'analyzed',
      suggestedStatus: CANDIDATE_STATUS_LABELS.pending,
      analysisStatus: existingAnalysisStatus,
      lastReminderAt: nowMs,
    }]);

    const fields = candidateRecordFields({
      videoId: 'video-id', account: 'account', bloggerType: 'type', title: 'title', videoLink: 'link',
      publishedAt: 'published', duration: 'duration', playCount: 'plays', note: 'note',
      suggestedStatus: 'status', entryBasis: 'entry-basis', analysisStatus: 'analysis-status',
    }, updates[0].candidate);

    assert.equal(fields['analysis-status'], existingAnalysisStatus);
  }
});

test('defaults a genuinely empty analysis status for new or updated candidates', () => {
  const fieldIds = {
    videoId: 'video-id', account: 'account', bloggerType: 'type', title: 'title', videoLink: 'link',
    publishedAt: 'published', duration: 'duration', playCount: 'plays', note: 'note',
    suggestedStatus: 'status', entryBasis: 'entry-basis', analysisStatus: 'analysis-status',
  };

  for (const analysisStatus of [undefined, null, '', '   ']) {
    assert.equal(candidateRecordFields(fieldIds, {
      suggestedStatus: CANDIDATE_STATUS_LABELS.pending,
      analysisStatus,
    })['analysis-status'], '待分析（已入选未处理）');
  }
});

test('fails fast when required candidate presentation field IDs are missing', () => {
  const fieldIds = {
    videoId: 'video-id', account: 'account', bloggerType: 'type', title: 'title', videoLink: 'link',
    publishedAt: 'published', duration: 'duration', playCount: 'plays', note: 'note',
    suggestedStatus: 'status', entryBasis: 'entry-basis', analysisStatus: 'analysis-status',
  };
  const candidate = { suggestedStatus: CANDIDATE_STATUS_LABELS.pending };

  for (const [missingFieldId, invalidFieldId] of [
    ['entryBasis', undefined],
    ['analysisStatus', '   '],
    ['entryBasis', 123],
  ]) {
    assert.throws(
      () => candidateRecordFields({ ...fieldIds, [missingFieldId]: invalidFieldId }, candidate),
      new RegExp(missingFieldId),
    );
  }
});
