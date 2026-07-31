import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

export function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function withTimeout(promise, milliseconds, label, onTimeout = () => {}) {
  let timer;
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new Error(`${label} timed out after ${milliseconds}ms`));
    }, milliseconds);
    promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    }, (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`GET ${url} returned HTTP ${response.status}`);
  return response.json();
}

export async function chromeIsReachable(port) {
  try {
    await fetchJson(`http://127.0.0.1:${port}/json/version`);
    return true;
  } catch {
    return false;
  }
}

export async function ensureChrome(config) {
  if (await chromeIsReachable(config.chromeDebuggingPort)) return;
  if (!existsSync(config.chromePath)) {
    throw new Error(`Chrome not found at ${config.chromePath}`);
  }
  await mkdir(config.chromeUserDataDir, { recursive: true });
  spawn(config.chromePath, [
    `--remote-debugging-port=${config.chromeDebuggingPort}`,
    `--user-data-dir=${config.chromeUserDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    'https://www.tiktok.com/',
  ], { detached: true, stdio: 'ignore' }).unref();

  for (let attempt = 0; attempt < 20; attempt += 1) {
    await wait(750);
    if (await chromeIsReachable(config.chromeDebuggingPort)) return;
  }
  throw new Error(`Chrome CDP port ${config.chromeDebuggingPort} did not start`);
}

class CdpClient {
  constructor(webSocketUrl) {
    this.nextId = 1;
    this.pendingById = new Map();
    this.handlersByMethod = new Map();
    this.webSocket = new WebSocket(webSocketUrl);
    this.webSocket.addEventListener('message', (event) => this.receive(event.data));
  }

  async open() {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP websocket timed out')), 7000);
      this.webSocket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      this.webSocket.addEventListener('error', reject, { once: true });
    });
  }

  receive(rawMessage) {
    const message = JSON.parse(rawMessage);
    const pending = this.pendingById.get(message.id);
    if (pending) {
      this.pendingById.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result ?? {});
      return;
    }
    const handlers = this.handlersByMethod.get(message.method) || [];
    for (const handler of handlers) handler(message.params || {});
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    const promise = new Promise((resolve, reject) => {
      this.pendingById.set(id, { resolve, reject });
    });
    this.webSocket.send(JSON.stringify({ id, method, params }));
    return withTimeout(promise, 45000, `CDP ${method}`, () => this.pendingById.delete(id));
  }

  close() {
    this.webSocket.close();
  }

  on(method, handler) {
    const handlers = this.handlersByMethod.get(method) || [];
    handlers.push(handler);
    this.handlersByMethod.set(method, handlers);
  }
}

async function getPageTarget(port) {
  const targets = await fetchJson(`http://127.0.0.1:${port}/json`);
  const tiktokPage = targets.find((target) => target.type === 'page' && target.url.includes('tiktok.com'));
  const anyPage = targets.find((target) => target.type === 'page');
  if (tiktokPage || anyPage) return tiktokPage || anyPage;

  await fetchJson(`http://127.0.0.1:${port}/json/new?https://www.tiktok.com/`, { method: 'PUT' });
  const nextTargets = await fetchJson(`http://127.0.0.1:${port}/json`);
  const page = nextTargets.find((target) => target.type === 'page');
  if (!page) throw new Error('No Chrome page target found');
  return page;
}

export async function connectCdpPage(config) {
  await ensureChrome(config);
  const page = await getPageTarget(config.chromeDebuggingPort);
  const cdp = new CdpClient(page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return cdp;
}

export async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
    throw new Error(detail);
  }
  return result.result.value;
}

export async function saveScreenshot(cdp, filePath, clip) {
  const image = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip,
  });
  const { writeFile } = await import('node:fs/promises');
  await writeFile(filePath, Buffer.from(image.data, 'base64'));
}
