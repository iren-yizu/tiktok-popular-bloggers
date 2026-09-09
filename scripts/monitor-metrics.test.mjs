import assert from 'node:assert/strict';
import test from 'node:test';
import { metricsFromVideos, normalizeAccountId, todayDateTime } from './monitor-metrics.mjs';

test('normalizes TikTok account ids from handles and profile links', () => {
  assert.equal(normalizeAccountId('@Example.Account'), 'example.account');
  assert.equal(normalizeAccountId('https://www.tiktok.com/@Example.Account?lang=en'), 'example.account');
  assert.equal(normalizeAccountId('[The.Legal.NP](http://the.legal.np)'), 'the.legal.np');
});

test('counts 100k, 300k and 500k tiers as mutually exclusive ranges', () => {
  const now = Math.floor(Date.now() / 1000);
  const metrics = metricsFromVideos([
    { videoId: '100', createTime: now - 60, playCount: 100000, pinned: false, duration: 60 },
    { videoId: '300', createTime: now - 120, playCount: 300000, pinned: false, duration: 60 },
    { videoId: '500', createTime: now - 180, playCount: 500000, pinned: false, duration: 60 },
  ]);

  assert.deepEqual(metrics.tierCounts, { viral100k: 1, viral300k: 1, viral500k: 1 });
  assert.equal('viral50kCount' in metrics, false);
  assert.equal('viral1mCount' in metrics, false);
  assert.deepEqual(metrics.qualifyingVideos.map((video) => video.videoId), ['500', '300', '100']);
});

test('ignores pinned and expired videos', () => {
  const now = Math.floor(Date.now() / 1000);
  const metrics = metricsFromVideos([
    { videoId: 'pinned', createTime: now - 60, playCount: 1000000, pinned: true },
    { videoId: 'old', createTime: now - 86460, playCount: 1000000, pinned: false },
  ]);
  assert.deepEqual(metrics.tierCounts, { viral100k: 0, viral300k: 0, viral500k: 0 });
  assert.deepEqual(metrics.qualifyingVideos, []);
});

test('excludes missing-play and short videos while retaining metadata for missing-duration candidates', () => {
  const now = Math.floor(Date.now() / 1000);
  const metrics = metricsFromVideos([
    { videoId: 'missing-play', createTime: now - 60, pinned: false, duration: 60 },
    { videoId: 'short', createTime: now - 120, playCount: 500000, pinned: false, duration: 59 },
    { videoId: 'missing-duration', createTime: now - 180, playCount: 100000, pinned: false, title: '无时长视频', videoUrl: 'https://www.tiktok.com/@a/video/missing-duration' },
    { videoId: 'valid', createTime: now - 240, playCount: 300000, pinned: false, duration: 60, title: '完整元数据视频', videoUrl: 'https://www.tiktok.com/@a/video/valid' },
  ]);

  assert.equal(metrics.skippedVideos, 2);
  assert.deepEqual(metrics.tierCounts, { viral100k: 1, viral300k: 1, viral500k: 0 });
  assert.deepEqual(metrics.qualifyingVideos.map((video) => ({
    videoId: video.videoId,
    createTime: video.createTime,
    playCount: video.playCount,
    duration: video.duration,
    durationMissing: video.durationMissing,
    title: video.title,
    videoUrl: video.videoUrl,
  })), [
    {
      videoId: 'valid',
      createTime: now - 240,
      playCount: 300000,
      duration: 60,
      durationMissing: false,
      title: '完整元数据视频',
      videoUrl: 'https://www.tiktok.com/@a/video/valid',
    },
    {
      videoId: 'missing-duration',
      createTime: now - 180,
      playCount: 100000,
      duration: undefined,
      durationMissing: true,
      title: '无时长视频',
      videoUrl: 'https://www.tiktok.com/@a/video/missing-duration',
    },
  ]);
});

test('excludes invalid known durations and counts them as skipped', () => {
  const now = Math.floor(Date.now() / 1000);
  const metrics = metricsFromVideos([
    { videoId: 'negative-duration', createTime: now - 60, playCount: 500000, pinned: false, duration: -1 },
    { videoId: 'non-numeric-duration', createTime: now - 120, playCount: 500000, pinned: false, duration: 'abc' },
    { videoId: 'valid-duration', createTime: now - 180, playCount: 100000, pinned: false, duration: 60 },
  ]);

  assert.equal(metrics.skippedVideos, 2);
  assert.deepEqual(metrics.tierCounts, { viral100k: 1, viral300k: 0, viral500k: 0 });
  assert.deepEqual(metrics.qualifyingVideos.map((video) => video.videoId), ['valid-duration']);
});

test('includes the exact 24-hour boundary and excludes earlier and future videos', (t) => {
  const queryTimeMs = Date.UTC(2026, 8, 6, 12, 0, 0);
  t.mock.method(Date, 'now', () => queryTimeMs);
  const metrics = metricsFromVideos([
    { videoId: 'boundary', createTime: (queryTimeMs - 24 * 60 * 60 * 1000) / 1000, playCount: 100000, pinned: false, duration: 60 },
    { videoId: 'older', createTime: (queryTimeMs - 24 * 60 * 60 * 1000 - 1000) / 1000, playCount: 500000, pinned: false, duration: 60 },
    { videoId: 'future', createTime: (queryTimeMs + 1000) / 1000, playCount: 500000, pinned: false, duration: 60 },
  ]);

  assert.deepEqual(metrics.tierCounts, { viral100k: 1, viral300k: 0, viral500k: 0 });
  assert.deepEqual(metrics.qualifyingVideos.map((video) => video.videoId), ['boundary']);
  assert.equal(metrics.skippedVideos, 0);
});

test('uses the supplied group query time for the rolling 24-hour window', () => {
  const queryTimeMs = Date.UTC(2030, 0, 1, 12, 0, 0);
  const metrics = metricsFromVideos([
    {
      videoId: 'valid-at-query-time',
      createTime: (queryTimeMs - 23 * 60 * 60 * 1000) / 1000,
      playCount: 100_000,
      pinned: false,
      duration: 60,
    },
  ], { queryTimeMs });

  assert.deepEqual(metrics.qualifyingVideos.map((video) => video.videoId), ['valid-at-query-time']);
});

test('qualifying videos are sorted by play count descending', () => {
  const now = Math.floor(Date.now() / 1000);
  const metrics = metricsFromVideos([
    { videoId: 'small', createTime: now - 60, playCount: 100000, pinned: false, duration: 60 },
    { videoId: 'big', createTime: now - 60, playCount: 900000, pinned: false, duration: 60 },
  ]);
  assert.deepEqual(metrics.qualifyingVideos.map((v) => v.videoId), ['big', 'small']);
});

test('formats the update date for a Feishu datetime field', () => {
  assert.match(todayDateTime('Asia/Shanghai'), /^\d{4}-\d{2}-\d{2} 00:00:00$/);
});
