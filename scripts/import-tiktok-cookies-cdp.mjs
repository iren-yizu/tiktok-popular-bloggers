import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const projectRoot = process.cwd();
const cookieFilePath = path.join(projectRoot, 'tmp', 'private', 'tiktok-cookies.tsv');
const chromeUserDataDir = path.join(projectRoot, 'tmp', 'chrome-visual-profile');
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const remoteDebuggingPort = 9223;
const tiktokHomeUrl = 'https://www.tiktok.com/';

function tiktokCookieRowsToCdpCookies(fileText) {
  return fileText
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .map((line) => {
      const columns = line.split('\t');
      if (columns.length < 5) {
        throw new Error(`cookie row has ${columns.length} columns, expected at least 5`);
      }

      const [name, value, domain, cookiePath, expiresText] = columns;
      if (!name || !value || !domain || !cookiePath) {
        throw new Error(`cookie row missing required fields for name="${name || '(empty)'}"`);
      }

      const secureText = columns[7] ?? '';
      const httpOnlyText = columns[6] ?? '';
      const sameSiteText = columns[8] ?? '';
      const cookie = {
        name,
        value,
        domain,
        path: cookiePath,
        secure: /true|✓|鉁|√|check/i.test(secureText),
        httpOnly: /true|✓|鉁|√|check/i.test(httpOnlyText),
      };

      if (/^(Strict|Lax|None)$/i.test(sameSiteText)) {
        cookie.sameSite = sameSiteText[0].toUpperCase() + sameSiteText.slice(1).toLowerCase();
      }

      const expiresMs = Date.parse(expiresText);
      if (Number.isFinite(expiresMs)) {
        cookie.expires = Math.floor(expiresMs / 1000);
      }

      return cookie;
    });
}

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

async function waitForChromeWebSocketUrl() {
  const versionUrl = `http://127.0.0.1:${remoteDebuggingPort}/json/version`;
  for (let attempt = 1; attempt <= 40; attempt += 1) {
    try {
      const version = await fetchJson(versionUrl);
      if (version.webSocketDebuggerUrl) {
        return version.webSocketDebuggerUrl;
      }
    } catch {
      await wait(250);
    }
  }
  throw new Error(`Chrome remote debugging did not start on port ${remoteDebuggingPort}`);
}

class CdpClient {
  constructor(webSocketUrl) {
    this.nextId = 1;
    this.pendingById = new Map();
    this.webSocket = new WebSocket(webSocketUrl);
    this.webSocket.addEventListener('message', (event) => this.receiveMessage(event.data));
  }

  async open() {
    if (this.webSocket.readyState === WebSocket.OPEN) {
      return;
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('CDP websocket open timed out'));
      }, 5000);
      this.webSocket.addEventListener('open', resolve, { once: true });
      this.webSocket.addEventListener('error', reject, { once: true });
      this.webSocket.addEventListener('open', () => clearTimeout(timer), { once: true });
      this.webSocket.addEventListener('error', () => clearTimeout(timer), { once: true });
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

async function main() {
  const fileText = await readFile(cookieFilePath, 'utf8');
  const cookies = tiktokCookieRowsToCdpCookies(fileText);
  const cookieNames = cookies.map((cookie) => cookie.name);
  const hasSessionCookie = cookieNames.some((name) =>
    ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard'].includes(name),
  );
  if (!hasSessionCookie) {
    throw new Error('cookie file does not contain TikTok session cookies');
  }

  console.log(`parsed ${cookies.length} cookies; session cookie present: ${hasSessionCookie}`);
  await mkdir(chromeUserDataDir, { recursive: true });
  console.log(`launching Chrome with profile: ${chromeUserDataDir}`);
  spawn(chromePath, [
    `--remote-debugging-port=${remoteDebuggingPort}`,
    `--user-data-dir=${chromeUserDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--new-window',
    tiktokHomeUrl,
  ], {
    detached: true,
    stdio: 'ignore',
  }).unref();

  console.log(`waiting for Chrome CDP on port ${remoteDebuggingPort}`);
  const webSocketUrl = await waitForChromeWebSocketUrl();
  console.log('connecting to Chrome CDP');
  const cdp = new CdpClient(webSocketUrl);
  await cdp.open();
  console.log('creating TikTok tab');
  const { targetId } = await cdp.send('Target.createTarget', { url: tiktokHomeUrl });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Network.enable', {}, sessionId);
  console.log('importing cookies');
  await cdp.send('Network.setCookies', { cookies }, sessionId);
  console.log('opening target account');
  await cdp.send('Page.navigate', { url: 'https://www.tiktok.com/@ztrki3654?lang=en' }, sessionId);
  cdp.webSocket.close();

  console.log(JSON.stringify({
    importedCookieCount: cookies.length,
    hasSessionCookie,
    openedUrl: 'https://www.tiktok.com/@ztrki3654?lang=en',
    chromeUserDataDir,
  }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
