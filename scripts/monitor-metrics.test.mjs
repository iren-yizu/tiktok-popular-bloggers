import assert from 'node:assert/strict';
import test from 'node:test';
import { metricsFromVideos, normalizeAccountId, todayDateTime } from './monitor-metrics.mjs';

test('normalizes TikTok account ids from handles and profile links', () => {
  assert.equal(normalizeAccountId('@Example.Account'), 'example.account');
  assert.equal(normalizeAccountId('https://www.tiktok.com/@Example.Account?lang=en'), 'example.account');
});

test('counts each 24-hour play threshold from TikHub internal play counts', () => {
  const now = Math.floor(Date.now() / 1000);
  const metrics = metricsFromVideos([
    { videoId: 'a', createTime: now - 60, playCount: 1300000, pinned: false },
    { videoId: 'b', createTime: now - 120, playCount: 350000, pinned: false },
    { videoId: 'c', createTime: now - 180, playCount: 110000, pinned: false },
    { videoId: 'd', createTime: now - 240, playCount: 51000, pinned: false },
  ]);

  assert.deepEqual(metrics, {
    viral50kCount: 4,
    viral100kCount: 3,
    viral300kCount: 2,
    viral1mCount: 1,
  });
});

test('ignores pinned and expired videos while rejecting incomplete recent data', () => {
  const now = Math.floor(Date.now() / 1000);
  assert.deepEqual(metricsFromVideos([
    { videoId: 'pinned', createTime: now - 60, playCount: 1000000, pinned: true },
    { videoId: 'old', createTime: now - 86460, playCount: 1000000, pinned: false },
  ]), {
    viral50kCount: 0,
    viral100kCount: 0,
    viral300kCount: 0,
    viral1mCount: 0,
  });
  assert.throws(() => metricsFromVideos([
    { videoId: 'missing', createTime: now - 60, pinned: false },
  ]), /missing internal playCount/);
});

test('formats the update date for a Feishu datetime field', () => {
  assert.match(todayDateTime('Asia/Shanghai'), /^\d{4}-\d{2}-\d{2} 00:00:00$/);
});
