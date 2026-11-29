// Audit TRANSIZIONI: verifica runtime che le animazioni nuove non rompano il
// layout — popLayout di PlayerBar (cambio brano), transizione schermate,
// pill nav mobile, banner in-flusso, fade copertine.
import { createServer } from 'http';
import { readFile } from 'fs/promises';
import { join, extname } from 'path';
import { spawn } from 'child_process';

const ROOT = 'out/renderer';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml' };
const srv = createServer(async (req, res) => {
  try {
    const p = join(ROOT, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
    res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream', 'access-control-allow-origin': '*' });
    res.end(await readFile(p));
  } catch { res.writeHead(200, { 'content-type': 'text/html' }); res.end(await readFile(join(ROOT, 'index.html'))); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const PORT = srv.address().port;

const prof = `${process.env.TEMP}\\mh-trans-${Date.now()}`;
const chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
  `--remote-debugging-port=9236`, `--user-data-dir=${prof}`, '--no-first-run',
  '--headless=new', '--disable-web-security', '--mute-audio',
  '--autoplay-policy=no-user-gesture-required', `http://127.0.0.1:${PORT}/`,
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tr = (id, v, t, a) => ({ id, videoId: v, title: t, artist: a, filePath: `/l/${id}.mp3`, addedAt: 0, playCount: 0, liked: false, durationS: 200, thumbnail: `https://i.ytimg.com/vi/${v}/mqdefault.jpg` });
const lib = [tr(1, 'dQw4w9WgXcQ', 'Brano Uno Lungo Per Testare Lo Spazio', 'Artista A'), tr(2, '9bZkp7q19f0', 'Due', 'B'), tr(3, 'kJQP7kiw5Fk', 'Tre', 'C')];

try {
  let pages;
  for (let i = 0; i < 20 && !pages; i++) { await sleep(500); try { pages = await (await fetch('http://127.0.0.1:9236/json')).json(); } catch {} }
  const page = pages?.find((p) => p.type === 'page' && p.url.includes(String(PORT)));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (mth, p) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: mth, params: p })); });
  const ev = async (e) => {
    const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
    const v = r.result?.result;
    if (v && v.value !== undefined) return v.value;
    if (r.result?.exceptionDetails) return 'ERR: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return JSON.stringify(r.result).slice(0, 300);
  };
  await send('Runtime.enable', {}); await send('Page.enable', {});

  // Seed: conf morta + libreria + player
  await ev(`
    localStorage.setItem('mh-remote-conf', JSON.stringify({base:'http://127.0.0.1:9', token:'d', user:1}));
    localStorage.setItem('mh-was-online','0');
    localStorage.setItem('mh-user','1');
    localStorage.setItem('mh-pref-onboarded','true');
    localStorage.setItem('mh-lib-cache:u1', ${JSON.stringify(JSON.stringify(lib))});
    'ok'`);
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
  for (let i = 0; i < 60; i++) { if (await ev('!!window.__app').catch(() => false)) break; await sleep(300); }
  await sleep(2500);

  // --- 1) Cambio brano: posizione del cuore nella PlayerBar stabile? ---
  // popLayout: l'elemento in uscita va absolute → se il cuore slitta, il
  // layout "respira" durante la dissolvenza.
  await ev(`(() => { const s = __app.getState(); s.play(s.library[0], s.library); return 'ok'; })()`);
  await sleep(600);
  const heartX = `(() => {
    const bar = [...document.querySelectorAll('button')].find(b => (b.title||'').includes('Mi piace') || (b.title||'').includes('preferiti'));
    return bar ? Math.round(bar.getBoundingClientRect().left) : -1;
  })()`;
  const x0 = await ev(heartX);
  await ev(`__app.getState().playAt(1); 'ok'`);
  await sleep(90);   // metà dissolvenza
  const x1 = await ev(heartX);
  await sleep(500);  // fine
  const x2 = await ev(heartX);
  console.log(`cambio brano — cuore.left: ${x0} → ${x1} → ${x2} ${x0 >= 0 && Math.abs(x1 - x0) <= 1 && Math.abs(x2 - x0) <= 1 ? 'STABILE' : 'SALTA'}`);

  // --- 2) Transizione schermate: durante l'uscita la vecchia deve esistere
  // ancora (mode=wait) e alla fine SOLO quella nuova resta montata ---
  await ev(`__app.getState().nav('library'); 'ok'`);
  await sleep(500);
  const during = await ev(`(() => { __app.getState().nav('search'); return document.querySelectorAll('.app-main [data-loading], .app-main > *').length; })()`);
  await sleep(120);
  const mid = await ev(`document.querySelector('.app-main h1, .app-main input, .app-main .loading-state') ? 'has-content' : 'empty'`);
  await sleep(600);
  const title = await ev(`__app.getState().screen`);
  console.log(`transizione schermata — durante:${mid} finale:${title} ${mid === 'has-content' && title === 'search' ? 'OK' : '?'}`);

  // --- 3) Pill nav mobile: un solo pill montato e posizionato sul tab ---
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await sleep(900);
  await ev(`__app.getState().nav('library'); 'ok'`);
  await sleep(600);
  const pill = await ev(`(() => {
    const pill = [...document.querySelectorAll('.app-sidebar button > span')].filter(e => getComputedStyle(e).position === 'absolute' && e.className.includes('inset-0'));
    const act = [...document.querySelectorAll('.app-sidebar [data-active="1"]')].filter(e => e.checkVisibility());
    if (pill.length !== 1 || act.length !== 1) return 'pill:' + pill.length + ' act:' + act.length;
    const p = pill[0].getBoundingClientRect(), a = act[0].getBoundingClientRect();
    return Math.abs(p.left - a.left) < 4 && Math.abs(p.width - a.width) < 4 ? 'pill:OK' : 'pill:DISALLINEATA ' + JSON.stringify([p.left, a.left]);
  })()`);
  console.log(`nav pill mobile — ${pill}`);

  // --- 4) Banner in-flusso: il workspace parte sotto il banner ---
  const ban = await ev(`(() => {
    const b = [...document.querySelectorAll('.app-shell > div')].find(e => String(e.className).includes('bg-amber-500'));
    const w = document.querySelector('.app-workspace');
    if (!b || !w) return 'assente';
    return b.getBoundingClientRect().bottom <= w.getBoundingClientRect().top + 1 ? 'in-flusso OK' : 'SOVRAPPOSTO';
  })()`);
  console.log(`banner — ${ban}`);

  // --- 5) CoverImg fade: una copertina caricata è opaca (non resta a 0) ---
  const covers = await ev(`(() => {
    const imgs = [...document.querySelectorAll('.track-row img, .poster-img img')].filter(i => i.complete && i.naturalWidth > 0);
    const transparent = imgs.filter(i => +getComputedStyle(i).opacity < 0.5).length;
    return 'caricate:' + imgs.length + ' opache<' + 0.5 + ':' + transparent;
  })()`);
  console.log(`copertine — ${covers}`);

  // --- 6) data-motion=off: le animazioni si spengono (pref accessibilità) ---
  await ev(`localStorage.setItem('mh-pref-motion', JSON.stringify('off')); location.reload(); 'ok'`);
  await sleep(2500);
  const motionOff = await ev(`(() => {
    const s = [...document.querySelectorAll('.skeleton, .loading-state')];
    return document.documentElement.dataset.motion === 'off' ? 'off-applicato' : 'off-MANCATO';
  })()`);
  console.log(`riduci animazioni — ${motionOff}`);
} finally {
  chrome.kill();
  srv.close();
}
