import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { connectCdpPage, evaluate, saveScreenshot, wait } from './monitor-cdp.mjs';
import { videoCreatedAt } from './monitor-metrics.mjs';
import { profileVideoDetailsFromObjects, profileVideoDetailsFromUniversalDataText, videoDetailFromUniversalDataText } from './tiktok-video-detail.mjs';

export { profileVideoDetailsFromObjects, profileVideoDetailsFromUniversalDataText, statsFromUniversalDataText, videoDetailFromUniversalDataText } from './tiktok-video-detail.mjs';

function detailExpression(videoId) {
  return `(() => {
    const raw = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__')?.textContent || '{}';
    return (${videoDetailFromUniversalDataText.toString()})(raw, ${JSON.stringify(videoId)});
  })()`;
}

export function profilePageUrl(accountId) {
  return `https://www.tiktok.com/@${accountId}`;
}

function profileExpression(accountId) {
  return `(() => {
    const accountId = ${JSON.stringify(accountId)};
    const clean = (value) => (value || '').replace(/\\s+/g, ' ').trim();
    const bodyText = document.body.innerText || '';
    const stat = (name) => clean(document.querySelector('[data-e2e="' + name + '"]')?.innerText);
    const fallback = (label) => {
      const match = bodyText.match(new RegExp('([\\\\d.,]+\\\\s*[KMB]?)\\\\s*' + label, 'i'));
      return match ? match[1].replace(/\\s+/g, '') : '';
    };
    const imageCandidates = [...document.querySelectorAll('img')].map((img) => {
      const rect = img.getBoundingClientRect();
      const link = img.closest('a')?.href || '';
      const alt = img.alt || '';
      const heroAvatar = !link && rect.y >= 20 && rect.y <= 260 && rect.x >= 180 && rect.x <= 560
        && rect.width >= 110 && rect.height >= 110;
      const topProfile = rect.y >= 20 && rect.y <= 300 && rect.x <= 560;
      const avatarHint = /avatar|profile|photo|picture/i.test(alt + ' ' + img.src);
      const notVideo = !/\\/video\\//.test(link);
      const dataE2e = img.closest('[data-e2e]')?.getAttribute('data-e2e') || '';
      const score = (heroAvatar ? 320 : 0) + (topProfile ? 90 : 0) + (avatarHint ? 40 : 0)
        + (!link ? 100 : 0) + (notVideo ? 30 : -200) + (dataE2e === 'user-page' && link ? -180 : 0)
        + Math.min(120, rect.width + rect.height);
      return { src: img.src, alt, score, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
        right: rect.right, bottom: rect.bottom }, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight };
    }).filter((img) => img.src && img.naturalWidth >= 60 && img.naturalHeight >= 60
      && img.rect.width >= 48 && img.rect.height >= 48);
    const avatar = imageCandidates.sort((a, b) => b.score - a.score)[0] || null;
    const links = [...document.querySelectorAll('a[href*="/@' + accountId + '/video/"]')];
    const seen = new Set();
    const videos = [];
    for (const link of links) {
      const href = link.href.split('?')[0];
      if (seen.has(href)) continue;
      seen.add(href);
      const card = link.closest('[data-e2e*="post"], div') || link;
      const text = clean(card.innerText || link.innerText || '');
      const playText = clean(card.querySelector('[data-e2e="video-views"]')?.innerText)
        || (text.match(/(?:^|\\s)([\\d.]+\\s*[KMB]?)(?:\\s|$)/i)?.[1] || '');
      videos.push({ href, videoId: href.match(/video\\/(\\d+)/)?.[1] || '',
        text, playText, pinned: /Pinned|\\u7f6e\\u9876|\\u5df2\\u7f6e\\u9876/i.test(text) });
    }
    const reactPropsValues = [];
    for (const link of links) {
      let element = link;
      for (let parent = 0; element && parent < 5; parent += 1, element = element.parentElement) {
        for (const key of Object.keys(element)) {
          if (key.startsWith('__reactProps')) reactPropsValues.push(element[key]);
        }
      }
    }
    const profileDetailsFromObjects = (${profileVideoDetailsFromObjects.toString()});
    const reactDetailsByVideoId = profileDetailsFromObjects(reactPropsValues, videos.map((video) => video.videoId));
    const missingVideoIds = videos.filter((video) => !reactDetailsByVideoId[video.videoId]).map((video) => video.videoId);
    const raw = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__')?.textContent || '{}';
    const universalDetailsByVideoId = missingVideoIds.length > 0
      ? profileDetailsFromObjects([JSON.parse(raw)], missingVideoIds) : {};
    const detailsByVideoId = { ...universalDetailsByVideoId, ...reactDetailsByVideoId };
    const videosWithInternalStats = videos.map((video) => {
      const detail = detailsByVideoId[video.videoId];
      return detail ? {
        ...video,
        createTime: detail.createTime ?? video.createTime,
        stats: detail.stats,
        playCount: Number(detail.stats.playCount),
        playCountSource: reactDetailsByVideoId[video.videoId] ? 'profile-react-json' : 'profile-json',
      } : video;
    });
    const avatarClip = avatar ? (() => {
      const padding = 8;
      const x = Math.max(0, Math.floor(avatar.rect.x - padding));
      const y = Math.max(0, Math.floor(avatar.rect.y - padding));
      const right = Math.min(window.innerWidth, Math.ceil(avatar.rect.right + padding));
      const bottom = Math.min(window.innerHeight, Math.ceil(avatar.rect.bottom + padding));
      return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y), scale: 1 };
    })() : null;
    return {
      accountId, profileUrl: 'https://www.tiktok.com/@' + accountId, pageTitle: document.title,
      displayName: clean(document.querySelector('[data-e2e="user-subtitle"]')?.innerText),
      usernameText: clean(document.querySelector('[data-e2e="user-title"]')?.innerText),
      bio: clean(document.querySelector('[data-e2e="user-bio"]')?.innerText),
      followerCount: stat('followers-count') || fallback('Followers|\\u7c89\\u4e1d'),
      likeCount: stat('likes-count') || fallback('Likes|\\u8d5e'),
      followingCount: stat('following-count') || fallback('Following|\\u5df2\\u5173\\u6ce8'),
      avatarUrl: avatar?.src || '', avatarAlt: avatar?.alt || '', avatarClip,
      bodyText: bodyText.slice(0, 2600), videos: videosWithInternalStats.slice(0, 96),
    };
  })()`;
}

async function refreshAndScroll(cdp, attempt) {
  await evaluate(cdp, `(() => {
    const text = (element) => (element.innerText || element.textContent || '').trim();
    const refresh = [...document.querySelectorAll('button,div[role=button]')].find((element) => /Refresh|\\u5237\\u65b0/.test(text(element)));
    if (refresh) refresh.click();
    const latest = [...document.querySelectorAll('button,div[role=button],span')].find((element) => /^(Latest|\\u6700\\u65b0)$/.test(text(element)));
    if (latest) (latest.closest('button,[role=button]') || latest).click();
    return true;
  })()`);
  try {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 700 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 700, deltaX: 0, deltaY: 800 + attempt * 350 });
  } catch (error) {
    if (!/Input\.dispatchMouseEvent timed out/.test(error.message)) throw error;
    await evaluate(cdp, `(() => { window.scrollBy(0, ${900 + attempt * 450}); return true; })()`);
  }
  await wait(2500 + attempt * 800);
}

async function readVideoDetail(cdp, video) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await cdp.send('Page.navigate', { url: `${video.href}?lang=en` });
    await wait(3500 + attempt * 1500);
    const detail = await evaluate(cdp, detailExpression(video.videoId));
    const playCount = Number(detail?.stats?.playCount);
    if (Number.isFinite(playCount) && playCount >= 0) return detail;
  }
  return null;
}

export function videoIdsMissingInternalPlayCount(videos) {
  return videos.filter((video) => {
    const playCount = Number(video.playCount ?? video.stats?.playCount);
    return !Number.isFinite(playCount) || playCount < 0;
  }).map((video) => video.videoId);
}

export function missingStatsBeyondDetailCheckLimit(videos, maxChecks) {
  return videoIdsMissingInternalPlayCount(videos.slice(maxChecks)).length;
}

async function addRecentVideoStats(cdp, profile, config) {
  const nowMs = Date.now();
  const maxChecks = config.maxRecentVideoDetailChecks || 24;
  const detailGraceHours = config.recentVideoDetailGraceHours ?? 2;
  const videos = [...profile.videos];
  const allRecentIndexes = videos.map((video, index) => ({ video, index, createdAt: videoCreatedAt(video) }))
    .filter(({ video, createdAt }) => {
      const ageHours = createdAt ? (nowMs - createdAt.getTime()) / 3600000 : Number.POSITIVE_INFINITY;
      return !video.pinned && ageHours >= 0 && ageHours <= 24 + detailGraceHours;
    });
  const recentIndexes = allRecentIndexes.slice(0, maxChecks);
  let missingStatsCount = missingStatsBeyondDetailCheckLimit(allRecentIndexes.map(({ video }) => video), maxChecks);
  const missingVideoIds = new Set(videoIdsMissingInternalPlayCount(recentIndexes.map(({ video }) => video)));
  for (const { video, index } of recentIndexes) {
    if (!missingVideoIds.has(video.videoId)) continue;
    const detail = await readVideoDetail(cdp, video);
    if (detail) videos[index] = {
      ...video, createTime: detail.createTime ?? video.createTime, stats: detail.stats,
      playCount: Number(detail.stats.playCount), playCountSource: 'detail-json',
    };
    else missingStatsCount += 1;
    await wait(config.delayBetweenVideoDetailsMs || 900);
  }
  return { ...profile, videos, videoStatsIncomplete: missingStatsCount > 0 };
}

function mergeProfile(previousProfile, nextProfile) {
  return { ...nextProfile, avatarUrl: previousProfile.avatarUrl || nextProfile.avatarUrl,
    avatarAlt: previousProfile.avatarAlt || nextProfile.avatarAlt,
    avatarClip: previousProfile.avatarClip || nextProfile.avatarClip };
}

function loadedPastRecentWindow(videos) {
  return videos.some((video) => {
    const createdAt = videoCreatedAt(video);
    return createdAt && (Date.now() - createdAt.getTime()) / 3600000 > 24;
  });
}

export async function readTikTokProfile(accountId, config, runDirectory) {
  const outputDirectory = path.join(runDirectory, accountId);
  await mkdir(outputDirectory, { recursive: true });
  const cdp = await connectCdpPage(config);
  try {
    await cdp.send('Page.bringToFront');
    await cdp.send('Page.navigate', { url: profilePageUrl(accountId) });
    await wait(9000);
    let profile = await evaluate(cdp, profileExpression(accountId));
    const avatarPath = path.join(outputDirectory, 'avatar.png');
    let avatarScreenshotPath = '';
    if (!config.skipAvatarScreenshot && profile.avatarClip) {
      await saveScreenshot(cdp, avatarPath, profile.avatarClip);
      avatarScreenshotPath = avatarPath;
    }
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await refreshAndScroll(cdp, attempt);
      const nextProfile = await evaluate(cdp, profileExpression(accountId));
      profile = mergeProfile(profile, nextProfile);
      if (profile.videos.some((video) => video.videoId) && (loadedPastRecentWindow(profile.videos) || profile.videos.length >= 48)) break;
    }
    const bodyBeforeRetry = profile.bodyText || '';
    if (profile.videos.length === 0 && !/Couldn't find this account|Account not found|private account|This account is private/i.test(bodyBeforeRetry)) {
      await cdp.send('Page.navigate', { url: profilePageUrl(accountId) });
      await wait(9000);
      profile = mergeProfile(profile, await evaluate(cdp, profileExpression(accountId)));
      for (let attempt = 0; attempt < 4 && profile.videos.length === 0; attempt += 1) {
        await refreshAndScroll(cdp, attempt);
        profile = mergeProfile(profile, await evaluate(cdp, profileExpression(accountId)));
      }
    }
    if (!avatarScreenshotPath && !config.skipAvatarScreenshot && profile.avatarClip) {
      await saveScreenshot(cdp, avatarPath, profile.avatarClip);
      avatarScreenshotPath = avatarPath;
    }
    profile = await addRecentVideoStats(cdp, profile, config);
    const body = profile.bodyText || '';
    const accountMissing = /Couldn't find this account|Account not found/i.test(body);
    const privateAccount = /private account|This account is private/i.test(body);
    const videoLoadFailed = profile.videos.length === 0 && !accountMissing && !privateAccount;
    return { ...profile, avatarScreenshotPath, accountMissing, privateAccount, videoLoadFailed };
  } finally {
    cdp.close();
  }
}
