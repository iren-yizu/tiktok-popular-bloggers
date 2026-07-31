import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const remoteDebuggingPort = 9223;
const accountId = process.argv[2];

if (!accountId) throw new Error('usage: node scripts/tiktok-direct-profile-package.mjs <account-id>');

const outputDirectory = path.join(process.cwd(), 'tmp', 'direct-profiles', accountId);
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
      this.webSocket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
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
    const promise = new Promise((resolve, reject) => this.pendingById.set(id, { resolve, reject }));
    this.webSocket.send(JSON.stringify({ id, method, params }));
    return promise;
  }
}
async function connectToPage() {
  const targets = await fetchJson(`http://127.0.0.1:${remoteDebuggingPort}/json`);
  const page = targets.find((target) => target.type === 'page' && target.url.includes('tiktok.com')) || targets.find((target) => target.type === 'page');
  if (!page) throw new Error('no Chrome page target found');
  const cdp = new CdpClient(page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return cdp;
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}

async function screenshot(cdp, filePath, clip) {
  const image = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
  await writeFile(filePath, Buffer.from(image.data, 'base64'));
}

function profileExpression(accountIdValue) {
  return `(() => {
    const accountId = ${JSON.stringify(accountIdValue)};
    const visibleText = (element) => (element?.innerText || element?.textContent || '').replace(/\\s+/g, ' ').trim();
    const statText = (name) => document.querySelector('[data-e2e="' + name + '"]')?.innerText?.trim() || '';
    const bodyText = document.body.innerText || '';
    const fallbackStat = (labelPattern) => {
      const match = bodyText.match(new RegExp('([\\\\d.]+\\\\s*[KMB]?)\\\\s*' + labelPattern, 'i'));
      return match ? match[1].replace(/\\s+/g, '') : '';
    };
    const images = [...document.querySelectorAll('img')]
      .map((img) => {
        const rect = img.getBoundingClientRect();
        return {
          src: img.src,
          alt: img.alt || '',
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom },
        };
      })
      .filter((img) => img.src && img.naturalWidth >= 80 && img.naturalHeight >= 80 && img.rect.width >= 70 && img.rect.height >= 70);
    const avatar = (images.filter((img) => img.rect.y < 420).sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height))[0])
      || images.sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height))[0]
      || null;
    const links = [...document.querySelectorAll('a[href*="/@' + accountId + '/video/"]')];
    const seen = new Set();
    const videos = [];
    for (const link of links) {
      const href = link.href.split('?')[0];
      if (seen.has(href)) continue;
      seen.add(href);
      const text = visibleText(link.closest('div') || link);
      const id = href.match(/video\\/(\\d+)/)?.[1] || '';
      const createdAt = id ? new Date(Number(BigInt(id) >> 32n) * 1000).toISOString() : '';
      videos.push({ href, text, createdAt });
    }
    const avatarClip = avatar ? (() => {
      const padding = 6;
      const x = Math.max(0, Math.floor(avatar.rect.x - padding));
      const y = Math.max(0, Math.floor(avatar.rect.y - padding));
      const right = Math.min(window.innerWidth, Math.ceil(avatar.rect.right + padding));
      const bottom = Math.min(window.innerHeight, Math.ceil(avatar.rect.bottom + padding));
      return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y), scale: 1 };
    })() : null;
    return {
      accountId,
      profileUrl: 'https://www.tiktok.com/@' + accountId,
      pageTitle: document.title,
      bodyText: bodyText.slice(0, 2400),
      followerCount: statText('followers-count') || fallbackStat('Followers|\\\\u7c89\\\\u4e1d'),
      likeCount: statText('likes-count') || fallbackStat('Likes|\\\\u8d5e'),
      followingCount: statText('following-count') || fallbackStat('Following|\\\\u5df2\\\\u5173\\\\u6ce8'),
      avatarUrl: avatar?.src || '',
      avatarAlt: avatar?.alt || '',
      avatarClip,
      videos: videos.slice(0, 12),
    };
  })()`;
}

function playCountToNumber(text) {
  const match = String(text || '').toUpperCase().match(/([\d.]+)\s*([KMB]?)/);
  if (!match) return 0;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) return 0;
  return value * ({ B: 1000000000, M: 1000000, K: 1000 }[match[2]] || 1);
}
function viralCountsFromVideos(videos) {
  const nowMs = Date.now();
  const recentVideos = videos.filter((video) => !/Pinned|已置顶/i.test(video.text)).map((video) => ({
    ageHours: video.createdAt ? (nowMs - Date.parse(video.createdAt)) / 3600000 : Number.POSITIVE_INFINITY,
    playCount: playCountToNumber(video.text),
  })).filter((video) => video.ageHours >= 0 && video.ageHours <= 24);
  return {
    todayViralCount: recentVideos.filter((video) => video.playCount >= 10000).length,
    viral100kCount: recentVideos.filter((video) => video.playCount > 100000).length,
  };
}

function updateFrequencyFromVideos(videos) {
  const dates = videos
    .filter((video) => !/Pinned|已置顶/i.test(video.text))
    .map((video) => video.createdAt?.slice(0, 10) || '')
    .filter(Boolean);
  const countsByDate = dates.reduce((counts, date) => ({ ...counts, [date]: (counts[date] || 0) + 1 }), {});
  if (Object.values(countsByDate).some((count) => count >= 3)) return '\u6bcf\u65e5\u591a\u66f4';
  if (new Set(dates.slice(0, 5)).size >= 4) return '\u6bcf\u65e5\u4e00\u66f4';
  return '\u591a\u65e5\u4e00\u66f4';
}

function contentTypeFromText(text) {
  const compactText = String(text || '').toLowerCase();
  if (/cold case|histor|history|archive/.test(compactText)) return '\u5386\u53f2\u6848\u4ef6';
  if (/crime|murder|court|trial|missing|police|case|killer|truecrime|nurse/.test(compactText)) return '\u70ed\u70b9\u6848\u4ef6';
  if (/politic|trump|biden|election|econom|stock|market/.test(compactText)) return '\u653f\u6cbb\u7ecf\u6d4e';
  if (/celebrity|drama|tea|influencer|tiktok|relationship/.test(compactText)) return '\u7f51\u7ea2\u8bdd\u9898';
  if (/weird|mystery|scary|creepy|paranormal|horror/.test(compactText)) return '\u730e\u5947\u6545\u4e8b';
  if (/life|family|mom|health|food|travel|daily|nurse/.test(compactText)) return '\u751f\u6d3b\u7c7b';
  if (/story|journey|personal|interview/.test(compactText)) return '\u4eba\u7269\u6545\u4e8b';
  return '\u70ed\u70b9\u4e8b\u4ef6';
}

async function main() {
  await mkdir(outputDirectory, { recursive: true });
  const cdp = await connectToPage();
  await cdp.send('Page.navigate', { url: `https://www.tiktok.com/@${accountId}?lang=en` });
  await wait(6500);
  let profile = await evaluate(cdp, profileExpression(accountId));
  const avatarScreenshotPath = path.join(outputDirectory, 'avatar.png');
  if (profile.avatarClip) await screenshot(cdp, avatarScreenshotPath, profile.avatarClip);
  for (let attempt = 0; attempt < 3 && profile.videos.length === 0; attempt += 1) {
    await evaluate(cdp, `(() => {
      const refresh = [...document.querySelectorAll('button,div[role=button]')]
        .find((element) => /Refresh|刷新/.test((element.innerText || element.textContent || '').trim()));
      if (refresh) refresh.click();
      window.scrollTo(0, 900);
      return true;
    })()`);
    await wait(4500 + attempt * 2500);
    const nextProfile = await evaluate(cdp, profileExpression(accountId));
    profile = { ...nextProfile, avatarUrl: profile.avatarUrl || nextProfile.avatarUrl,
      avatarAlt: profile.avatarAlt || nextProfile.avatarAlt, avatarClip: profile.avatarClip || nextProfile.avatarClip };
  }
  cdp.webSocket.close();

  const packageData = { ...profile, updateFrequency: updateFrequencyFromVideos(profile.videos),
    contentType: contentTypeFromText(`${profile.bodyText} ${profile.videos.map((video) => video.text).join(' ')}`),
    videoLoadFailed: profile.videos.length === 0 && /Something went wrong|Sorry about that|Refresh/.test(profile.bodyText),
    ...viralCountsFromVideos(profile.videos), avatarScreenshotPath: profile.avatarClip ? avatarScreenshotPath : '' };
  await writeFile(path.join(outputDirectory, 'profile.json'), JSON.stringify(packageData, null, 2));
  console.log(JSON.stringify(packageData, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
