import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CANDIDATE_ENTRY_BASIS,
  englishVideoHashtags,
  formatCandidateDuration,
} from './candidate-presentation.mjs';

test('formats candidate duration for seconds and whole minutes', () => {
  assert.equal(formatCandidateDuration(0), '0s');
  assert.equal(formatCandidateDuration(45), '45s');
  assert.equal(formatCandidateDuration(60), '1min');
  assert.equal(formatCandidateDuration(80), '1min20s');
});

test('labels missing candidate duration', () => {
  for (const missingDuration of [null, undefined, '', '   ']) {
    assert.equal(formatCandidateDuration(missingDuration), '时长缺失');
  }
});

test('rejects invalid candidate duration with the input value', () => {
  for (const invalidDuration of [NaN, Infinity, -1, 60.5]) {
    assert.throws(
      () => formatCandidateDuration(invalidDuration),
      new RegExp(String(invalidDuration).replace('.', '\\.')),
    );
  }
});

test('exposes the exact candidate entry basis copy', () => {
  assert.equal(CANDIDATE_ENTRY_BASIS, '24h内｜10万+｜≥60秒/时长缺失｜有链接｜非置顶');
});

test('combines API tags then real English title hashtags with stable case-insensitive deduplication', () => {
  assert.equal(englishVideoHashtags([
    'News',
    '2026News',
    { cha_name: 'Sports' },
    { hashtag_name: 'TECH_2' },
    { name: 'news' },
  ], 'Story about #Travel, #sports, #AI2026 and #123Update.'), '#News #2026News #Sports #TECH_2 #Travel #AI2026 #123Update');
});

test('filters Chinese and non-English tags and requires a real title hashtag', () => {
  assert.equal(englishVideoHashtags([
    '新闻',
    'not a tag',
    { cha_name: '案件' },
    { hashtag_name: 'valid_tag' },
    { name: 'café' },
    '123',
    '___',
  ], 'plainWord hello#Fake #真实 #English #123 #___ 中文#Hidden ##Double'), '#valid_tag #English');
  assert.equal(englishVideoHashtags(null, '没有英文标签'), '');
});
