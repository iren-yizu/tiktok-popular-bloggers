import assert from 'node:assert/strict';
import test from 'node:test';
import { envValue } from './tikhub-env.mjs';

test('envValue reads the requested value without exposing unrelated entries', () => {
  assert.equal(envValue('OTHER=keep\nTIKHUB_API_KEY=abc123\n', 'TIKHUB_API_KEY'), 'abc123');
});

test('envValue fails clearly when the requested value is absent', () => {
  assert.throws(() => envValue('OTHER=keep\n', 'TIKHUB_API_KEY'), /Missing TIKHUB_API_KEY/);
});
