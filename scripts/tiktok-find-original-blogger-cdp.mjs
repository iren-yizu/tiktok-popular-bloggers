const remoteDebuggingPort = 9223;
const sourceAccountId = process.argv[2];

if (!sourceAccountId) {
  throw new Error('usage: node scripts/tiktok-find-original-blogger-cdp.mjs <source-account-id>');
}

const profileUrl = `https://www.tiktok.com/@${sourceAccountId}?lang=en`;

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
      this.webSocket.addEventListener('error', (error) => {
        clearTimeout(timer);
        reject(error);
      }, { once: true });
    });
  }

  receiveMessage(rawMessage) {
    const message = JSON.parse(rawMessage);
    if (!message.id) {
      return;
    }
    const pending = this.pendingById.get(message.id);
    if (!pending) {
      return;
    }
    this.pendingById.delete(message.id);
    if (message.error) {
      pending.reject(new Error(`${pending.method} failed: ${message.error.message}`));
      return;
    }
    pending.resolve(message.result ?? {});
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId;
    this.nextId += 1;
    const payload = { id, method, params };
    if (sessionId) {
      payload.sessionId = sessionId;
    }
    const promise = new Promise((resolve, reject) => {
      this.pendingById.set(id, { method, resolve, reject });
    });
    this.webSocket.send(JSON.stringify(payload));
    return promise;
  }
}

async function attachToFirstPage(cdp) {
  const targets = await fetchJson(`http://127.0.0.1:${remoteDebuggingPort}/json`);
  const page = targets.find((target) => target.type === 'page');
  if (!page) {
    throw new Error('no Chrome page target found on CDP port');
  }
  const { sessionId } = await cdp.send('Target.attachToTarget', {
    targetId: page.id,
    flatten: true,
  });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  return sessionId;
}

async function navigate(cdp, sessionId, url, milliseconds = 7000) {
  await cdp.send('Page.navigate', { url }, sessionId);
  await wait(milliseconds);
}

async function evaluate(cdp, sessionId, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
  }, sessionId);
  if (result.exceptionDetails) {
    throw new Error(`browser evaluation failed: ${result.exceptionDetails.text}`);
  }
  return result.result.value;
}

async function clickLatestSort(cdp, sessionId) {
  await evaluate(cdp, sessionId, `(() => {
    const elements = [...document.querySelectorAll('button, div, span')];
    const latest = elements.find((element) => ['latest', '最新'].includes((element.innerText || '').trim().toLowerCase()));
    if (latest) {
      latest.click();
      return true;
    }
    return false;
  })()`);
  await wait(4000);
}

function profileVideoExtractionExpression(accountId) {
  return `(() => {
    const accountId = ${JSON.stringify(accountId)};
    const links = [...document.querySelectorAll('a[href*="/@' + accountId + '/video/"]')];
    const seen = new Set();
    const videos = [];
    for (const link of links) {
      const href = link.href.split('?')[0];
      if (seen.has(href)) continue;
      seen.add(href);
      const card = link.closest('div') || link;
      const text = (card.innerText || link.innerText || '').replace(/\\s+/g, ' ').trim();
      const img = link.querySelector('img');
      videos.push({
        href,
        text,
        poster: img ? img.src : '',
      });
    }
    return {
      url: location.href,
      title: document.title,
      bodyText: document.body.innerText.slice(0, 1600),
      videos,
    };
  })()`;
}

function visiblePlayCountToNumber(text) {
  const trimmedText = String(text || '').trim().toUpperCase();
  const match = trimmedText.match(/([\d.]+)\s*([KM]?)/);
  if (!match) {
    return 0;
  }
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (match[2] === 'M') {
    return value * 1000000;
  }
  if (match[2] === 'K') {
    return value * 1000;
  }
  return value;
}

function videoTitleExtractionExpression() {
  return `(() => {
    const metaDescription = document.querySelector('meta[name="description"]')?.content || '';
    const ogDescription = document.querySelector('meta[property="og:description"]')?.content || '';
    const h1Text = [...document.querySelectorAll('h1')].map((node) => node.innerText.trim()).filter(Boolean)[0] || '';
    const bodyText = document.body.innerText;
    return {
      url: location.href,
      documentTitle: document.title,
      metaDescription,
      ogDescription,
      h1Text,
      bodyText: bodyText.slice(0, 2200),
    };
  })()`;
}

function searchExtractionExpression(sourceId) {
  return `(() => {
    const sourceId = ${JSON.stringify(sourceId)};
    const ignoredTextPattern = /commented:|liked your video|following accounts|activity|messages/i;
    const resultLinks = [...document.querySelectorAll('a[href*="/@"]')];
    const seenVideos = new Set();
    const results = [];
    for (const link of resultLinks) {
      const videoMatch = link.href.match(/\\/(@[^/]+)\\/video\\/([^?]+)/);
      if (!videoMatch) continue;
      const accountId = videoMatch[1].slice(1);
      const videoUrl = link.href.split('?')[0];
      if (seenVideos.has(videoUrl)) continue;
      seenVideos.add(videoUrl);
      const cardCandidates = [
        link.closest('[data-e2e*="search"]'),
        link.closest('[class*="DivItemContainer"]'),
        link.closest('[class*="DivVideoCard"]'),
        link.closest('div'),
      ].filter(Boolean);
      const cardText = (cardCandidates.map((card) => card.innerText || '').find((text) => text.length > 10) || link.innerText || '')
        .replace(/\\s+/g, ' ')
        .trim();
      if (ignoredTextPattern.test(cardText)) continue;
      results.push({
        accountId,
        profileUrl: 'https://www.tiktok.com/@' + accountId,
        videoUrl,
        text: cardText,
        isSourceAccount: accountId.toLowerCase() === sourceId.toLowerCase(),
      });
    }
    const profileLinks = [...document.querySelectorAll('a[href^="https://www.tiktok.com/@"], a[href^="/@"]')]
      .map((link) => ({
        text: (link.innerText || link.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim(),
        href: link.href.split('?')[0],
      }))
      .filter((link) => link.href.includes('/@') && !link.href.includes('/video/'));
    return {
      url: location.href,
      title: document.title,
      bodyText: document.body.innerText.slice(0, 2200),
      results,
      profileLinks,
    };
  })()`;
}

function profileInfoExtractionExpression() {
  return `(() => {
    const avatar = [...document.querySelectorAll('img')]
      .map((img) => ({ src: img.src, alt: img.alt || '', width: img.naturalWidth, height: img.naturalHeight, box: img.getBoundingClientRect() }))
      .filter((img) => img.src && img.width >= 80 && img.height >= 80)
      .sort((a, b) => (b.box.width * b.box.height) - (a.box.width * a.box.height))[0] || null;
    const pathParts = location.pathname.split('/').filter(Boolean);
    const accountId = pathParts[0]?.startsWith('@') ? pathParts[0].slice(1) : '';
    return {
      accountId,
      profileUrl: 'https://www.tiktok.com/@' + accountId,
      pageTitle: document.title,
      bodyText: document.body.innerText.slice(0, 1400),
      avatarUrl: avatar ? avatar.src : '',
      avatarAlt: avatar ? avatar.alt : '',
    };
  })()`;
}

function normalizeTitle(videoPageData) {
  const quotedCaption = [
    videoPageData.metaDescription,
    videoPageData.ogDescription,
  ]
    .filter(Boolean)
    .map((candidate) => candidate.match(/视频：“(.+?)”/)?.[1] || candidate.match(/video: “(.+?)”/)?.[1])
    .find(Boolean);

  if (quotedCaption) {
    return removeCreatorPartPrefix(quotedCaption.trim());
  }

  const candidates = [
    videoPageData.h1Text,
    videoPageData.metaDescription,
    videoPageData.ogDescription,
  ].filter(Boolean);

  const title = candidates
    .map((candidate) => candidate.replace(/\s+\| TikTok$/, '').trim())
    .find((candidate) => candidate.includes('#') || candidate.length > 25);

  if (!title) {
    throw new Error('could not extract video title from TikTok video page');
  }
  return removeCreatorPartPrefix(title);
}

function removeCreatorPartPrefix(title) {
  return title
    .replace(/^\s*part\s*\d+\s*[:：.,，\-–—]*\s*/i, '')
    .trim();
}

async function main() {
  const version = await fetchJson(`http://127.0.0.1:${remoteDebuggingPort}/json/version`);
  const cdp = new CdpClient(version.webSocketDebuggerUrl);
  await cdp.open();
  const sessionId = await attachToFirstPage(cdp);

  console.log(`opening source profile: ${profileUrl}`);
  await navigate(cdp, sessionId, profileUrl);
  await clickLatestSort(cdp, sessionId);

  const profileData = await evaluate(cdp, sessionId, profileVideoExtractionExpression(sourceAccountId));
  if (!profileData.videos.length) {
    throw new Error(`no videos found on @${sourceAccountId}`);
  }
  const latestThreeVideos = profileData.videos.slice(0, 3);
  const topVideo = latestThreeVideos
    .map((video) => ({ ...video, playCount: visiblePlayCountToNumber(video.text) }))
    .sort((left, right) => right.playCount - left.playCount)[0];
  console.log(`top video among latest 3: ${topVideo.href}`);

  await navigate(cdp, sessionId, topVideo.href, 8000);
  const videoData = await evaluate(cdp, sessionId, videoTitleExtractionExpression());
  const exactTitle = normalizeTitle(videoData);
  console.log(`exact title: ${exactTitle}`);

  const searchUrl = `https://www.tiktok.com/search?q=${encodeURIComponent(exactTitle)}&lang=en`;
  await navigate(cdp, sessionId, searchUrl, 9000);
  const searchData = await evaluate(cdp, sessionId, searchExtractionExpression(sourceAccountId));
  const originalCandidate = searchData.results.find((result) => !result.isSourceAccount);
  if (!originalCandidate) {
    throw new Error(`no non-source candidate found for title search of @${sourceAccountId}`);
  }

  await navigate(cdp, sessionId, originalCandidate.profileUrl + '?lang=en', 7000);
  const originalProfile = await evaluate(cdp, sessionId, profileInfoExtractionExpression());
  cdp.webSocket.close();

  console.log(JSON.stringify({
    sourceAccountId,
    sourceProfileUrl: profileUrl,
    latestThreeVideos,
    topVideoUrl: topVideo.href,
    exactTitle,
    searchUrl,
    searchResults: searchData.results.slice(0, 8),
    originalCandidate,
    originalProfile,
  }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
