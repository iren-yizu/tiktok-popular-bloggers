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

test('falls back to V3 unique_id when the account resolver returns no sec_user_id', async () => {
  const requestedUrls = [];
  const fetchImpl = async (url) => {
    requestedUrls.push(String(url));
    if (String(url).includes('get_user_id_and_sec_user_id_by_username')) return jsonResponse({ code: 200, data: {} });
    return jsonResponse({
      code: 200,
      data: {
        aweme_list: [{ aweme_id: 'v3-video', create_time: 1786900000, is_top: 0, statistics: { play_count: 51000 } }],
        has_more: false,
        status_code: 0,
      },
    });
  };

  const profile = await readTikHubProfile('fallback-account', { apiToken: 'test-token', fetchImpl });

  assert.equal(profile.videos.length, 1);
  assert.match(requestedUrls[1], /fetch_user_post_videos_v3/);
  assert.match(requestedUrls[1], /unique_id=fallback-account/);
});

test('returns zero public videos only after V3 confirms a successful empty response', async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes('fetch_user_post_videos_v3')) {
      return jsonResponse({ code: 200, data: { status_code: 0, aweme_list: null, has_more: false } });
    }
    return jsonResponse({ code: 200, data: { status_code: 0, aweme_list: null, has_more: false } });
  };

  const profile = await readTikHubProfile('empty-public-account', {
    apiToken: 'test-token',
    fetchImpl,
    secUserIds: new Map([['empty-public-account', 'MS4wLjABAAAA-test']]),
  });

  assert.deepEqual(profile.videos, []);
});

test('does not turn a non-zero V3 status into zero videos', async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes('fetch_user_post_videos_v3')) {
      return jsonResponse({ code: 200, data: { status_code: 5, status_msg: 'invalid parameter' } });
    }
    return jsonResponse({ code: 200, data: { status_code: 0, aweme_list: null } });
  };

  await assert.rejects(
    () => readTikHubProfile('still-invalid', {
      apiToken: 'test-token',
      fetchImpl,
      secUserIds: new Map([['still-invalid', 'MS4wLjABAAAA-test']]),
    }),
    /TikHub V3 video list status 5: invalid parameter/,
  );
});
