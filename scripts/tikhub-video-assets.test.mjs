import assert from 'node:assert/strict';
import test from 'node:test';

import { candidateAssetsFromTikHub } from './tikhub-video-assets.mjs';

test('extracts candidate assets from a TikHub video response', () => {
  assert.deepEqual(candidateAssetsFromTikHub({
    video: {
      cover: { url_list: ['', 'ftp://cdn/cover', 'https://', ' https://cdn/cover '] },
      play_addr: { url_list: [null, 'http://cdn/video'] },
    },
    video_text: [' hello ', '', ' world '],
    cha_list: [{ cha_name: ' news ' }, { cha_name: ' ' }, {}, { cha_name: 'sports' }],
  }), {
    coverUrl: 'https://cdn/cover',
    mediaUrl: 'http://cdn/video',
    nativeCaptionText: 'hello\nworld',
    rawTags: ['news', 'sports'],
  });
});

test('normalizes string video text and rejects invalid asset containers', () => {
  assert.deepEqual(candidateAssetsFromTikHub({
    video: { cover: { url_list: 'https://cdn/cover' }, play_addr: null },
    video_text: '  single caption  ',
    cha_list: { cha_name: 'news' },
  }), {
    coverUrl: '',
    mediaUrl: '',
    nativeCaptionText: 'single caption',
    rawTags: [],
  });
});

test('returns empty candidates for missing or invalid input', () => {
  const emptyCandidates = {
    coverUrl: '',
    mediaUrl: '',
    nativeCaptionText: '',
    rawTags: [],
  };

  assert.deepEqual(candidateAssetsFromTikHub(), emptyCandidates);
  assert.deepEqual(candidateAssetsFromTikHub(null), emptyCandidates);
  assert.deepEqual(candidateAssetsFromTikHub([]), emptyCandidates);
});
