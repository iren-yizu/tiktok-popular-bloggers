import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const remoteDebuggingPort = 9223;
const accountId = process.argv[2];
const forceRefresh = process.argv.includes('--refresh');
const videoUrlIndex = process.argv.indexOf('--video-url');
const preferredVideoUrl = videoUrlIndex >= 0 ? process.argv[videoUrlIndex + 1] : '';

if (!accountId) {
  throw new Error('usage: node scripts/tiktok-blogger-profile-package.mjs <account-id> [--refresh] [--video-url <url>]');
}

const cachePath = path.join(process.cwd(), 'tmp', 'blogger-cache.json');
const avatarDirectory = path.join(process.cwd(), 'tmp', 'avatars', accountId);

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} returned HTTP ${response.status}`);
  return response.json();
}

class CdpClient {
  constructor(webSocketUrl) {
    this.nextId = 1;
    this.pendingById = new Map();
    this.webSocket = new WebSocket(webSocketUrl);
    this.webSocket.addEventListener('message', (event) => this.receiveMessage(event.data));
  }

  async open() {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP websocket open timed out')), 5000);
      this.webSocket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      this.webSocket.addEventListener('error', reject, { once: true });
    });
  }

  receiveMessage(rawMessage) {
    const message = JSON.parse(rawMessage);
    const pending = this.pendingById.get(message.id);
    if (!pending) return;
    this.pendingById.delete(message.id);
    message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result ?? {});
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    const promise = new Promise((resolve, reject) => {
      this.pendingById.set(id, { resolve, reject });
    });
    this.webSocket.send(JSON.stringify({ id, method, params }));
    return promise;
  }
}

async function connectToTikTokPage() {
  const targets = await fetchJson(`http://127.0.0.1:${remoteDebuggingPort}/json`);
  const page = targets.find((target) => target.type === 'page' && target.url.includes('tiktok.com'))
    || targets.find((target) => target.type === 'page');
  if (!page) throw new Error('no Chrome page target found');
  const cdp = new CdpClient(page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return cdp;
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
}

async function screenshot(cdp, filePath, clip = null) {
  const params = { format: 'png', captureBeyondViewport: true };
  if (clip) params.clip = clip;
  const image = await cdp.send('Page.captureScreenshot', params);
  await writeFile(filePath, Buffer.from(image.data, 'base64'));
}

function profileExpression(accountIdValue) {
  return `(() => {
    const accountId = ${JSON.stringify(accountIdValue)};
    const visibleText = (element) => (element?.innerText || element?.textContent || '').replace(/\\s+/g, ' ').trim();
    const links = [...document.querySelectorAll('a[href*="/@' + accountId + '/video/"]')];
    const seen = new Set();
    const videos = [];
    for (const link of links) {
      const href = link.href.split('?')[0];
      if (seen.has(href)) continue;
      seen.add(href);
      videos.push({ href, text: visibleText(link.closest('div') || link) });
    }
    const followerCandidates = [...document.querySelectorAll('[data-e2e*="followers"], [data-e2e*="follower"], strong, span, div')]
      .map((element) => ({ ownText: visibleText(element), parentText: visibleText(element.parentElement) }))
      .filter((candidate) => /followers|粉丝|粉絲/i.test(candidate.parentText) || /followers|粉丝|粉絲/i.test(candidate.ownText))
      .slice(0, 20);
    return {
      accountId,
      profileUrl: 'https://www.tiktok.com/@' + accountId,
      text: document.body.innerText.slice(0, 2600),
      followerCandidates,
      videos: videos.slice(0, 14),
    };
  })()`;
}

function normalizeFollowerCount(text) {
  const compactText = String(text || '').replace(/\s+/g, ' ').trim();
  const beforeLabel = compactText.match(/([\d.]+)\s*([KMB]?)\s*(Followers|粉丝|粉絲)/i);
  if (beforeLabel) return `${beforeLabel[1]}${beforeLabel[2] || ''}`;
  const afterLabel = compactText.match(/(Followers|粉丝|粉絲)\s*([\d.]+)\s*([KMB]?)/i);
  if (afterLabel) return `${afterLabel[2]}${afterLabel[3] || ''}`;
  const bareCount = compactText.match(/^([\d.]+)\s*([KMB]?)$/i);
  return bareCount ? `${bareCount[1]}${bareCount[2] || ''}` : '';
}

function followerCountFromProfile(profile) {
  for (const candidate of profile.followerCandidates || []) {
    const fromOwnText = normalizeFollowerCount(candidate.ownText);
    if (fromOwnText) return fromOwnText;
    const fromParentText = normalizeFollowerCount(candidate.parentText);
    if (fromParentText) return fromParentText;
  }
  return normalizeFollowerCount(profile.text);
}

function videoDateFromId(videoUrl) {
  const id = videoUrl.match(/video\/(\d+)/)?.[1];
  if (!id) return '';
  const seconds = Number(BigInt(id) >> 32n);
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

function updateFrequencyFromVideos(videos) {
  const dates = videos
    .filter((video) => !/Pinned|已置顶/i.test(video.text))
    .map((video) => videoDateFromId(video.href))
    .filter(Boolean);
  const countsByDate = dates.reduce((counts, date) => ({ ...counts, [date]: (counts[date] || 0) + 1 }), {});
  if (Object.values(countsByDate).some((count) => count >= 3)) return 'DAILY_MULTI';
  if (new Set(dates.slice(0, 5)).size >= 4) return 'DAILY_ONCE';
  if (dates.length >= 3) return 'EVERY_FEW_DAYS';
  return 'STOPPED';
}

function videoClipExpression() {
  return `(() => {
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const videoRect = [...document.querySelectorAll('video')]
      .map((video) => video.getBoundingClientRect())
      .filter((rect) => rect.width > 120 && rect.height > 160)
      .sort((left, right) => (right.width * right.height) - (left.width * left.height))[0];
    if (videoRect) {
      const padding = 8;
      const x = Math.max(0, Math.floor(videoRect.x - padding));
      const y = Math.max(0, Math.floor(videoRect.y - padding));
      const right = Math.min(viewportWidth, Math.ceil(videoRect.right + padding));
      const bottom = Math.min(viewportHeight, Math.ceil(videoRect.bottom + padding));
      return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y), scale: 1 };
    }
    const fallbackWidth = Math.min(720, Math.floor(viewportWidth * 0.64));
    return { x: 0, y: 0, width: fallbackWidth, height: viewportHeight, scale: 1 };
  })()`;
}

async function readCache() {
  if (!existsSync(cachePath)) return {};
  return JSON.parse(await readFile(cachePath, 'utf8'));
}

async function main() {
  const cache = await readCache();
  if (cache[accountId] && !forceRefresh) {
    console.log(JSON.stringify({ fromCache: true, ...cache[accountId] }, null, 2));
    return;
  }

  await mkdir(avatarDirectory, { recursive: true });
  const cdp = await connectToTikTokPage();
  await cdp.send('Page.navigate', { url: `https://www.tiktok.com/@${accountId}?lang=en` });
  await wait(5500);
  const profile = await evaluate(cdp, profileExpression(accountId));
  const latestVideo = profile.videos.find((video) => !/Pinned|已置顶/i.test(video.text));
  const screenshotVideoUrl = preferredVideoUrl || latestVideo?.href || '';
  let screenshotPath = '';
  if (screenshotVideoUrl) {
    await cdp.send('Page.navigate', { url: screenshotVideoUrl });
    await wait(5000);
    screenshotPath = path.join(avatarDirectory, 'recent-video.png');
    const videoClip = await evaluate(cdp, videoClipExpression());
    await screenshot(cdp, screenshotPath, videoClip);
  }
  cdp.webSocket.close();

  const packageData = {
    accountId,
    profileUrl: `https://www.tiktok.com/@${accountId}`,
    followerCount: followerCountFromProfile(profile),
    updateFrequency: updateFrequencyFromVideos(profile.videos),
    latestVideoUrl: latestVideo?.href || '',
    screenshotVideoUrl,
    avatarScreenshotPath: screenshotPath,
    videos: profile.videos.slice(0, 8),
  };
  cache[accountId] = packageData;
  await writeFile(cachePath, JSON.stringify(cache, null, 2));
  console.log(JSON.stringify({ fromCache: false, ...packageData }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
