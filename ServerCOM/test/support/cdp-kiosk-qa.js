const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');

const chromePath =
  process.env.CHROME_PATH ||
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'servercom-kiosk-qa-'));
const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=9222',
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: 'ignore' }
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function retry(fn, attempts = 50) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      await sleep(100);
    }
  }
  throw lastError;
}

async function main() {
  await retry(async () => {
    const response = await fetch('http://127.0.0.1:9222/json/version');
    if (!response.ok) throw new Error(`CDP ${response.status}`);
  });

  const targetResponse = await fetch(
    `http://127.0.0.1:9222/json/new?${encodeURIComponent(
      'http://127.0.0.1:3000/kiosk.html'
    )}`,
    { method: 'PUT' }
  );
  const target = await targetResponse.json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });

  let id = 0;
  const pending = new Map();
  socket.on('message', (data) => {
    const message = JSON.parse(data.toString());
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });

  function command(method, params = {}) {
    id += 1;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const result = await command('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || 'Runtime exception');
    }
    return result.result.value;
  }

  await retry(async () => {
    const ready = await evaluate(
      `document.readyState === 'complete' && Boolean(document.querySelector('.control-button'))`
    );
    if (!ready) throw new Error('kiosk not ready');
  });
  await sleep(300);

  const live = await evaluate(`(() => {
    const button = document.querySelector('.control-button');
    const graphics = button?._companionGraphics;
    return {
      imageVisible: graphics ? !graphics.image.hidden : false,
      webp: graphics?.image.src.startsWith('data:image/webp;base64,') || false,
      fallbackHidden: graphics?.fallbackContent.hidden || false,
      indicatorHidden: graphics?.indicator.hidden || false,
      interactive: graphics?.state.interactive || false,
    };
  })()`);

  await evaluate(`(() => {
    const button = document.querySelector('.control-button');
    button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    button.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  })()`);
  await sleep(100);
  const interactions = await fetch('http://127.0.0.1:3000/qa-state').then((r) =>
    r.json()
  );

  await fetch('http://127.0.0.1:3000/qa-disconnect', { method: 'POST' });
  await sleep(100);
  const disconnected = await evaluate(`(() => {
    const graphics = document.querySelector('.control-button')?._companionGraphics;
    return {
      imageVisible: graphics ? !graphics.image.hidden : false,
      indicatorVisible: graphics ? !graphics.indicator.hidden : false,
      interactive: graphics?.state.interactive || false,
    };
  })()`);

  await sleep(5100);
  const fallback = await evaluate(`(() => {
    const graphics = document.querySelector('.control-button')?._companionGraphics;
    return {
      imageHidden: graphics?.image.hidden || false,
      fallbackVisible: graphics ? !graphics.fallbackContent.hidden : false,
    };
  })()`);

  await fetch('http://127.0.0.1:3000/qa-reconnect', { method: 'POST' });
  await sleep(200);
  const reconnected = await evaluate(`(() => {
    const graphics = document.querySelector('.control-button')?._companionGraphics;
    return {
      imageVisible: graphics ? !graphics.image.hidden : false,
      interactive: graphics?.state.interactive || false,
      stale: graphics?.state.stale ?? true,
    };
  })()`);

  const pressRelease = interactions.events.map((event) => event.type);
  const pass =
    live.imageVisible &&
    live.webp &&
    live.fallbackHidden &&
    live.indicatorHidden &&
    live.interactive &&
    pressRelease.includes('press') &&
    pressRelease.includes('release') &&
    disconnected.imageVisible &&
    disconnected.indicatorVisible &&
    !disconnected.interactive &&
    fallback.imageHidden &&
    fallback.fallbackVisible &&
    reconnected.imageVisible &&
    reconnected.interactive &&
    !reconnected.stale;

  console.log(
    JSON.stringify(
      { pass, live, pressRelease, disconnected, fallback, reconnected },
      null,
      2
    )
  );
  socket.close();
  if (!pass) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error.stack || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    chrome.kill();
    await Promise.race([
      new Promise((resolve) => chrome.once('exit', resolve)),
      sleep(2000),
    ]);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        break;
      } catch (error) {
        if (error.code !== 'EBUSY' || attempt === 4) {
          console.warn(`Profil Chrome temporaire non supprimé: ${profile}`);
          break;
        }
        await sleep(200);
      }
    }
  });
