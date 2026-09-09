import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readSecUserIds, writeSecUserIds } from './tikhub-sec-user-id-cache.mjs';
import { readTikHubProfile } from './tikhub-profile-reader.mjs';

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test('reader persists a newly resolved sec_user_id before a later video request fails', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tikhub-reader-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = path.join(directory, 'tikhub-sec-user-ids.json');
  const secUserIds = new Map();
  const fetchImpl = async (url) => {
    if (String(url).includes('get_user_id_and_sec_user_id_by_username')) {
      return jsonResponse({ data: { sec_user_id: 'sec-new-account' } });
    }
    throw new Error('video service unavailable');
  };

  await assert.rejects(
    () => readTikHubProfile('new.account', {
      apiToken: 'test-token', fetchImpl, secUserIds,
      onSecUserIdResolved: () => writeSecUserIds(cachePath, secUserIds),
    }),
    /TikHub video list request failed: video service unavailable/,
  );

  assert.deepEqual(await readSecUserIds(cachePath), new Map([['new.account', 'sec-new-account']]));
});

test('reader does not persist an existing sec_user_id cache hit', async () => {
  let resolved = 0;
  await readTikHubProfile('cached.account', {
    apiToken: 'test-token',
    secUserIds: new Map([['cached.account', 'sec-cached-account']]),
    onSecUserIdResolved: () => { resolved += 1; },
    fetchImpl: async () => jsonResponse({ data: { aweme_list: [], has_more: false } }),
  });

  assert.equal(resolved, 0);
});

test('reader redacts cached sec_user_id values from fetch errors', async () => {
  const secUserId = 'sec-cached-sensitive-value';

  await assert.rejects(
    () => readTikHubProfile('cached.account', {
      apiToken: 'test-token',
      secUserIds: new Map([['cached.account', secUserId]]),
      fetchImpl: async (url) => { throw new Error(`request failed: ${url}`); },
    }),
    (error) => /TikHub video list request failed/.test(error.message) && !error.message.includes(secUserId),
  );
});

test('reader redacts sec_user_id from HTTP and API response errors', async (t) => {
  const cases = [
    { name: 'HTTP error', response: { ok: false, status: 403, body: { message: 'denied sec_user_id=sec-http-sensitive' } }, secret: 'sec-http-sensitive' },
    { name: 'API code error', response: { ok: true, status: 200, body: { code: 403, message: 'denied sec_user_id: sec-code-sensitive' } }, secret: 'sec-code-sensitive' },
  ];

  for (const item of cases) {
    await t.test(item.name, async () => {
      await assert.rejects(
        () => readTikHubProfile('cached.account', {
          apiToken: 'test-token', secUserIds: new Map([['cached.account', 'sec-cached']]),
          fetchImpl: async () => jsonResponse(item.response.body, item.response.status),
        }),
        (error) => /TikHub video list/.test(error.message) && !error.message.includes(item.secret),
      );
    });
  }
});

test('reader redacts sec_user_id from a V3 status message', async () => {
  const secret = 'sec-v3-sensitive';
  await assert.rejects(
    () => readTikHubProfile('cached.account', {
      apiToken: 'test-token', secUserIds: new Map([['cached.account', 'sec-cached']]),
      fetchImpl: async (url) => jsonResponse({ data: {
        status_code: 5,
        status_msg: String(url).includes('videos_v3') ? `invalid sec_user_id=${secret}` : 'use V3',
      } }),
    }),
    (error) => /V3 video list status 5/.test(error.message) && !error.message.includes(secret),
  );
});

test('reader rejects invalid resolver sec_user_id values before callbacks or video requests', async (t) => {
  for (const value of [{}, '   ']) {
    await t.test(typeof value === 'string' ? 'whitespace' : 'object', async () => {
      const requests = [];
      const secUserIds = new Map();
      let resolved = 0;
      await assert.rejects(
        () => readTikHubProfile('invalid.account', {
          apiToken: 'test-token', secUserIds,
          onSecUserIdResolved: () => { resolved += 1; },
          fetchImpl: async (url) => {
            requests.push(String(url));
            return jsonResponse({ data: { sec_user_id: value } });
          },
        }),
        /invalid sec_user_id/,
      );
      assert.equal(requests.length, 1);
      assert.equal(secUserIds.size, 0);
      assert.equal(resolved, 0);
    });
  }
});
