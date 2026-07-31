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
