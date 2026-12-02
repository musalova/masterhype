// Ponte telefono→PC per la masterizzazione: i brani scaricati SUL TELEFONO
// mentre il PC era spento (o mai scaricati sul PC) risalgono come file alla
// riconnessione. Senza questo passaggio la musica raccolta dal telefono —
// il dispositivo d'ascolto principale — restava strutturalmente esclusa dai
// CD: il blob viveva solo in IndexedDB e l'unica via era riscaricare tutto
// da YouTube sul PC (banda doppia, versione potenzialmente diversa).
//
// Come: per ogni blob con id sintetico (<0) e videoId assente dalla libreria
// del PC, POST /api/upload?vid=… — il server importa il file in libreria
// riscrivendo il video_id su quello YouTube reale (dedup nativo, stream
// fallback, like remoti convertiti). Poi phoneMigrateId aggancia la copia
// locale all'id reale: il badge "sul telefono" segue la riga di libreria.
//
// Quando: solo in LAN (mai via Tailscale — la banda mobile costa), al resync
// e dopo ogni downloadToPhone riuscito. Il registro 'synced' evita i loop di
// resurrezione: una traccia eliminata sul PC NON risale più (l'utente l'ha
// rimossa apposta) — a meno di un nuovo download, che è intento fresco.

import { isOnline, isRemote, hasRemoteConf, remoteBase, remoteToken, myUserId, remoteViaTailscale, serverHasCap } from './remote';
import { phoneIndex, phoneGet, phoneMigrateId } from './phoneLocal';
import type { LibraryTrack } from '../../shared/types';

const SYNCED_KEY = () => `mh-copies-synced:u${myUserId()}`;
const RUN_CAP = 40;         // per giro: un mese di collezione non monopolizza il resync
const CONTINUE_MS = 15_000; // catena di fondo: il resto sale poco dopo

function readSynced(): Set<string> {
  try {
    const a = JSON.parse(localStorage.getItem(SYNCED_KEY()) ?? '[]') as unknown;
    return new Set(Array.isArray(a) ? (a as string[]) : []);
  } catch { return new Set(); }
}
function writeSynced(s: Set<string>): void {
  try { localStorage.setItem(SYNCED_KEY(), JSON.stringify([...s].slice(-2000))); } catch { /* quota */ }
}
// Un download fresco è intento fresco: anche se il vid era già salito in
// passato, la nuova copia può risalire (magari nel frattempo il file sul PC
// è stato cancellato). Chiamato da downloadToPhone.
export function unmarkPhoneCopySynced(videoId?: string): void {
  if (!videoId) return;
  const s = readSynced();
  if (s.delete(videoId)) writeSynced(s);
}

// Estensione dal contenuto, non dal blob.type (che dipende dalla cortesia
// dell'header del server): i player e ffmpeg leggono il container reale, un
// nome sbagliato inquinerebbe la libreria. Fallback mp3 (copia venuta dal PC).
async function sniffExt(blob: Blob): Promise<string> {
  try {
    const buf = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const ascii = (off: number, len: number) => String.fromCharCode(...buf.slice(off, off + len));
    if (ascii(0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return '.mp3';
    if (ascii(4, 4) === 'ftyp') return '.m4a';
    if (ascii(0, 4) === 'OggS') return '.ogg';
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return '.webm';
    if (ascii(0, 4) === 'fLaC') return '.flac';
    if (ascii(0, 4) === 'RIFF') return '.wav';
  } catch { /* */ }
  return '.mp3';
}

// eslint-disable-next-line no-control-regex -- i caratteri di controllo sono proprio ciò che va tolto
const sanName = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);

let syncing = false;

export async function syncPhoneCopies(): Promise<void> {
  if (syncing) return;
  if (!isRemote() || !hasRemoteConf() || !isOnline()) return;
  // Via Tailscale/4G le copie NON salgono: la banda mobile costa e il caso
  // d'uso (masterizzare) è comunque domestico. Al rientro in LAN il failover
  // riporta il base su indirizzo locale e il giro parte.
  if (remoteViaTailscale()) return;
  // PC pre-update: ignora ?vid e importerebbe la copia come 'local:' anonimo
  // (doppione senza identità). Meglio aspettare l'aggiornamento del PC.
  if (!serverHasCap('phoneCopyUpload')) return;
  syncing = true;
  try {
    const { useApp } = await import('./store');
    const ix = phoneIndex();
    const lib = useApp.getState().library;
    const onPc = new Set(lib.filter((x) => !x.phoneOnly && x.videoId).map((x) => x.videoId));
    const synced = readSynced();
    const candidates = Object.values(ix).filter((m: LibraryTrack) =>
      m.id < 0 && m.videoId && !onPc.has(m.videoId) && !synced.has(m.videoId));
    if (!candidates.length) return;

    let consecutiveFails = 0;
    const migrated: [number, number][] = [];
    for (const meta of candidates.slice(0, RUN_CAP)) {
      if (!isOnline()) break; // PC caduto a metà giro: il resto al prossimo
      if (consecutiveFails >= 3) break;
      const e = await phoneGet(meta.id).catch(() => undefined);
      if (!e?.blob) { synced.add(meta.videoId!); continue; } // fantasma nell'indice: non ritentare per sempre
      const ext = await sniffExt(e.blob);
      const name = `${sanName(`${meta.artist} - ${meta.title}`)}${ext}`;
      const q = new URLSearchParams({
        name, vid: meta.videoId!, t: meta.title ?? '', a: meta.artist ?? '',
        ...(meta.durationS ? { dur: String(Math.round(meta.durationS)) } : {}),
      });
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 60_000);
      try {
        const res = await fetch(`${remoteBase()}/api/upload?${q}`, {
          method: 'POST', body: e.blob, signal: ac.signal,
          headers: { 'Content-Type': 'application/octet-stream', 'X-MH-Token': remoteToken(), 'X-MH-User': String(myUserId()) },
        });
        const j = (await res.json().catch(() => ({}))) as { r?: { id?: number; created?: boolean } };
        if (res.ok && j.r?.id) {
          migrated.push([meta.id, j.r.id]);
          synced.add(meta.videoId!);
          consecutiveFails = 0;
        } else if (res.status === 409) {
          continue; // upload omonimo in volo: al prossimo giro
        } else {
          consecutiveFails++;
        }
      } catch {
        consecutiveFails++;
        if (!isOnline()) break;
      } finally {
        clearTimeout(timer);
      }
      writeSynced(synced);
      await new Promise((r) => setTimeout(r, 300)); // respiro: la UI resta fluida
    }
    writeSynced(synced);

    // Aggancia le copie locali agli id reali e ricarica: le righe phoneOnly
    // si fondono nella libreria del PC (e diventano masterizzabili).
    for (const [from, to] of migrated) await phoneMigrateId(from, to).catch(() => false);
    if (migrated.length) {
      await useApp.getState().phoneInit().catch(() => {});
      await useApp.getState().loadLibrary().catch(() => {});
      useApp.getState().toast(
        `${migrated.length} ${migrated.length === 1 ? 'brano copiato' : 'brani copiati'} sul PC — ora ${migrated.length === 1 ? 'è' : 'sono'} masterizzabili`, 'ok');
    }
    // Coda lunga (oltre cap): continua in sordina finché le condizioni reggono.
    if (candidates.length > RUN_CAP) {
      setTimeout(() => { void syncPhoneCopies().catch(() => {}); }, CONTINUE_MS);
    }
  } catch { /* il giro è best-effort: al prossimo resync */ } finally {
    syncing = false;
  }
}
