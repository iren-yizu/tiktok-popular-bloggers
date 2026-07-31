import test from 'node:test';
import assert from 'node:assert/strict';
import { withTimeout } from './monitor-cdp.mjs';

test('withTimeout rejects stuck CDP commands with method name', async () => {
  await assert.rejects(
    withTimeout(new Promise(() => {}), 5, 'CDP Page.navigate'),
    /CDP Page\.navigate timed out after 5ms/,
  );
});
