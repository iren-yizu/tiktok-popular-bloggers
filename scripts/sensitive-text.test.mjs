import assert from 'node:assert/strict';
import test from 'node:test';

import { redactSensitiveText } from './sensitive-text.mjs';

test('redacts API, bearer and Base tokens from errors before logging', () => {
  const redacted = redactSensitiveText(
    'Bearer api-secret; TIKHUB_API_KEY=key-secret; --base-token base-secret; base_token: base-two',
  );

  assert.equal(redacted.includes('secret'), false);
  assert.match(redacted, /Bearer \[redacted\]/);
  assert.match(redacted, /TIKHUB_API_KEY=\[redacted\]/);
  assert.match(redacted, /--base-token \[redacted\]/);
  assert.match(redacted, /base_token: \[redacted\]/);
});

test('redacts sec_user_id values from URL queries and plain text', () => {
  const redacted = redactSensitiveText(
    'https://api.example/videos?sec_user_id=sec-url&region=US sec_user_id=sec-plain sec_user_id: sec-colon {"sec_user_id":"sec-json"}',
  );

  assert.equal(redacted.includes('sec-url'), false);
  assert.equal(redacted.includes('sec-plain'), false);
  assert.equal(redacted.includes('sec-colon'), false);
  assert.equal(redacted.includes('sec-json'), false);
  assert.match(redacted, /sec_user_id=\[redacted\]/);
  assert.match(redacted, /sec_user_id: \[redacted\]/);
  assert.match(redacted, /"sec_user_id":"\[redacted\]"/);
});
