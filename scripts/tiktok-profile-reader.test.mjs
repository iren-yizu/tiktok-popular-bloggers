import test from 'node:test';
import assert from 'node:assert/strict';
import { profilePageUrl, statsFromUniversalDataText } from './tiktok-profile-reader.mjs';
import * as profileReader from './tiktok-profile-reader.mjs';

test('opens profile pages without language query so video grid can recover', () => {
  assert.equal(profilePageUrl('mainstreetkp'), 'https://www.tiktok.com/@mainstreetkp');
});

test('reads playCount from TikTok universal data itemStruct', () => {
  const raw = JSON.stringify({
    __DEFAULT_SCOPE__: {
      'webapp.video-detail': {
        itemInfo: {
          itemStruct: {
            id: '7667649043388009742',
            stats: {
              diggCount: 30100,
              commentCount: 500,
              playCount: 275800,
              shareCount: 587,
            },
          },
        },
      },
    },
  });

  assert.deepEqual(statsFromUniversalDataText(raw, '7667649043388009742'), {
    diggCount: 30100,
    commentCount: 500,
    playCount: 275800,
    shareCount: 587,
  });
});

test('reads TikTok createTime with detail stats', () => {
  assert.equal(typeof profileReader.videoDetailFromUniversalDataText, 'function');
  const raw = JSON.stringify({ itemStruct: { id: '7668308619070344461', createTime: '1785420000', stats: { playCount: 29400 } } });

  assert.deepEqual(profileReader.videoDetailFromUniversalDataText(raw, '7668308619070344461'), {
    createTime: 1785420000,
    stats: { playCount: 29400 },
  });
});

test('reads only requested profile video statistics from internal JSON', () => {
  const raw = JSON.stringify({
    ItemModule: {
      '7001': { id: '7001', createTime: '1785000000', stats: { playCount: 52000 } },
      '7002': { id: '7002', createTime: '1784900000', stats: { playCount: 9000 } },
    },
  });

  assert.deepEqual(profileReader.profileVideoDetailsFromUniversalDataText(raw, ['7001']), {
    '7001': { createTime: 1785000000, stats: { playCount: 52000 } },
  });
});

test('reads requested profile video statistics from React props values', () => {
  const reactPropsValues = [{
    children: {
      item: { id: '7003', createTime: '1785000100', stats: { playCount: 88000 } },
    },
  }];

  assert.deepEqual(profileReader.profileVideoDetailsFromObjects(reactPropsValues, ['7003']), {
    '7003': { createTime: 1785000100, stats: { playCount: 88000 } },
  });
});

test('uses video detail only when profile JSON has no internal play count', () => {
  assert.deepEqual(profileReader.videoIdsMissingInternalPlayCount([
    { videoId: '7001', stats: { playCount: 52000 } },
    { videoId: '7002' },
    { videoId: '7003', stats: { playCount: 0 } },
  ]), ['7002']);
});

test('does not mark verified videos beyond the detail check limit as incomplete', () => {
  assert.equal(profileReader.missingStatsBeyondDetailCheckLimit([
    { videoId: '7001', stats: { playCount: 52000 } },
    { videoId: '7002', stats: { playCount: 0 } },
  ], 1), 0);
});
