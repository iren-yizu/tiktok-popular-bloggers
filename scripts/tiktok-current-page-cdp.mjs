import { writeFile } from 'node:fs/promises';

const remoteDebuggingPort = 9223;
const wantedUrlPart = process.argv[2] || 'tiktok.com';
const expression = process.argv[3] || process.env.CDP_EXPR;

if (!expression) {
  throw new Error('usage: node scripts/tiktok-current-page-cdp.mjs <url-part> <js-expression>');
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

async function main() {
  const targets = await fetchJson(`http://127.0.0.1:${remoteDebuggingPort}/json`);
  const page = targets.find((target) => target.type === 'page' && target.url.includes(wantedUrlPart));
  if (!page) {
    throw new Error(`no page target found with url containing "${wantedUrlPart}"`);
  }

  const cdp = new PageCdpClient(page.webSocketDebuggerUrl);
  await cdp.open();
  if (expression === '__screenshot') {
    await cdp.send('Page.enable');
    const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const filePath = process.env.CDP_SCREENSHOT_PATH || 'tmp/current-tiktok-page.png';
    await writeFile(filePath, Buffer.from(screenshot.data, 'base64'));
    console.log(JSON.stringify({ filePath }, null, 2));
    cdp.webSocket.close();
    return;
  }
  if (expression.startsWith('__navigate:')) {
    await cdp.send('Page.enable');
    const url = expression.slice('__navigate:'.length);
    await cdp.send('Page.navigate', { url });
    console.log(JSON.stringify({ navigatedTo: url }, null, 2));
    cdp.webSocket.close();
    return;
  }
  await cdp.send('Runtime.enable');
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  cdp.webSocket.close();
  if (result.exceptionDetails) {
    console.log(JSON.stringify(result.exceptionDetails, null, 2));
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify(result.result?.value, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
