const remoteDebuggingPort = 9223;
const accountId = process.argv[2];

if (!accountId) {
  throw new Error('usage: node scripts/tiktok-profile-info-cdp.mjs <account-id>');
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

async function main() {
  const version = await fetchJson(`http://127.0.0.1:${remoteDebuggingPort}/json/version`);
  const cdp = new CdpClient(version.webSocketDebuggerUrl);
  await cdp.open();
  const { targetId } = await cdp.send('Target.createTarget', {
    url: `https://www.tiktok.com/@${accountId}?lang=en`,
  });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Runtime.enable', {}, sessionId);
  await wait(7000);
  const result = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const images = [...document.querySelectorAll('img')]
        .map((img) => ({
          src: img.src,
          alt: img.alt || '',
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          rect: (() => {
            const box = img.getBoundingClientRect();
            return { width: box.width, height: box.height, x: box.x, y: box.y };
          })(),
        }))
        .filter((img) => img.src && img.naturalWidth >= 80 && img.naturalHeight >= 80)
        .sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height));
      const bodyText = document.body.innerText;
      return {
        accountId: location.pathname.split('/').filter(Boolean)[0]?.replace(/^@/, '') || ${JSON.stringify(accountId)},
        profileUrl: 'https://www.tiktok.com/@' + (${JSON.stringify(accountId)}),
        pageTitle: document.title,
        bodyText: bodyText.slice(0, 1200),
        avatarUrl: images[0]?.src || '',
        avatarAlt: images[0]?.alt || '',
      };
    })()`,
    returnByValue: true,
  }, sessionId);
  cdp.webSocket.close();
  console.log(JSON.stringify(result.result.value, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
