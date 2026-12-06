// Audit visivo dei miglioramenti UX profondi:
// 1. Settings: chip di navigazione sezioni presenti e funzionanti
// 2. StatsView: la player bar resta visibile sotto l'overlay
// 3. NowPlaying mobile: impugnatura swipe-down presente, drag chiude la vista
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const profile = mkdtempSync(join(tmpdir(), 'mh-deepux-'));
const output = process.env.MH_AUDIT_OUT || join(root, 'release', 'visual-audit');
mkdirSync(output, { recursive: true });
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  libraryDir: join(profile, 'music'), remoteEnabled: false, autostart: false,
  autoUpdateTools: false, autoUpdateApp: false,
}));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const port = 9241;
const proc = spawn(join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), [
  join(root, 'out', 'main', 'index.js'), `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
], { env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, seq = 0, failures = 0;
const pending = new Map();
const errors = [];
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) failures++; };
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
  pending.set(id, (m) => { clearTimeout(timer); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result?.value;
};
const shot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, `${name}.png`), Buffer.from(data, 'base64'));
};
const viewport = async (width, height) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
  await send('Emulation.setTouchEmulationEnabled', { enabled: width < 768 });
  await sleep(200);
};

try {
  let page;
  for (let i = 0; i < 80 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((p) => p.type === 'page'); } catch {}
    if (!page) await sleep(250);
  }
  if (!page) throw new Error('Electron non raggiungibile');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  for (let i = 0; i < 80 && !await ev('!!window.__app'); i++) await sleep(250);
  await ev(`localStorage.setItem('mh-pref-onboarded', 'true'); [...document.querySelectorAll('.system-cards button')].find(el => el.textContent.trim() === 'Perfetto')?.click()`);
  await sleep(500);

  // ---- TEST 1: Settings nav chips (desktop) ----
  await viewport(1365, 900);
  await ev(`window.__app.getState().nav('settings')`);
  await sleep(900);
  const chips = await ev(`[...document.querySelectorAll('main .sticky button')].map(b => b.textContent.trim())`);
  check('settings: nav sezioni presente', Array.isArray(chips) && chips.length >= 5, JSON.stringify(chips));
  check('settings: chip includono Aspetto e Diagnostica', chips?.some(c => c.includes('Aspetto')) && chips?.some(c => c.includes('Diagnostica')));
  // click su un chip → scroll alla sezione
  await ev(`[...document.querySelectorAll('main .sticky button')].find(b => b.textContent.includes('Diagnostica'))?.click()`);
  await sleep(900);
  check('settings: click chip porta la sezione in vista', await ev(`(() => {
    const el = document.getElementById([...document.querySelectorAll('.bg-panel[id^=setsec]')].find(e => e.textContent.includes('Diagnostica'))?.id);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.top < innerHeight * 0.7;
  })()`));
  await shot('deepux-settings-nav');

  // ---- TEST 2: StatsView lascia la player bar visibile ----
  await ev(`window.__app.getState().nav('home')`);
  await sleep(700);
  await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Statistiche'))?.click()`);
  await sleep(900);
  const statsCheck = await ev(`(() => {
    const overlay = [...document.querySelectorAll('.fixed.z-50')].find(e => e.textContent.includes('statistiche') || e.textContent.includes('Nessun ascolto'));
    const bar = document.querySelector('.player-bar');
    if (!overlay || !bar) return { overlay: !!overlay, bar: !!bar };
    const o = overlay.getBoundingClientRect(), b = bar.getBoundingClientRect();
    return { gap: b.top - o.bottom, overlap: o.bottom > b.top + 2, visible: b.height > 0 && b.top < innerHeight };
  })()`);
  check('stats: overlay non copre la player bar', statsCheck && !statsCheck.overlap && statsCheck.visible, JSON.stringify(statsCheck));
  await shot('deepux-stats-player-visible');
  await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Indietro'))?.click()`);
  await sleep(500);

  // ---- TEST 3: NowPlaying mobile — impugnatura swipe + drag chiude ----
  await viewport(390, 844);
  await ev(`(() => {
    const app = window.__app.getState();
    const q = [{ videoId: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', artist: 'Rick Astley', source: 'ytmusic', durationS: 213 }];
    app.play(q[0], q);
  })()`);
  await sleep(1200);
  await ev(`document.querySelector('.player-bar button')?.click()`);
  await sleep(1100);
  check('nowplaying: impugnatura swipe presente su mobile', await ev(`(() => {
    return [...document.querySelectorAll('div')].some((el) => typeof el.className === 'string' && el.className.includes('touch-none') && el.className.includes('cursor-grab'));
  })()`));
  await shot('deepux-nowplaying-handle');
  // Simula il drag con eventi touch trusted CDP (i PointerEvent sintetici
  // non ingaggiano il drag di framer-motion: serve input reale)
  const hpos = await ev(`(() => {
    const handle = [...document.querySelectorAll('div')].find((el) => typeof el.className === 'string' && el.className.includes('touch-none') && el.className.includes('cursor-grab'));
    if (!handle) return null;
    const r = handle.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  const touch = async (type, x, y) => send('Input.dispatchTouchEvent', { type, touchPoints: [{ x, y }] });
  if (hpos) {
    await touch('touchStart', hpos.x, hpos.y);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', hpos.x, hpos.y + i * 25); await sleep(30); }
    await touch('touchEnd', hpos.x, hpos.y + 250);
  }
  await sleep(800);
  const npGone = await ev(`![...document.querySelectorAll('div')].some((el) => typeof el.className === 'string' && el.className.includes('z-[80]'))`);
  check('nowplaying: swipe-down chiude la vista', npGone);
  // ---- TEST 4: swipe-up sulla mini-bar riapre la vista brano ----
  await sleep(400);
  const barPos = await ev(`(() => { const r = document.querySelector('.player-bar').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await touch('touchStart', barPos.x, barPos.y);
  for (let i = 1; i <= 6; i++) { await touch('touchMove', barPos.x, barPos.y - i * 20); await sleep(25); }
  await touch('touchEnd', barPos.x, barPos.y - 120);
  await sleep(800);
  check('nowplaying: swipe-up sulla mini-bar riapre la vista', await ev(`[...document.querySelectorAll('div')].some((el) => typeof el.className === 'string' && el.className.includes('z-[80]'))`));
  // richiudo per i test successivi
  await ev(`[...document.querySelectorAll('button')].find(b => b.title === 'Chiudi (Esc)')?.click()`);
  await sleep(500);

  // ---- TEST 5: stats su mobile — inset combacia col reale stack player+nav ----
  await ev(`window.__app.getState().nav('home')`);
  await sleep(700);
  await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Statistiche'))?.click()`);
  await sleep(900);
  const mStats = await ev(`(() => {
    const overlay = [...document.querySelectorAll('div')].find((e) => typeof e.className === 'string' && e.className.includes('z-50') && e.className.includes('overflow-y-auto'));
    const bar = document.querySelector('.player-bar');
    if (!overlay || !bar) return null;
    const o = overlay.getBoundingClientRect(), b = bar.getBoundingClientRect();
    return { gap: Math.round(b.top - o.bottom), overlap: o.bottom > b.top + 2 };
  })()`);
  check('stats mobile: player visibile, gap ragionevole (<=8px)', mStats && !mStats.overlap && mStats.gap >= -2 && mStats.gap <= 8, JSON.stringify(mStats));
  await shot('deepux-stats-mobile');
  await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Indietro'))?.click()`);

  // ---- TEST 6: scrollspy — la chip attiva segue lo scroll manuale ----
  await viewport(1365, 900);
  await ev(`window.__app.getState().nav('settings')`);
  await sleep(900);
  const spyBefore = await ev(`document.querySelector('button[data-sec][aria-current]')?.textContent?.trim() ?? ''`);
  // scrolla in fondo alla pagina impostazioni (ultima sezione visibile)
  await ev(`[...document.querySelectorAll('.bg-panel[id^=setsec]')].at(-1)?.scrollIntoView({ block: 'start' })`);
  await sleep(700);
  const spyAfter = await ev(`document.querySelector('button[data-sec][aria-current]')?.textContent?.trim() ?? ''`);
  check('settings: scrollspy evidenzia la sezione corrente', spyBefore !== spyAfter && spyAfter.length > 0, JSON.stringify({ prima: spyBefore, dopo: spyAfter }));

  // ---- TEST 7/8: libreria lunga — rendering progressivo + menu accessibile ----
  await ev(`(() => {
    const tracks = Array.from({ length: 300 }, (_, i) => ({
      id: 9000 + i, videoId: 'fakevid' + i, title: 'Brano prova ' + i, artist: 'Artista ' + (i % 20),
      album: 'Album prova', durationS: 200, liked: false, source: 'local',
    }));
    window.__app.setState({ library: tracks, libraryLoaded: true });
  })()`);
  await ev(`window.__app.getState().nav('library')`);
  await sleep(1200);
  const rowsInitial = await ev(`document.querySelectorAll('.track-row').length`);
  check('libreria: rendering progressivo limita le righe iniziali (300 brani)', rowsInitial > 0 && rowsInitial <= 100, `righe montate: ${rowsInitial}/300`);
  // scrolla al fondo della lista → il sentinel deve montare altre righe
  // (lo scroller è il div .overflow-y-auto della schermata, non <main>)
  const scrollLib = `(() => { const sc = document.querySelector('.track-row')?.closest('.overflow-y-auto'); if (sc) sc.scrollTop = sc.scrollHeight; })()`;
  await ev(scrollLib);
  await sleep(900);
  await ev(scrollLib);
  await sleep(900);
  const rowsAfter = await ev(`document.querySelectorAll('.track-row').length`);
  check('libreria: lo scroll rivela altre righe', rowsAfter > rowsInitial, `${rowsInitial} → ${rowsAfter}`);

  // ---- TEST 7: menu brano — semantica ARIA + navigazione tastiera ----
  await ev(`(() => { const sc = document.querySelector('.track-row')?.closest('.overflow-y-auto'); if (sc) sc.scrollTop = 0; })()`);
  await sleep(400);
  await ev(`document.querySelector('.track-row button[aria-haspopup="menu"]')?.click()`);
  await sleep(700);
  const menuInfo = await ev(`(() => {
    const menu = document.querySelector('[role="menu"]');
    if (!menu) return { open: false };
    return {
      open: true,
      items: menu.querySelectorAll('[role="menuitem"]').length,
      focusIn: menu.contains(document.activeElement),
      expanded: document.querySelector('[aria-haspopup="menu"]')?.getAttribute('aria-expanded'),
    };
  })()`);
  check('menu: si apre con role=menu e voci menuitem', menuInfo.open && menuInfo.items >= 4, JSON.stringify(menuInfo));
  check('menu: aria-expanded sul trigger', menuInfo.expanded === 'true');
  check('menu: il focus entra nel menu in apertura', menuInfo.focusIn === true);
  // freccia giù sposta il focus alla voce successiva
  const focusBefore = await ev(`document.activeElement?.textContent?.trim() ?? ''`);
  await ev(`document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`);
  await sleep(200);
  const focusAfter = await ev(`document.activeElement?.textContent?.trim() ?? ''`);
  check('menu: ArrowDown sposta il focus sulla voce successiva', focusBefore !== focusAfter && focusAfter.length > 0, JSON.stringify({ prima: focusBefore, dopo: focusAfter }));
  // Esc chiude e il focus torna sul trigger ⋮
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(500);
  const escCheck = await ev(`(() => ({
    closed: !document.querySelector('[role="menu"]'),
    focusBack: document.activeElement?.getAttribute?.('aria-haspopup') === 'menu',
  }))()`);
  check('menu: Esc chiude e il focus torna sul trigger', escCheck.closed && escCheck.focusBack, JSON.stringify(escCheck));
  // pulizia: svuota la libreria finta
  await ev(`window.__app.setState({ library: [], libraryLoaded: true })`);

  // ---- TEST 9: scansione accessibilità — bottoni senza nome accessibile ----
  const a11yScan = `(() => {
    const bad = [];
    for (const b of document.querySelectorAll('button')) {
      if (b.offsetParent === null) continue; // invisibili: fuori scope
      const name = (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() || b.getAttribute('title') || '';
      if (!name) bad.push(b.outerHTML.slice(0, 90));
    }
    return bad;
  })()`;
  let worstScan = [];
  for (const screen of ['home', 'library', 'search', 'stations', 'settings']) {
    await ev(`window.__app.getState().nav('${screen}')`);
    await sleep(800);
    const bad = await ev(a11yScan);
    worstScan.push(`${screen}:${Array.isArray(bad) ? bad.length : '?'}`);
    if (Array.isArray(bad) && bad.length) console.log(`  esempi ${screen}:`, bad.slice(0, 4).join(' // '));
  }
  const totalBad = worstScan.reduce((a, s) => a + parseInt(s.split(':')[1] || '0', 10), 0);
  check('a11y: bottoni con nome accessibile sulle schermate principali', totalBad === 0, worstScan.join(' '));

  check('nessuna eccezione renderer', errors.length === 0, errors.slice(0, 2).join('|'));
  console.log(`Screenshots: ${output}`);
} finally {
  ws?.close();
  proc.kill();
}
process.exitCode = failures ? 1 : 0;
