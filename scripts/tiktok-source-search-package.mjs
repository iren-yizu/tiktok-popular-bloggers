import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const remoteDebuggingPort = 9223;
const sourceAccountId = process.argv[2];
const shouldRunNoTagSearch = process.env.RUN_NO_TAGS === '1';

if (!sourceAccountId) {
  throw new Error('usage: node scripts/tiktok-source-search-package.mjs <source-account-id>');
}

const outputDirectory = path.join(process.cwd(), 'tmp', 'runs', sourceAccountId);
const sourceProfileUrl = `https://www.tiktok.com/@${sourceAccountId}`;

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`GET ${url} returned HTTP ${response.status}`);
  }
  return response.json();
}

class PageCdpClient {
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
      this.webSocket.addEventListener('error', (error) => {
        clearTimeout(timer);
        reject(error);
      }, { once: true });
    });
  }

  receiveMessage(rawMessage) {
    const message = JSON.parse(rawMessage);
    if (!message.id) return;
    const pending = this.pendingById.get(message.id);
    if (!pending) return;
    this.pendingById.delete(message.id);
    if (message.error) {
      pending.reject(new Error(`${pending.method} failed: ${message.error.message}`));
      return;
    }
    pending.resolve(message.result ?? {});
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    const promise = new Promise((resolve, reject) => {
      this.pendingById.set(id, { method, resolve, reject });
    });
    this.webSocket.send(JSON.stringify({ id, method, params }));
    return promise;
  }
}

async function connectToFirstTikTokPage() {
  const pages = await fetchJson(`http://127.0.0.1:${remoteDebuggingPort}/json`);
  const page = pages.find((target) => target.type === 'page' && target.url.includes('tiktok.com'))
    || pages.find((target) => target.type === 'page');
  if (!page) {
    throw new Error('no Chrome page target found');
  }
  const cdp = new PageCdpClient(page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return cdp;
}

async function navigate(cdp, url, milliseconds = 7000) {
  await cdp.send('Page.navigate', { url });
  await wait(milliseconds);
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  }
  return result.result.value;
}

async function screenshot(cdp, filePath) {
  const result = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
  });
  await writeFile(filePath, Buffer.from(result.data, 'base64'));
}

function profileVideosExpression(accountId) {
  return `(() => {
    const accountId = ${JSON.stringify(accountId)};
    const clickByText = (textValues) => {
      const lowerValues = textValues.map((text) => text.toLowerCase());
      const item = [...document.querySelectorAll('button, div, span')]
        .find((el) => lowerValues.includes((el.innerText || '').trim().toLowerCase()));
      if (item) item.click();
      return Boolean(item);
    };
    clickByText(['latest', '最新']);
    const links = [...document.querySelectorAll('a[href*="/@' + accountId + '/video/"]')];
    const seen = new Set();
    const videos = [];
    for (const link of links) {
      const href = link.href.split('?')[0];
      if (seen.has(href)) continue;
      seen.add(href);
      const card = link.closest('div') || link;
      const text = (card.innerText || link.innerText || '').replace(/\\s+/g, ' ').trim();
      videos.push({ href, text });
    }
    return {
      url: location.href,
      title: document.title,
      bodyText: document.body.innerText.slice(0, 1600),
      videos: videos.slice(0, 6),
    };
  })()`;
}

function videoTitleExpression() {
  return `(() => {
    const metaDescription = document.querySelector('meta[name="description"]')?.content || '';
    const ogDescription = document.querySelector('meta[property="og:description"]')?.content || '';
    const caption = [metaDescription, ogDescription]
      .map((text) => text.match(/视频：“(.+?)”/)?.[1] || text.match(/video: “(.+?)”/)?.[1])
      .find(Boolean) || ogDescription || metaDescription;
    const cleanedTitle = caption
      .replace(/^\\s*part\\s*\\d+\\s*[:：.,，\\-–—]*\\s*/i, '')
      .replace(/\\s*part\\s*\\d+\\s*$/i, '')
      .trim();
    const noTagTitle = cleanedTitle.replace(/\\s*#+[^\\s#]+/g, '').replace(/\\s*#+\\s*/g, ' ').replace(/\\s+/g, ' ').trim();
    return { url: location.href, documentTitle: document.title, caption, cleanedTitle, noTagTitle };
  })()`;
}

function searchResultsExpression(sourceAccountId) {
  return `(() => {
    const sourceAccountId = ${JSON.stringify(sourceAccountId)};
    const links = [...document.querySelectorAll('a[href*="/@"]')];
    const seen = new Set();
    const videos = [];
    for (const link of links) {
      const match = link.href.match(/\\/(@[^/]+)\\/video\\/([^?]+)/);
      if (!match) continue;
      const accountId = match[1].slice(1);
      if (/^\\d{10,}$/.test(accountId)) continue;
      const videoUrl = link.href.split('?')[0];
      if (seen.has(videoUrl)) continue;
      seen.add(videoUrl);
      const card = link.closest('[data-e2e*="search"]') || link.closest('[class*="DivItemContainer"]') || link.closest('[class*="DivVideoCard"]') || link.closest('div') || link;
      const text = (card.innerText || link.innerText || '').replace(/\\s+/g, ' ').trim();
      if (/commented:|liked your video|following accounts|activity|messages|\\u53d1\\u8868\\u4e86\\u8bc4\\u8bba|\\u70b9\\u8d5e\\u4e86\\u4f60\\u7684\\u89c6\\u9891|\\u5173\\u6ce8\\u8d26\\u53f7/i.test(text)) continue;
      videos.push({
        accountId,
        profileUrl: 'https://www.tiktok.com/@' + accountId,
        videoUrl,
        text,
        isSourceAccount: accountId.toLowerCase() === sourceAccountId.toLowerCase(),
      });
    }
    return {
      url: location.href,
      title: document.title,
      bodyText: document.body.innerText.slice(0, 2800),
      videos: videos.slice(0, 20),
    };
  })()`;
}

function playCountToNumber(text) {
  const match = String(text || '').toUpperCase().match(/([\d.]+)\s*([KM]?)/);
  if (!match) return 0;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) return 0;
  if (match[2] === 'M') return value * 1000000;
  if (match[2] === 'K') return value * 1000;
  return value;
}

function isPinnedVideo(video) {
  return /已置顶|pinned/i.test(String(video.text || ''));
}

async function readProfileVideosWithRetries(cdp) {
  let profileData = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (attempt > 1) {
      await navigate(cdp, sourceProfileUrl, 7000);
    }
    await evaluate(cdp, `(() => {
      const item = [...document.querySelectorAll('button, div, span')]
        .find((el) => ['latest', '最新'].includes((el.innerText || '').trim().toLowerCase()));
      if (item) item.click();
      window.scrollTo(0, 900);
      return Boolean(item);
    })()`);
    await wait(3500);
    profileData = await evaluate(cdp, profileVideosExpression(sourceAccountId));
    if (profileData.videos.some((video) => !isPinnedVideo(video))) {
      return profileData;
    }
  }
  return profileData;
}

async function main() {
  await mkdir(outputDirectory, { recursive: true });
  const cdp = await connectToFirstTikTokPage();

  await navigate(cdp, sourceProfileUrl, 6000);
  await evaluate(cdp, `(() => {
    const item = [...document.querySelectorAll('button, div, span')]
      .find((el) => ['latest', '最新'].includes((el.innerText || '').trim().toLowerCase()));
    if (item) item.click();
    return Boolean(item);
  })()`);
  await wait(2500);
  const profileData = await readProfileVideosWithRetries(cdp);
  const latestThree = profileData.videos.filter((video) => !isPinnedVideo(video)).slice(0, 3).map((video) => ({
    ...video,
    playCount: playCountToNumber(video.text),
  }));
  const selectedVideo = [...latestThree].sort((a, b) => b.playCount - a.playCount)[0] || null;
  if (!selectedVideo) {
    throw new Error(`no latest videos found for @${sourceAccountId}`);
  }

  await navigate(cdp, selectedVideo.href, 5000);
  await screenshot(cdp, path.join(outputDirectory, 'source-video.png'));
  const titleData = await evaluate(cdp, videoTitleExpression());

  const taggedSearchUrl = `https://www.tiktok.com/search?q=${encodeURIComponent(titleData.cleanedTitle)}`;
  await navigate(cdp, taggedSearchUrl, 6000);
  await screenshot(cdp, path.join(outputDirectory, 'search-tagged.png'));
  const taggedSearch = await evaluate(cdp, searchResultsExpression(sourceAccountId));

  let noTagSearch = null;
  const taggedSearchHasCandidate = taggedSearch.videos.some((video) => !video.isSourceAccount);
  if (shouldRunNoTagSearch || (!taggedSearchHasCandidate && titleData.noTagTitle)) {
    const noTagSearchUrl = `https://www.tiktok.com/search?q=${encodeURIComponent(titleData.noTagTitle)}`;
    await navigate(cdp, noTagSearchUrl, 6000);
    await screenshot(cdp, path.join(outputDirectory, 'search-no-tags.png'));
    noTagSearch = await evaluate(cdp, searchResultsExpression(sourceAccountId));
  }

  cdp.webSocket.close();
  const output = {
    sourceAccountId,
    sourceProfileUrl,
    profileData,
    latestThree,
    selectedVideo,
    titleData,
    taggedSearch,
    noTagSearch,
    files: {
      sourceVideoScreenshot: path.join(outputDirectory, 'source-video.png'),
      taggedSearchScreenshot: path.join(outputDirectory, 'search-tagged.png'),
      noTagSearchScreenshot: shouldRunNoTagSearch ? path.join(outputDirectory, 'search-no-tags.png') : '',
    },
  };
  console.log(JSON.stringify(output, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
