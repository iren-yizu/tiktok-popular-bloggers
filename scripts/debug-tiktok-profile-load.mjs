import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connectCdpPage, evaluate, wait } from './monitor-cdp.mjs';
import { readJsonFile } from './monitor-lark.mjs';

const accountId = process.argv[2];
if (!accountId) throw new Error('Usage: node scripts/debug-tiktok-profile-load.mjs <accountId>');

const configPath = process.argv[3] || 'config/monitor.config.json';
const config = await readJsonFile(path.resolve(configPath));
const cdp = await connectCdpPage(config);
const watchedRequests = new Map();
const watchedResponses = [];
cdp.on('Network.responseReceived', ({ requestId, response }) => {
  if (!/item_list|post|aweme/i.test(response.url)) return;
  watchedRequests.set(requestId, {
    url: response.url,
    status: response.status,
    mimeType: response.mimeType,
  });
});
cdp.on('Network.loadingFinished', async ({ requestId }) => {
  const request = watchedRequests.get(requestId);
  if (!request) return;
  watchedResponses.push({ ...request, finished: true });
});
await cdp.send('Network.enable');
await cdp.send('Page.bringToFront');
await cdp.send('Page.navigate', { url: `https://www.tiktok.com/@${accountId}` });
await wait(9000);
for (let index = 0; index < 4; index += 1) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 700, deltaX: 0, deltaY: 900 });
  await wait(2500);
}

const pageState = await evaluate(cdp, `(() => {
  const clean = (value) => (value || '').replace(/\\s+/g, ' ').trim();
  const videoLinks = [...document.querySelectorAll('a[href*="/@${accountId}/video/"]')]
    .map((link) => link.href.split('?')[0]);
  const resources = performance.getEntriesByType('resource')
    .map((entry) => entry.name)
    .filter((name) => /item_list|post|aweme|video/i.test(name))
    .slice(-30);
  return {
    url: location.href,
    title: document.title,
    videoLinkCount: new Set(videoLinks).size,
    firstVideoLinks: [...new Set(videoLinks)].slice(0, 8),
    hasSomethingWrong: /Something went wrong|Sorry about that|Refresh/.test(document.body.innerText || ''),
    bodyText: clean(document.body.innerText).slice(0, 1800),
    resources,
    networkResponses: ${JSON.stringify(null)},
  };
})()`);

pageState.networkResponses = watchedResponses.slice(-20);

const outDir = path.join(process.cwd(), 'tmp', 'debug-profile-load');
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, `${accountId}.json`), JSON.stringify(pageState, null, 2));
cdp.close();

console.log(JSON.stringify(pageState, null, 2));
process.exit(0);
