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
          duration: 61,
          desc: '真实标题',
          share_info: { share_url: 'https://www.tiktok.com/t/ZT-real-share/' },
          video: {
            cover: { url_list: ['https://cdn/cover'] },
            play_addr: { url_list: ['https://cdn/video'] },
          },
          video_text: ['第一行', '第二行'],
          cha_list: [{ cha_name: '新闻' }],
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
      duration: 61,
      title: '真实标题',
      videoLink: 'https://www.tiktok.com/t/ZT-real-share/',
      coverUrl: 'https://cdn/cover',
      mediaUrl: 'https://cdn/video',
      nativeCaptionText: '第一行\n第二行',
      rawTags: ['新闻'],
    }],
  });
  assert.equal(secUserIds.get('example.account'), 'MS4wLjABAAAA-test');
  assert.equal(requestedUrls.length, 2);
  assert.match(requestedUrls[0], /username=example.account/);
  assert.match(requestedUrls[1], /sec_user_id=MS4wLjABAAAA-test/);
});

test('TikHub reader never invents a video link when the response has no shared link', async () => {
  const fetchImpl = async () => jsonResponse({
    data: {
      aweme_list: [{
        aweme_id: 'no-share',
        create_time: 1786900000,
        duration: 60,
        desc: '无链接视频',
        statistics: { play_count: 101000 },
      }],
      has_more: false,
    },
  });

  const profile = await readTikHubProfile('no-share', {
    apiToken: 'test-token',
    fetchImpl,
    secUserIds: new Map([['no-share', 'MS4wLjABAAAA-test']]),
  });

  assert.equal(profile.videos[0].videoLink, '');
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

test('TikHub reader continues paging when a page contains no valid create time', async () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const requestedUrls = [];
  const fetchImpl = async (url) => {
    requestedUrls.push(String(url));
    if (requestedUrls.length === 1) {
      return jsonResponse({
        data: {
          aweme_list: [{ aweme_id: 'invalid-time', create_time: 'not-a-time', statistics: { play_count: 10 } }],
          has_more: true,
          max_cursor: 99,
        },
      });
    }
    return jsonResponse({
      data: {
        aweme_list: [{ aweme_id: 'older', create_time: nowSeconds - 2 * 24 * 60 * 60, statistics: { play_count: 10 } }],
        has_more: false,
      },
    });
  };

  const profile = await readTikHubProfile('invalid-time-page', {
    apiToken: 'test-token',
    fetchImpl,
    secUserIds: new Map([['invalid-time-page', 'MS4wLjABAAAA-test']]),
  });

  assert.equal(profile.videos.length, 2);
  assert.equal(requestedUrls.length, 2);
  assert.match(requestedUrls[1], /max_cursor=99/);
});

test('TikHub reader continues paging when a page mixes an invalid and an expired create time', async () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const requestedUrls = [];
  const fetchImpl = async (url) => {
    requestedUrls.push(String(url));
    if (requestedUrls.length === 1) {
      return jsonResponse({
        data: {
          aweme_list: [
            { aweme_id: 'invalid-time', create_time: '', statistics: { play_count: 10 } },
            { aweme_id: 'expired-time', create_time: nowSeconds - 2 * 24 * 60 * 60, statistics: { play_count: 10 } },
          ],
          has_more: true,
          max_cursor: 99,
        },
      });
    }
    return jsonResponse({
      data: {
        aweme_list: [{ aweme_id: 'older', create_time: nowSeconds - 3 * 24 * 60 * 60, statistics: { play_count: 10 } }],
        has_more: false,
      },
    });
  };

  await readTikHubProfile('mixed-time-page', {
    apiToken: 'test-token',
    fetchImpl,
    secUserIds: new Map([['mixed-time-page', 'MS4wLjABAAAA-test']]),
  });

  assert.equal(requestedUrls.length, 2);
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

test('TikHub reader invokes the API-call hook before every fetch', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(`fetch:${String(url).includes('get_user_id_and_sec_user_id_by_username') ? 'resolver' : 'videos'}`);
    return jsonResponse({
      code: 200,
      data: String(url).includes('get_user_id_and_sec_user_id_by_username')
        ? { sec_user_id: 'MS4wLjABAAAA-test' }
        : { aweme_list: [], has_more: false },
    });
  };

  await readTikHubProfile('call-hook', {
    apiToken: 'test-token',
    fetchImpl,
    onApiCall: ({ label }) => calls.push(`hook:${label}`),
  });

  assert.deepEqual(calls, [
    'hook:account resolver',
    'fetch:resolver',
    'hook:video list',
    'fetch:videos',
  ]);
});
