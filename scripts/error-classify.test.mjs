import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyError } from './error-classify.mjs';

test('account-level permanent errors are classified permanent (A4)', () => {
  assert.equal(classifyError(new Error('TikHub video list status 2483: author is private')), 'permanent');
  assert.equal(classifyError(new Error('TikHub account resolver status 10202: user not exist')), 'permanent');
  assert.equal(classifyError(new Error('TikHub V3 video list status_code 10216: account banned')), 'permanent');
  assert.equal(classifyError(new Error('user not exist: @gone')), 'permanent');
  assert.equal(classifyError(new Error('TikHub V3 video list status 5: 参数无效')), 'permanent');
});

test('network and server errors stay transient so they are retried', () => {
  assert.equal(classifyError(new Error('TikHub video list request failed: fetch failed')), 'transient');
  assert.equal(classifyError(new Error('TikHub video list HTTP 500: internal')), 'transient');
  assert.equal(classifyError(new Error('TikHub video list HTTP 429: too many requests')), 'transient');
  assert.equal(classifyError(new Error('command timed out after 60000ms')), 'transient');
  assert.equal(classifyError(new Error('TikHub account resolver HTTP 403: forbidden')), 'transient');
  assert.equal(classifyError(new Error('something unreadable')), 'transient');
});
