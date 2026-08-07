import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDateTime,
  metricsFromVideos,
  monitorStatusFromMetrics,
  nextNoBurstDays,
  nicknameFromProfile,
  shouldReplaceNickname,
} from './monitor-metrics.mjs';
import * as monitorMetrics from './monitor-metrics.mjs';

test('metrics use internal playCount before profile-card text', () => {
  const now = Date.now();
  const recentVideoId = String(BigInt(Math.floor(now / 1000)) << 32n);
  const metrics = metricsFromVideos([{
    videoId: recentVideoId,
    text: '30K',
    playText: '30K',
    playCount: 275800,
    pinned: false,
  }], 'Asia/Shanghai');

  assert.equal(metrics.todayVideoCount, 1);
  assert.equal(metrics.viral50kCount, 1);
  assert.equal(metrics.viral10kCount, 1);
  assert.equal(metrics.viral30kCount, 1);
  assert.equal(metrics.viral20kCount, 1);
  assert.equal(metrics.viral100kCount, 1);
});

test('metrics use TikTok internal createTime before an older video-id timestamp', () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const staleVideoId = String(BigInt(nowSeconds - 24 * 60 * 60 - 600) << 32n);
  const metrics = metricsFromVideos([{
    videoId: staleVideoId,
    createTime: String(nowSeconds - 23 * 60 * 60 - 30 * 60),
    playCount: 29400,
    pinned: false,
  }], 'Asia/Shanghai');

  assert.equal(metrics.todayVideoCount, 1);
  assert.equal(metrics.viral50kCount, 0);
  assert.equal(metrics.viral10kCount, 1);
  assert.equal(metrics.viral30kCount, 0);
});

test('existing profiles refresh profile metadata only on the configured weekly day', () => {
  assert.equal(typeof monitorMetrics.shouldRefreshProfileMetadata, 'function');
  assert.equal(monitorMetrics.shouldRefreshProfileMetadata('https://www.tiktok.com/@alpha', new Date('2026-07-31T00:00:00Z'), 'Asia/Shanghai', 1), false);
  assert.equal(monitorMetrics.shouldRefreshProfileMetadata('https://www.tiktok.com/@alpha', new Date('2026-08-03T00:00:00Z'), 'Asia/Shanghai', 1), true);
  assert.equal(monitorMetrics.shouldRefreshProfileMetadata('', new Date('2026-07-31T00:00:00Z'), 'Asia/Shanghai', 1), true);
});

test('a row without a run status initializes static profile data even with a preset profile URL', () => {
  assert.equal(typeof monitorMetrics.shouldInitializeProfile, 'function');
  assert.equal(monitorMetrics.shouldInitializeProfile('https://www.tiktok.com/@alpha', ''), true);
  assert.equal(monitorMetrics.shouldInitializeProfile('https://www.tiktok.com/@alpha', '成功'), false);
});

test('metrics count 10k videos in the legacy viral20k field', () => {
  const now = Math.floor(Date.now() / 1000);
  const firstRecentVideoId = String(BigInt(now) << 32n);
  const secondRecentVideoId = String(BigInt(now - 60) << 32n);
  const metrics = metricsFromVideos([
    { videoId: firstRecentVideoId, playCount: 15000, pinned: false },
    { videoId: secondRecentVideoId, playCount: 9999, pinned: false },
  ], 'Asia/Shanghai');

  assert.equal(metrics.viral10kCount, 1);
  assert.equal(metrics.viral20kCount, 1);
});

test('metrics reject recent videos without internal playCount', () => {
  const recentVideoId = String(BigInt(Math.floor(Date.now() / 1000)) << 32n);

  assert.throws(() => metricsFromVideos([{
    videoId: recentVideoId,
    playText: '999K',
    pinned: false,
  }], 'Asia/Shanghai'), /Recent video .* missing internal playCount/);
});

test('metrics choose latest video by id timestamp instead of page order', () => {
  const now = Math.floor(Date.now() / 1000);
  const oldVideoId = String(BigInt(now - 3600) << 32n);
  const newVideoId = String(BigInt(now) << 32n);
  const metrics = metricsFromVideos([
    { videoId: oldVideoId, playCount: 1000, pinned: false },
    { videoId: newVideoId, playCount: 1000, pinned: false },
  ], 'Asia/Shanghai');

  assert.equal(metrics.latestDateTime, formatDateTime(new Date(now * 1000), 'Asia/Shanghai'));
});

test('monitor status focuses profiles with at least three 10k viral videos in 24 hours', () => {
  const recentTime = formatDateTime(new Date(), 'Asia/Shanghai');
  const focusedStatus = monitorStatusFromMetrics({
    viral20kCount: 1,
    viral100kCount: 1,
  }, 0, recentTime);
  const status = monitorStatusFromMetrics({
    viral20kCount: 3,
    viral100kCount: 0,
  }, 0, recentTime);

  assert.equal(status, focusedStatus);
});

test('monitor status does not focus profiles with only two 10k viral videos', () => {
  const recentTime = formatDateTime(new Date(), 'Asia/Shanghai');
  const focusedStatus = monitorStatusFromMetrics({
    viral20kCount: 1,
    viral100kCount: 1,
  }, 0, recentTime);
  const status = monitorStatusFromMetrics({
    viral20kCount: 2,
    viral100kCount: 0,
  }, 0, recentTime);

  assert.notEqual(status, focusedStatus);
});

test('nickname uses memorable account identity instead of generic content labels', () => {
  assert.equal(nicknameFromProfile({
    accountId: 'messybecky',
    displayName: 'Messy Becky',
    bio: 'true crime updates',
    bodyText: '',
  }), '贝姬爆料姐');
  assert.equal(nicknameFromProfile({
    accountId: 'the.nurse.erica',
    displayName: 'Nurse Erica',
    bio: 'registered nurse',
    bodyText: '',
  }), '金发听诊姐');
});

test('generic nicknames are replaceable but memorable nicknames are kept', () => {
  assert.equal(shouldReplaceNickname('案件讲述姐'), true);
  assert.equal(shouldReplaceNickname('口播博主号'), true);
  assert.equal(shouldReplaceNickname('金发墨镜姐'), false);
});

test('unknown profiles use account anchored nicknames instead of generic labels', () => {
  assert.equal(nicknameFromProfile({
    accountId: 'cees_evryting',
    displayName: 'Cees Evryting',
    bio: 'true crime updates',
    bodyText: '',
  }), 'Cees案件姐');
  assert.equal(nicknameFromProfile({
    accountId: 'ray_bay_bay',
    displayName: 'ray bay bay',
    bio: '',
    bodyText: '',
  }), 'Ray口播号');
});

test('known visual nickname rules do not match unrelated page body text', () => {
  assert.equal(nicknameFromProfile({
    accountId: 'truecrimecam',
    displayName: 'True Crime Cam',
    bio: 'true crime cases',
    bodyText: 'Recommended videos include kadishalynnnn and hailtheking23',
  }), 'CrimeCam姐');
  assert.equal(nicknameFromProfile({
    accountId: 'hailtheking23',
    displayName: 'Hail The King',
    bio: '',
    bodyText: '',
  }), '黑胡西装哥');
  assert.equal(nicknameFromProfile({
    accountId: 'randomnews',
    displayName: 'Random News',
    bio: 'king trial update',
    bodyText: '',
  }), 'Random案件哥');
});

test('no-burst days only increments once per date', () => {
  const metrics = { viral10kCount: 0 };

  assert.equal(nextNoBurstDays(metrics, 2, '2026-07-29 00:00:00', '2026-07-29 00:00:00'), 2);
  assert.equal(nextNoBurstDays(metrics, 2, '2026-07-28 00:00:00', '2026-07-29 00:00:00'), 3);
  assert.equal(nextNoBurstDays({ viral10kCount: 1 }, 2, '2026-07-29 00:00:00', '2026-07-29 00:00:00'), 0);
});
