// Regressione runtime dei fix UX (profilo isolato temporaneo):
// 1. dislike del brano in riproduzione = avanzamento di UN brano, non due
// 2. drag&drop coda: spostamenti multi-posizione corretti (tracciamento per identità)
// 3. Search vergine: niente empty state "Cerca la tua musica" sotto Sfoglia
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const profile = mkdtempSync(join(tmpdir(), 'mh-uxaudit-'));
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  libraryDir: join(profile, 'music'), remoteEnabled: false, autostart: false,
  autoUpdateTools: false, autoUpdateApp: false,
}));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const port = 9237;
const proc = spawn(join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), [
  join(root, 'out', 'main', 'index.js'), `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
], { env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let page;
for (let i = 0; i < 20; i++) {
  await sleep(1000);
  try {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    page = pages.find((p) => p.type === 'page');
    if (page) break;
  } catch { /* non pronto */ }
}
if (!page) { console.log('NO PAGE'); proc.kill(); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res) => (ws.onopen = res));
let id = 0;
const pend = new Map();
const errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); }
  if (d.method === 'Runtime.exceptionThrown') errors.push((d.params.exceptionDetails.exception?.description || 'exc').slice(0, 160));
};
const send = (method, params) => new Promise((res) => {
  const i = ++id; pend.set(i, res);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (e) => {
  const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  const v = r.result?.result;
  if (v && v.value !== undefined) return v.value;
  if (r.result?.exceptionDetails) return 'ERR: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return undefined;
};
await send('Runtime.enable', {});
await sleep(4000);
let failures = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) failures++; };

// TEST 1: dislike = singolo avanzamento (la logica del bottone ora è SOLO dislike)
const t1 = await ev(`(() => {
  const app = window.__app;
  if (!app) return null;
  const mk = (n) => ({ videoId: 'test' + n, title: 'Brano' + n, artist: 'Artista', source: 'ytmusic' });
  const q = [mk(1), mk(2), mk(3), mk(4)];
  app.getState().play(q[0], q, 0);
  app.getState().dislike(q[0]);
  return { cur: app.getState().player.current?.title, len: app.getState().player.queue.length };
})()`);
check('dislike avanza di UN brano (Brano2)', t1?.cur === 'Brano2' && t1?.len === 3, JSON.stringify(t1));

// TEST 2: drag coda per identità — replay della NUOVA logica di QueuePanel
const t2 = await ev(`(() => {
  const app = window.__app;
  const mk = (n) => ({ videoId: 'qd' + n, title: 'Q' + n, artist: 'A', source: 'ytmusic' });
  const q = [mk(1), mk(2), mk(3), mk(4), mk(5)];
  app.getState().play(q[0], q, 0);
  const dragItem = q[2]; // Q3, tracciato per identità
  const step = (ord) => {
    const player = app.getState().player;
    const to = ord.indexOf(dragItem);
    const from = player.queue.indexOf(dragItem);
    if (to >= 0 && from >= 0 && from !== to) app.getState().moveQueue(from, to);
  };
  step([q[0], q[1], q[3], q[2], q[4]]);
  step([q[0], q[1], q[3], q[4], q[2]]);
  return app.getState().player.queue.map((t) => t.title).join(',');
})()`);
check('drag multi-posizione arriva in fondo (Q1,Q2,Q4,Q5,Q3)', t2 === 'Q1,Q2,Q4,Q5,Q3', t2);

// TEST 3: Search vergine — niente empty state duplicato
await ev(`window.__app.getState().nav('search')`);
await sleep(1500);
const t3 = await ev(`(() => {
  const t = document.body.innerText;
  return { emptyCerca: t.includes('Cerca la tua musica'), sfoglia: t.includes('Sfoglia tutto') };
})()`);
check('Search vergine: Sfoglia senza empty duplicato', t3?.sfoglia === true && t3?.emptyCerca === false, JSON.stringify(t3));

// TEST 4: nessun errore console navigando tutte le schermate
for (const scr of ['home', 'search', 'library', 'playlists', 'stations', 'cd', 'downloads', 'assistant', 'settings']) {
  await ev(`window.__app.getState().nav('${scr}')`);
  await sleep(900);
}
check('navigazione schermate senza eccezioni', errors.length === 0, errors.slice(0, 3).join(' | '));

ws.close();
proc.kill();
process.exit(failures ? 1 : 0);
