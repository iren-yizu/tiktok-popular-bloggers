import { normalizeAccountId } from './monitor-metrics.mjs';

const apiOrigin = 'https://api.tikhub.io';
const oneDayMs = 24 * 60 * 60 * 1000;
const maximumVideoPages = 30;

function apiUrl(pathname, searchParams) {
  const url = new URL(pathname, apiOrigin);
  for (const [key, value] of Object.entries(searchParams)) url.searchParams.set(key, String(value));
  return url;
}

function apiMessage(body) {
  return String(body?.message_zh || body?.message || body?.detail?.message || 'request failed');
}

async function getJson(url, apiToken, fetchImpl, label) {
  let response;
  try {
    response = await fetchImpl(url, { headers: { Authorization: `Bearer ${apiToken}` } });
  } catch (error) {
    throw new Error(`TikHub ${label} request failed: ${error.message || String(error)}`);
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(`TikHub ${label} HTTP ${response.status}: invalid JSON response`);
  }
  if (!response.ok) throw new Error(`TikHub ${label} HTTP ${response.status}: ${apiMessage(body)}`);
  if (body?.code !== undefined && ![0, 200].includes(Number(body.code))) {
    throw new Error(`TikHub ${label}: ${apiMessage(body)}`);
  }
  return body;
}

async function secUserIdForAccount(accountId, options) {
  const cached = options.secUserIds.get(accountId);
  if (cached) return cached;
  const body = await getJson(
    apiUrl('/api/v1/tiktok/app/v3/get_user_id_and_sec_user_id_by_username', { username: accountId }),
    options.apiToken,
    options.fetchImpl,
    'account resolver',
  );
  const secUserId = body?.data?.sec_user_id;
  if (!secUserId) throw new Error(`TikHub account resolver returned no sec_user_id for @${accountId}`);
  options.secUserIds.set(accountId, secUserId);
  return secUserId;
}

function videoFromTikHub(video) {
  return {
    videoId: String(video.aweme_id || ''),
    createTime: Number(video.create_time),
    playCount: Number(video.statistics?.play_count),
    pinned: Boolean(video.is_top || video.is_pinned),
  };
}

function pageNeedsMoreRecentVideos(videos) {
  const cutoffMs = Date.now() - oneDayMs;
  return videos.length > 0 && videos.every((video) => Number(video.create_time) * 1000 > cutoffMs);
}

export async function readTikHubProfile(accountId, { apiToken, fetchImpl = fetch, secUserIds = new Map() } = {}) {
  const normalizedAccountId = normalizeAccountId(accountId);
  if (!normalizedAccountId) throw new Error(`TikHub account id is empty: ${accountId}`);
  if (!apiToken) throw new Error('TikHub API token is missing');

  const options = { apiToken, fetchImpl, secUserIds };
  const secUserId = await secUserIdForAccount(normalizedAccountId, options);
  const videos = [];
  let maxCursor = 0;

  for (let pageNumber = 0; pageNumber < maximumVideoPages; pageNumber += 1) {
    const body = await getJson(
      apiUrl('/api/v1/tiktok/app/v3/fetch_user_post_videos', {
        sec_user_id: secUserId,
        max_cursor: maxCursor,
        count: 20,
        sort_type: 0,
        region: 'US',
      }),
      apiToken,
      fetchImpl,
      'video list',
    );
    const pageVideos = body?.data?.aweme_list;
    if (!Array.isArray(pageVideos)) throw new Error(`TikHub video list returned no aweme_list for @${normalizedAccountId}`);
    videos.push(...pageVideos.map(videoFromTikHub));

    if (!body.data.has_more || !pageNeedsMoreRecentVideos(pageVideos)) {
      return { accountId: normalizedAccountId, videos };
    }
    if (body.data.max_cursor === undefined || body.data.max_cursor === null) {
      throw new Error(`TikHub video list returned no max_cursor for @${normalizedAccountId}`);
    }
    maxCursor = body.data.max_cursor;
  }

  throw new Error(`TikHub video list exceeded ${maximumVideoPages} pages within 24 hours for @${normalizedAccountId}`);
}
