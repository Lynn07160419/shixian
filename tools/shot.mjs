#!/usr/bin/env node
/**
 * 页面截图 / 冒烟工具（零依赖）。
 *
 * 为什么不用 `chrome --headless --screenshot`：
 *  - 本机 sandbox 会拦住 Chrome（`sandbox initialization failed`），必须加 --no-sandbox；
 *  - 加了 --no-sandbox 能跑，但 `--virtual-time-budget` 下 IndexedDB 的回调不完成，
 *    页面永远是空的。
 * 所以这里直接连 Chrome DevTools 协议：真正等 load、等 #app 里长出内容、
 * 能读控制台报错、能跑一段 JS（造数据 / 点按钮），最后再截图。
 *
 * 用法：
 *   node tools/shot.mjs --url=http://127.0.0.1:5178/index.html --out=/tmp/a.png
 *   node tools/shot.mjs --url=... --out=... --full           整页
 *   node tools/shot.mjs --url=... --out=... --click=批量新建 点文字匹配的按钮
 *   node tools/shot.mjs --url=... --out=... --eval="return (await import('/src/repo.js')).createThread({title:'x'})"
 *     --eval 里的代码会被塞进一个 async 函数执行，所以能用 await；
 *     但最后一句不会自动返回，想让结果打印出来要写 return。
 *   node tools/shot.mjs --url=... --out=... --width=390 --height=844  手机尺寸
 *
 * 退出码：0 成功；1 有控制台 error / 未捕获异常 / 页面没长出来。
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/* ── 参数 ── */
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  })
);

const url = args.url || 'http://127.0.0.1:5178/index.html';
const out = args.out || '/tmp/shot.png';
const width = Number(args.width || 900);
const height = Number(args.height || 1100);
const waitMs = Number(args.wait || 0);
const port = Number(args.port || 9333);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 起浏览器 ── */
const profile = mkdtempSync(join(tmpdir(), 'shixian-cdp-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  '--no-sandbox',                 // 本机 sandbox 会拦，见文件头
  '--disable-gpu',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--force-device-scale-factor=2',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  'about:blank',
], { stdio: 'ignore' });

let ws = null;
let msgId = 0;
const pending = new Map();
const logs = [];
let sessionId = null;

function send(method, params = {}, useSession = true) {
  const id = ++msgId;
  const payload = { id, method, params };
  if (useSession && sessionId) payload.sessionId = sessionId;
  ws.send(JSON.stringify(payload));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`CDP 超时：${method}`));
      }
    }, 15000);
  });
}

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return (await r.json()).webSocketDebuggerUrl;
    } catch { /* 还没起来 */ }
    await sleep(120);
  }
  throw new Error('Chrome 没起来（DevTools 端口无响应）');
}

async function main() {
  const wsUrl = await connect();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('连不上 DevTools'));
  });

  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      logs.push(`console.error: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      logs.push(`未捕获异常: ${d.exception?.description || d.text}`);
    }
  };

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, false);
  const attached = await send('Target.attachToTarget', { targetId, flatten: true }, false);
  sessionId = attached.sessionId;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 2, mobile: width < 500,
  });

  await send('Page.navigate', { url });

  // 等 #app 真的长出东西：IndexedDB 是异步的，load 事件时页面还是空的
  const ready = await waitFor(`document.querySelectorAll('#app *').length > 4`, 8000);
  if (!ready) logs.push('页面 8 秒内没有渲染出内容（#app 仍为空）');

  if (args.eval) {
    const r = await send('Runtime.evaluate', {
      expression: `(async () => { ${args.eval} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (process.env.SHOT_DEBUG) console.log('DEBUG', JSON.stringify(r));
    if (r.exceptionDetails) logs.push(`--eval 出错: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    else if (r.result?.value !== undefined) console.log('eval →', JSON.stringify(r.result.value));
  }

  if (args.click) {
    const r = await send('Runtime.evaluate', {
      expression: `(() => {
        const want = ${JSON.stringify(args.click)};
        const hit = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === want);
        if (!hit) return '没找到按钮：' + want;
        hit.click();
        return 'clicked';
      })()`,
      returnByValue: true,
    });
    console.log('click →', r.result?.value);
    await sleep(450);
  }

  if (waitMs) await sleep(waitMs);

  const shot = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: !!args.full,
  });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(`\n截图 → ${out}（${width}×${height}）`);

  const text = await send('Runtime.evaluate', {
    expression: 'document.body.innerText.replace(/\\n{2,}/g, "\\n").slice(0, 400)',
    returnByValue: true,
  });
  console.log('\n页面文字（前 400 字）:\n' + (text.result?.value || '(空)'));

  if (logs.length) {
    console.log('\n── 控制台 ──');
    for (const l of logs) console.log('  ' + l);
    process.exitCode = 1;
  } else {
    console.log('\n控制台干净，没有 error。');
  }
}

async function waitFor(expression, timeout = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true });
      if (r.result?.value) return true;
    } catch { /* 导航中，上下文可能还没建好 */ }
    await sleep(100);
  }
  return false;
}

try {
  await main();
} catch (e) {
  console.error('失败：', e.message);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  chrome.kill('SIGKILL');
  setTimeout(() => rmSync(profile, { recursive: true, force: true }), 200);
}
