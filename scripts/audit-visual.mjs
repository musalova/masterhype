// Audit GRAFICO: serve out/renderer, Chrome headless + CDP, stato offline
// realistico (conf morta + cache/gusti/code seeded), screenshot di OGNI
// schermata a viewport telefono (390×844) e desktop (1366×850).
// Per ogni vista: overflow orizzontale, immagini rotte, errori console.
// Output PNG in %TEMP%\mh-audit-shots — da ispezionare uno a uno.
import { createServer } from 'http';
import { readFile, mkdir, writeFile } from 'fs/promises';
import { join, extname } from 'path';
import { spawn } from 'child_process';

const ROOT = 'out/renderer';
const SHOTS = `${process.env.TEMP}\\mh-audit-shots`;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const srv = createServer(async (req, res) => {
  try {
    const p = join(ROOT, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
    const b = await readFile(p);
    res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream', 'access-control-allow-origin': '*' });
    res.end(b);
  } catch {
    const b = await readFile(join(ROOT, 'index.html'));
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(b);
  }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const PORT = srv.address().port;
await mkdir(SHOTS, { recursive: true });

const prof = `${process.env.TEMP}\\mh-visual-${Date.now()}`;
const chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
  `--remote-debugging-port=9234`, `--user-data-dir=${prof}`, '--no-first-run',
  '--headless=new', '--disable-web-security', '--disable-features=Translate',
  '--mute-audio', '--autoplay-policy=no-user-gesture-required', `http://127.0.0.1:${PORT}/`,
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stato offline realistico: PC morto ma telefono pieno di dati.
const vid = {
  rick: 'dQw4w9WgXcQ', gangnam: '9bZkp7q19f0', despacito: 'kJQP7kiw5Fk', shape: 'JGwWNGJdvx8',
  seeu: 'RgKAFK5djSk', uptown: 'OPf0YbXqDm0', bohem: 'fJ9rUzIMcZQ', spirit: 'hTWKbfoikeg',
  faded: '60ItHLz5WEA', imagine: 'YkgkThdzX-8', blank: 'e-ORhEE9VVg', waka: 'pRpeEdMmmQ0',
};
const tr = (id, v, title, artist, over = {}) => ({
  id, videoId: v, title, artist, filePath: `/lib/${id}.mp3`, addedAt: 0,
  playCount: 0, liked: false, durationS: 195 + (id * 17) % 140, genre: 'pop',
  thumbnail: `https://i.ytimg.com/vi/${v}/mqdefault.jpg`, ...over,
});
const lib = [
  tr(1, vid.rick, 'Never Gonna Give You Up', 'Rick Astley', { liked: true, playCount: 34 }),
  tr(2, vid.gangnam, 'Gangnam Style', 'PSY', { playCount: 12 }),
  tr(3, vid.despacito, 'Despacito', 'Luis Fonsi', { liked: true, playCount: 51, genre: 'latin' }),
  tr(4, vid.shape, 'Shape of You', 'Ed Sheeran', { playCount: 22 }),
  tr(5, vid.seeu, 'See You Again', 'Wiz Khalifa', { liked: true, playCount: 18 }),
  tr(6, vid.uptown, 'Uptown Funk', 'Mark Ronson', { playCount: 9 }),
  tr(7, vid.bohem, 'Bohemian Rhapsody', 'Queen', { liked: true, playCount: 61, genre: 'rock' }),
  tr(8, vid.spirit, 'Smells Like Teen Spirit', 'Nirvana', { playCount: 15, genre: 'rock' }),
  tr(9, vid.faded, 'Faded', 'Alan Walker', { playCount: 7, genre: 'electronic' }),
  tr(10, vid.imagine, 'Imagine', 'John Lennon', { liked: true, playCount: 27, genre: 'rock' }),
  tr(11, vid.blank, 'Blank Space', 'Taylor Swift', { playCount: 11 }),
  tr(12, vid.waka, 'Waka Waka', 'Shakira', { playCount: 5, genre: 'latin' }),
];
const ref = (t) => ({ videoId: t.videoId, title: t.title, artist: t.artist, durationS: t.durationS, thumbnail: t.thumbnail, source: 'ytmusic' });
const now = Date.now();

const SEED = `
localStorage.clear();
localStorage.setItem('mh-remote-conf', JSON.stringify({base:'http://127.0.0.1:9', token:'dead', user:1}));
localStorage.setItem('mh-was-online','0');
localStorage.setItem('mh-user','1');
localStorage.setItem('mh-pref-onboarded','true');
localStorage.setItem('mh-device-volume','0.6');
localStorage.setItem('mh-lib-cache:u1', ${JSON.stringify(JSON.stringify(lib))});
localStorage.setItem('mh-pl-cache:u1', ${JSON.stringify(JSON.stringify([
  { id: 5, name: 'Estate', kind: 'lista', createdAt: now - 86400000 * 40, tracks: [lib[0], lib[2], lib[4]] },
  { id: 6, name: 'Rock forever', kind: 'lista', createdAt: now - 86400000 * 90, tracks: [lib[6], lib[7], lib[9]] },
]))});
localStorage.setItem('mh-taste-cache:u1:artist', ${JSON.stringify(JSON.stringify([
  { kind: 'artist', value: 'rick astley', weight: 9.5 }, { kind: 'artist', value: 'queen', weight: 8.2 },
  { kind: 'artist', value: 'luis fonsi', weight: 5.1 }, { kind: 'artist', value: 'nirvana', weight: 3.4 },
]))});
localStorage.setItem('mh-taste-cache:u1:genre', ${JSON.stringify(JSON.stringify([
  { kind: 'genre', value: 'pop', weight: 12 }, { kind: 'genre', value: 'rock', weight: 7 }, { kind: 'genre', value: 'latin', weight: 4 },
]))});
localStorage.setItem('mh-pending-events:u1', ${JSON.stringify(JSON.stringify([
  { artist: 'PSY', title: 'Gangnam Style', videoId: vid.gangnam, type: 'play', ts: now - 3600_000 },
  { artist: 'PSY', title: 'Gangnam Style', videoId: vid.gangnam, type: 'play', ts: now - 3500_000 },
  { artist: 'Shakira', title: 'Waka Waka', videoId: vid.waka, type: 'skip', ts: now - 3400_000 },
]))});
localStorage.setItem('mh-pending-likes:u1', ${JSON.stringify(JSON.stringify([
  { videoId: 'ZZZ111', liked: true, t: { videoId: 'ZZZ111', title: 'Brano amato offline', artist: 'Artista X', thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg' }, ts: now - 3200_000 },
]))});
localStorage.setItem('mh-pending-pl:u1', ${JSON.stringify(JSON.stringify([
  { op: 'create', args: ['Dal telefono', 'lista', -7], ts: now - 3000_000 },
  { op: 'addRef', args: [-7, { videoId: vid.faded, title: 'Faded', artist: 'Alan Walker', durationS: 212, thumbnail: 'https://i.ytimg.com/vi/60ItHLz5WEA/mqdefault.jpg' }], ts: now - 2999_000 },
  { op: 'libRemove', args: [12], ts: now - 2500_000 },
]))});
localStorage.setItem('mh-neg-cache:u1', ${JSON.stringify(JSON.stringify({ at: now - 7200_000, keys: ['nirvana|smells like teen spirit'] }))});
localStorage.setItem('mh-home-cache:u1', ${JSON.stringify(JSON.stringify({ sugg: [ref(lib[0]), ref(lib[3]), ref(lib[5]), ref(lib[8])].map((t) => ({ ...t, score: 1, reason: 'perché ascolti Rick Astley', sources: ['taste'] })), charts: [ref(lib[1]), ref(lib[3]), ref(lib[10]), ref(lib[11]), ref(lib[5]), ref(lib[9])], at: now - 60_000 }))});
'seeded'`;

try {
  let pages;
  for (let i = 0; i < 20 && !pages; i++) {
    await sleep(500);
    try { pages = await (await fetch('http://127.0.0.1:9234/json')).json(); } catch {}
  }
  const page = pages?.find((p) => p.type === 'page' && p.url.includes(String(PORT)));
  if (!page) { console.log('FAIL: chrome page'); process.exit(1); }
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
    return JSON.stringify(r.result).slice(0, 400);
  };
  const errors = [];
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Log.entryAdded' && ['error', 'warning'].includes(d.params?.entry?.level)) errors.push(`${d.params.entry.level}: ${String(d.params.entry.text).slice(0, 160)}`);
    if (d.method === 'Runtime.exceptionThrown') errors.push('exc: ' + String(d.params?.exceptionDetails?.exception?.description || d.params?.exceptionDetails?.text).slice(0, 160));
  });
  await send('Runtime.enable', {}); await send('Page.enable', {}); await send('Log.enable', {});

  // ---- seed + reload ----
  await ev(SEED);
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
  for (let i = 0; i < 60; i++) { if (await ev('!!window.__app').catch(() => false)) break; await sleep(300); }
  await sleep(2500);

  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(SHOTS, `${name}.png`);
    await writeFile(file, Buffer.from(r.result.data, 'base64'));
    return file;
  };
  const probe = async (name) => {
    const m = await ev(`JSON.stringify((() => {
      const imgs = [...document.images];
      const broken = imgs.filter(i => i.complete && i.naturalWidth === 0).length;
      const pending = imgs.filter(i => !i.complete).length;
      const oob = [...document.querySelectorAll('*')].filter(e => { const r = e.getBoundingClientRect(); return r.right > innerWidth + 2 || r.left < -2; }).slice(0, 4).map(e => e.tagName + '.' + String(e.className).slice(0, 50));
      // Solo elementi visibili: la sidebar desktop resta nel DOM anche su mobile
      const navOn = [...document.querySelectorAll('.app-sidebar [data-active="1"]')].filter((e) => e.checkVisibility()).length;
      const banner = [...document.querySelectorAll('.app-shell > div')].find(e => String(e.className).includes('bg-amber-500'));
      const ws = document.querySelector('.app-workspace');
      const bannerOver = banner && ws ? Math.round(banner.getBoundingClientRect().bottom - ws.getBoundingClientRect().top) : 0;
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, ovx: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2, imgs: imgs.length, broken, pending, navOn, bannerOver, oob };
    })())`);
    console.log(`  ${name}: ${m}`);
    return shot(name);
  };

  const screens = ['home', 'stations', 'search', 'library', 'playlists', 'cd', 'trends', 'assistant', 'downloads', 'settings'];
  const pass = async (label, w, h, mobile) => {
    console.log(`\n===== ${label} ${w}x${h} =====`);
    // Reload: stato React pulito tra i pass (NowPlaying/sheet aperti nel pass
    // precedente resterebbero montati e coprirebbero le schermate successive)
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    for (let i = 0; i < 40; i++) { if (await ev('!!window.__app').catch(() => false)) break; await sleep(300); }
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 3 : 1, mobile });
    await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
    await sleep(2200);
    await ev(`__app.getState().nav('home'); 'ok'`);
    await sleep(400);
    // Player in azione: copre PlayerBar/NowPlaying in ogni schermata
    await ev(`(() => { const s = __app.getState(); const t = s.library[0]; if (t && !s.player.current) s.play(t, s.library); return 'ok'; })()`);
    await sleep(300);
    for (const s of screens) {
      await ev(`__app.getState().nav('${s}'); 'ok'`);
      await sleep(900);
      await probe(`${label}-${s}`);
    }
    // Vista brano espansa (NowPlaying): desktop = bottone PlayerBar
    // ("Video e testo…"), mobile = tap sulla zona titolo (role=button).
    // Chiusura via Esc — NowPlaying ha il listener su window.
    await ev(mobile
      ? `[...document.querySelectorAll('.app-main [role="button"], .app-shell [role="button"]')].find(b => b.className.includes('min-w-0'))?.click(); 'ok'`
      : `[...document.querySelectorAll('button')].find(b => (b.title||'').includes('Video e testo'))?.click(); 'ok'`);
    await sleep(1100);
    await probe(`${label}-nowplaying`);
    await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 'ok'`);
    await sleep(400);
    // Pannello coda (se presente su questo viewport)
    await ev(`[...document.querySelectorAll('button')].find(b => (b.title||'').includes('coda') || (b.title||'').includes('Coda'))?.click(); 'ok'`);
    await sleep(500);
    await probe(`${label}-queuepanel`);
  };

  await pass('phone', 390, 844, true);
  await pass('desktop', 1366, 850, false);

  console.log('\n===== console/log =====');
  const uniq = [...new Set(errors)];
  console.log(uniq.length ? uniq.slice(0, 30).join('\n') : '(pulito)');
  console.log(`\nScreenshot in ${SHOTS}`);
} finally {
  chrome.kill();
  srv.close();
}
