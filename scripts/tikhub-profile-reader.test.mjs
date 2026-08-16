import assert from 'node:assert/strict';
import test from 'node:test';
import { readTikHubProfile } from './tikhub-profile-reader.mjs';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

test('TikHub reader resolves an account once and maps internal video stats', async () => {
  const requestedUrls = [];
  const secUserIds = new Map();
  const fetchImpl = async (url) => {
    requestedUrls.push(String(url));
    if (String(url).includes('get_user_id_and_sec_user_id_by_username')) {
      return jsonResponse({ code: 200, data: { user_id: '123', sec_user_id: 'MS4wLjABAAAA-test' } });
    }
    return jsonResponse({
      code: 200,
      data: {
        aweme_list: [{
          aweme_id: '7668308612345678901',
          create_time: 1786900000,
          is_top: 0,
          statistics: { play_count: 101000 },
        }],
        has_more: false,
      },
    });
  };

  const profile = await readTikHubProfile('Example.Account', {
    apiToken: 'test-token',
    fetchImpl,
    secUserIds,
  });

  assert.deepEqual(profile, {
    accountId: 'example.account',
    videos: [{
      videoId: '7668308612345678901',
      createTime: 1786900000,
      playCount: 101000,
      pinned: false,
    }],
  });
  assert.equal(secUserIds.get('example.account'), 'MS4wLjABAAAA-test');
  assert.equal(requestedUrls.length, 2);
  assert.match(requestedUrls[0], /username=example.account/);
  assert.match(requestedUrls[1], /sec_user_id=MS4wLjABAAAA-test/);
});

test('TikHub reader fails instead of treating an unexpected video response as zero videos', async () => {
  const fetchImpl = async () => jsonResponse({ data: { status_msg: 'No more videos' } });

  await assert.rejects(
    () => readTikHubProfile('empty-result', {
      apiToken: 'test-token',
      fetchImpl,
      secUserIds: new Map([['empty-result', 'MS4wLjABAAAA-test']]),
    }),
    /returned no aweme_list/,
  );
});

test('TikHub reader reads a second page when the first page is entirely within 24 hours', async () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const requestedUrls = [];
  const fetchImpl = async (url) => {
    requestedUrls.push(String(url));
    if (requestedUrls.length === 1) {
      return jsonResponse({
        data: {
          aweme_list: [{ aweme_id: 'first', create_time: nowSeconds - 60, is_top: 0, statistics: { play_count: 51000 } }],
          has_more: true,
          max_cursor: 99,
        },
      });
    }
    return jsonResponse({
      data: {
        aweme_list: [{ aweme_id: 'second', create_time: nowSeconds - 3600, is_top: 0, statistics: { play_count: 120000 } }],
        has_more: false,
      },
    });
  };

  const profile = await readTikHubProfile('fast-poster', {
    apiToken: 'test-token',
    fetchImpl,
    secUserIds: new Map([['fast-poster', 'MS4wLjABAAAA-test']]),
  });

  assert.equal(profile.videos.length, 2);
  assert.match(requestedUrls[1], /max_cursor=99/);
});

test('TikHub reader keeps authorization out of API error messages', async () => {
  const fetchImpl = async () => jsonResponse({
    message: 'permission denied',
    echoed_headers: { authorization: 'Bearer test-token' },
  }, 403);

  await assert.rejects(
    () => readTikHubProfile('denied', {
      apiToken: 'test-token',
      fetchImpl,
      secUserIds: new Map([['denied', 'MS4wLjABAAAA-test']]),
    }),
    (error) => /HTTP 403: permission denied/.test(error.message) && !error.message.includes('test-token'),
  );
});
