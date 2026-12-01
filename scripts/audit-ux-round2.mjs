// Regressione round 2: contesto stazione al play di riga + apertura NowPlaying.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const profile = mkdtempSync(join(tmpdir(), 'mh-ux2-'));
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  libraryDir: join(profile, 'music'), remoteEnabled: false, autostart: false,
  autoUpdateTools: false, autoUpdateApp: false,
}));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const port = 9238;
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
  } catch { /* not ready */ }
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
  if (d.method === 'Runtime.exceptionThrown') errors.push((d.params.exceptionDetails.exception?.description || 'exc').slice(0, 200));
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

// TEST 1: play di una riga (radio=true) con stazione aperta → ctx della stazione aperta
const t1 = await ev(`(() => {
  const app = window.__app;
  app.getState().openStation({ kind: 'station', id: 'jazz' });
  const mk = (n) => ({ videoId: 'st' + n, title: 'S' + n, artist: 'A', source: 'ytmusic' });
  const q = [mk(1), mk(2)];
  app.getState().play(q[0], q, undefined, true); // come TrackRow radio in StationDetail
  const ctx1 = app.getState().player.stationCtx;
  // scenario 2: nessuna stazione aperta ma ctx precedente → conservato
  app.getState().openStation(null);
  app.getState().play(q[1], q, undefined, true);
  const ctx2 = app.getState().player.stationCtx;
  return { ctx1, ctx2 };
})()`);
check('play riga in stazione aperta → station: jazz', t1?.ctx1 === 'station:jazz', JSON.stringify(t1));
check('senza stazione aperta → ctx precedente conservato', t1?.ctx2 === 'station:jazz', JSON.stringify(t1));

// TEST 2: nessuna eccezione navigando le schermate dopo i fix
for (const scr of ['home', 'library', 'playlists', 'stations']) {
  await ev(`window.__app.getState().nav('${scr}')`);
  await sleep(700);
}
check('nessuna eccezione post-fix', errors.length === 0, errors.slice(0, 2).join('|'));

ws.close();
proc.kill();
process.exit(failures ? 1 : 0);
