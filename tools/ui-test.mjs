// Drives the shipped dashboard in headless Chromium over CDP and checks the
// interactive parts: nav tabs, calculator inputs/outputs, CSV+JSON export and
// the saved farm-plan checkboxes. Run: node tools/ui-test.mjs
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const page = join(root, 'out', 'dashboard', 'index.html');
const chromeCandidates = [
  process.env.CHROME,
  join(process.env.HOME || '', '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  '/opt/meta-chromium/chrome'
].filter(Boolean);
const chrome = chromeCandidates.find((p) => { try { return statSync(p).isFile(); } catch (err) { return false; } });
if (!chrome) throw new Error('no Chromium found; set CHROME');

const profile = mkdtempSync(join(tmpdir(), 'radar-ui-'));
const downloads = mkdtempSync(join(tmpdir(), 'radar-dl-'));
const port = 9333;
const child = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
  '--user-data-dir=' + profile, '--remote-debugging-port=' + port,
  '--window-size=1440,1000', '--allow-file-access-from-files', 'about:blank'
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
function check(name, ok, detail) {
  console.log((ok ? 'pass ' : 'FAIL ') + name + (detail ? ' - ' + detail : ''));
  if (!ok) fails.push(name);
}

async function browserWs() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      return (await r.json()).webSocketDebuggerUrl;
    } catch (err) { await sleep(150); }
  }
  throw new Error('Chromium did not open a debug port');
}

function client(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method) events.push(msg);
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  return {
    events,
    ready,
    send(method, params) {
      const mid = ++id;
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
      return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }));
    },
    close() { ws.close(); }
  };
}

async function main() {
  const bws = await browserWs();
  const browser = client(bws);
  await browser.ready;
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
  const target = await browser.send('Target.createTarget', { url: 'file://' + page + '#board' });
  await sleep(300);
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageWs = list.find((t) => t.id === target.targetId).webSocketDebuggerUrl;
  const c = client(pageWs);
  await c.ready;
  await c.send('Page.enable');
  await c.send('Runtime.enable');
  await c.send('Log.enable');
  await c.send('Network.enable');
  await sleep(1200);

  async function evalJs(expression) {
    const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  const text = () => evalJs('document.getElementById("app").innerText');

  // 1. Board render, no placeholder tokens.
  const board = await text();
  check('board renders 226 rows', (await evalJs('document.querySelectorAll("tbody tr").length')) >= 12 && board.includes('226 of 226 rows'), board.split('\n')[2]);
  check('no undefined/NaN on board', !/undefined|NaN/.test(board));

  // 2. Overview tab.
  await evalJs('document.querySelector(".nav button[data-nav=\\"over\\"]").click()');
  await sleep(150);
  const over = await text();
  const kpis = await evalJs('document.querySelectorAll(".kpi").length');
  check('overview tab opens', over.includes('Find the protocol before its token'), 'kpis=' + kpis);
  check('overview KPI cards = 6', kpis === 6);
  check('overview has no undefined/NaN', !/undefined|NaN/.test(over));
  check('overview keeps evidence panels', /brier/i.test(over) && /walk-forward/i.test(over));

  // 3. Calculator tab: 8 inputs, 7 outputs, 4x3 matrix, recalculates.
  await evalJs('document.querySelector(".nav button[data-nav=\\"calc\\"]").click()');
  await sleep(150);
  const ins = await evalJs('document.querySelectorAll(".inputs [data-in]").length');
  const outs = await evalJs('document.querySelectorAll("#calcOut .out").length');
  const cells = await evalJs('document.querySelectorAll("#matrix tr td:nth-child(n+2)").length');
  const rows = await evalJs('document.querySelectorAll("#matrix tr").length');
  const before = await evalJs('document.querySelector("#calcOut .bigout .v").innerText');
  check('calculator inputs = 8', ins === 8, 'found ' + ins);
  check('calculator outputs = 7', outs === 7, 'found ' + outs);
  check('matrix is 4 deposits x 3 shares', rows === 4 && cells === 12, 'rows=' + rows + ' cells=' + cells);
  await evalJs(`(() => { var d = document.getElementById('cDep'); d.value = '9000'; d.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(120);
  const after = await evalJs('document.querySelector("#calcOut .bigout .v").innerText');
  check('calculator recalculates on input', before !== after, before + ' -> ' + after);
  const calc = await text();
  check('calculator has no undefined/NaN', !/undefined|NaN/.test(calc));

  // 4. CSV and JSON export of the filtered board.
  await evalJs('document.querySelector(".nav button[data-nav=\\"board\\"]").click()');
  await sleep(150);
  await evalJs('document.querySelector("[data-act=\\"export:csv\\"]").click()');
  await sleep(400);
  await evalJs('document.querySelector("[data-act=\\"export:json\\"]").click()');
  await sleep(700);
  const files = readdirSync(downloads);
  const csvName = files.find((f) => /\.csv$/.test(f));
  const jsonName = files.find((f) => /\.json$/.test(f));
  check('CSV export downloads', !!csvName, files.join(','));
  check('JSON export downloads', !!jsonName, files.join(','));
  if (csvName) {
    const csv = readFileSync(join(downloads, csvName), 'utf8').trim().split('\n');
    const cols = csv[0].split(',').length;
    check('CSV has header + 226 rows', csv.length === 227, 'lines=' + csv.length);
    check('CSV has 19 columns', cols === 19, 'cols=' + cols);
    check('CSV rows carry verdicts', /(FARM|MARGINAL|SKIP)/.test(csv[1]), csv[1].slice(0, 90));
  }
  if (jsonName) {
    const data = JSON.parse(readFileSync(join(downloads, jsonName), 'utf8'));
    check('JSON holds 226 row objects', Array.isArray(data) && data.length === 226, 'len=' + (data && data.length));
    check('JSON first row has implied value', data[0] && typeof data[0].implied_value_usd === 'number', JSON.stringify(data[0] && data[0].name));
  }

  // 5. Detail page and the ten farm-plan checkboxes, saved across navigation.
  await evalJs('document.querySelector("tbody tr[data-act]").click()');
  await sleep(200);
  const boxes = await evalJs('document.querySelectorAll("input[data-check]").length');
  const slug = await evalJs('document.querySelector("input[data-check]").getAttribute("data-check").split(":")[0]');
  check('detail page opens from a row', (await text()).includes('Farm plan'), 'slug=' + slug);
  check('farm plan has 10 checkboxes', boxes === 10, 'found ' + boxes);
  await evalJs('document.querySelectorAll("input[data-check]")[0].click(); document.querySelectorAll("input[data-check]")[2].click();');
  await sleep(120);
  const saved = await evalJs(`localStorage.getItem('lr.done.' + ${JSON.stringify(slug)})`);
  check('checkbox click persists to localStorage', !!saved && JSON.parse(saved).length === 2, String(saved));
  check('step count label updates', /2 of 10 done/.test(await text()), (await evalJs('document.getElementById("planDone").textContent')));
  await evalJs('document.querySelector("[data-act=\\"nav:board\\"]").click()');
  await sleep(150);
  await evalJs('document.querySelector("tbody tr[data-act=\\"detail:' + slug + '\\"]").click()');
  await sleep(200);
  const stillChecked = await evalJs('document.querySelectorAll("input[data-check]:checked").length');
  check('checkbox state survives navigation', stillChecked === 2, 'checked=' + stillChecked);
  check('detail has no undefined/NaN', !/undefined|NaN/.test(await text()));

  // 6. No network traffic: the page must be fully self-contained.
  const requests = c.events.filter((e) => e.method === 'Network.requestWillBeSent').map((e) => e.params.request.url);
  const external = requests.filter((u) => !/^(file|data|blob):/.test(u));
  check('no network requests', external.length === 0, external.slice(0, 3).join(' '));

  const errors = c.events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => e.params.exceptionDetails.text + ' ' + (e.params.exceptionDetails.exception?.description || ''));
  const consoleErrors = c.events.filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error').map((e) => e.params.args.map((a) => a.value).join(' '));
  check('no runtime errors', errors.length === 0 && consoleErrors.length === 0, (errors.concat(consoleErrors))[0] || 'clean');

  c.close();
  await browser.send('Browser.close').catch(() => {});
  browser.close();
  child.kill();
  rmSync(profile, { recursive: true, force: true });
  rmSync(downloads, { recursive: true, force: true });
  if (fails.length) {
    console.log('not ok: ' + fails.join(', '));
    process.exitCode = 1;
  } else {
    console.log('all interactive checks passed');
  }
}

main().catch((err) => {
  console.error(err);
  try { child.kill(); } catch (e) { /* gone */ }
  process.exit(1);
});
