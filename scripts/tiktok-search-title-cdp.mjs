const remoteDebuggingPort = 9223;
const exactTitle = 'Trinity’s ex is now posting her texts before she left for Love Island😅#loveislandusa #loveislandseason8 #loveisland #popculture #peacocktv';
const searchUrl = `https://www.tiktok.com/search?q=${encodeURIComponent(exactTitle)}&lang=en`;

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

async function getFirstPageTargetId() {
  const targets = await fetchJson(`http://127.0.0.1:${remoteDebuggingPort}/json`);
  const page = targets.find((target) => target.type === 'page');
  if (!page) {
    throw new Error('no Chrome page target found on CDP port');
  }
  return page.id;
}

async function main() {
  const version = await fetchJson(`http://127.0.0.1:${remoteDebuggingPort}/json/version`);
  const cdp = new CdpClient(version.webSocketDebuggerUrl);
  await cdp.open();
  const targetId = await getFirstPageTargetId();
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.navigate', { url: searchUrl }, sessionId);
  await wait(8000);
  const result = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const links = [...document.querySelectorAll('a[href*="/@"]')];
      const cards = links.slice(0, 80).map((link) => ({
        text: (link.innerText || link.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 220),
        href: link.href,
      })).filter((item) => item.text || item.href);
      return {
        title: document.title,
        url: location.href,
        bodyText: document.body.innerText.slice(0, 2000),
        cards,
      };
    })()`,
    returnByValue: true,
  }, sessionId);
  console.log(JSON.stringify(result.result.value, null, 2));
  cdp.webSocket.close();
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
