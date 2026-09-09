import { normalizeAccountId } from './monitor-metrics.mjs';
import { redactSensitiveText } from './sensitive-text.mjs';
import { candidateAssetsFromTikHub } from './tikhub-video-assets.mjs';

const apiOrigin = 'https://api.tikhub.io';
const oneDayMs = 24 * 60 * 60 * 1000;
const maximumVideoPages = 30;

class IncompleteVideoListError extends Error {}

function apiUrl(pathname, searchParams) {
  const url = new URL(pathname, apiOrigin);
  for (const [key, value] of Object.entries(searchParams)) url.searchParams.set(key, String(value));
  return url;
}

function apiMessage(body) {
  return redactSensitiveText(body?.message_zh || body?.message || body?.detail?.message || 'request failed');
}

async function getJson(url, apiToken, fetchImpl, label, onApiCall) {
  if (onApiCall) await onApiCall({ label, url: String(url) });
  let response;
  try {
    response = await fetchImpl(url, { headers: { Authorization: `Bearer ${apiToken}` } });
  } catch (error) {
    throw new Error(`TikHub ${label} request failed: ${redactSensitiveText(error.message || error)}`);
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
    options.onApiCall,
  );
  const resolvedSecUserId = body?.data?.sec_user_id;
  if (resolvedSecUserId === undefined || resolvedSecUserId === null || resolvedSecUserId === '') return null;
  if (typeof resolvedSecUserId !== 'string' || !resolvedSecUserId.trim()) {
    throw new Error('TikHub account resolver returned invalid sec_user_id');
  }
  const secUserId = resolvedSecUserId.trim();
  options.secUserIds.set(accountId, secUserId);
  if (options.onSecUserIdResolved) await options.onSecUserIdResolved();
  return secUserId;
}

function videoFromTikHub(video) {
  const sharedLink = [video.share_url, video.share_info?.share_url]
    .map((value) => String(value || '').trim())
    .find((value) => /^https?:\/\//i.test(value)) || '';
  return {
    videoId: String(video.aweme_id || ''),
    createTime: Number(video.create_time),
    playCount: Number(video.statistics?.play_count),
    pinned: Boolean(video.is_top || video.is_pinned),
    duration: video.duration,
    title: String(video.desc || video.title || ''),
    videoLink: sharedLink,
    ...candidateAssetsFromTikHub(video),
  };
}

function pageNeedsMoreRecentVideos(videos, queryTimeMs) {
  const cutoffMs = queryTimeMs - oneDayMs;
  const createTimes = videos.map((video) => Number(video.create_time));
  const hasInvalidCreateTime = createTimes.some(
    (createTime) => !Number.isFinite(createTime) || createTime < 1200000000,
  );
  return videos.length > 0 && (
    hasInvalidCreateTime || createTimes.every((createTime) => createTime * 1000 > cutoffMs)
  );
}

function missingVideoListError(body, label, accountId) {
  const statusCode = Number(body?.data?.status_code);
  const statusMessage = redactSensitiveText(body?.data?.status_msg || apiMessage(body));
  if (Number.isFinite(statusCode)) {
    return new IncompleteVideoListError(`TikHub ${label} status ${statusCode}: ${statusMessage}`);
  }
  return new IncompleteVideoListError(`TikHub ${label} returned no aweme_list for @${accountId}`);
}

async function readVideoPages(accountId, pathname, baseParams, label, options) {
  const videos = [];
  let maxCursor = 0;

  for (let pageNumber = 0; pageNumber < maximumVideoPages; pageNumber += 1) {
    const body = await getJson(
      apiUrl(pathname, { ...baseParams, max_cursor: maxCursor, count: 20, sort_type: 0 }),
      options.apiToken,
      options.fetchImpl,
      label,
      options.onApiCall,
    );
    const pageVideos = body?.data?.aweme_list;
    if (!Array.isArray(pageVideos)) {
      if (Number(body?.data?.status_code) === 0) return { videos, emptyResponse: true };
      throw missingVideoListError(body, label, accountId);
    }
    videos.push(...pageVideos.map(videoFromTikHub));

    if (!body.data.has_more || !pageNeedsMoreRecentVideos(pageVideos, options.queryTimeMs)) {
      return { videos, emptyResponse: false };
    }
    if (body.data.max_cursor === undefined || body.data.max_cursor === null) {
      throw new Error(`TikHub ${label} returned no max_cursor for @${accountId}`);
    }
    maxCursor = body.data.max_cursor;
  }

  throw new Error(`TikHub ${label} exceeded ${maximumVideoPages} pages within 24 hours for @${accountId}`);
}

export async function readTikHubProfile(accountId, {
  apiToken,
  fetchImpl = fetch,
  secUserIds = new Map(),
  onApiCall,
  onSecUserIdResolved,
} = {}) {
  const normalizedAccountId = normalizeAccountId(accountId);
  if (!normalizedAccountId) throw new Error(`TikHub account id is empty: ${accountId}`);
  if (!apiToken) throw new Error('TikHub API token is missing');

  const options = {
    apiToken, fetchImpl, secUserIds, onApiCall, onSecUserIdResolved, queryTimeMs: Date.now(),
  };
  const secUserId = await secUserIdForAccount(normalizedAccountId, options);
  if (secUserId) {
    try {
      const primary = await readVideoPages(
        normalizedAccountId,
        '/api/v1/tiktok/app/v3/fetch_user_post_videos',
        { sec_user_id: secUserId, region: 'US' },
        'video list',
        options,
      );
      if (!primary.emptyResponse) return { accountId: normalizedAccountId, videos: primary.videos };
    } catch (error) {
      if (!(error instanceof IncompleteVideoListError)) throw error;
    }
  }

  const fallback = await readVideoPages(
    normalizedAccountId,
    '/api/v1/tiktok/app/v3/fetch_user_post_videos_v3',
    secUserId ? { sec_user_id: secUserId } : { unique_id: normalizedAccountId },
    'V3 video list',
    options,
  );
  return { accountId: normalizedAccountId, videos: fallback.videos };
}
