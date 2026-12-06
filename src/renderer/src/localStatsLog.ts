// Log d'ascolto locale a rotazione — la materia prima delle statistiche
// offline. Ogni gesto (listen/skip/like) passa dagli hook dello store e
// finisce qui in forma compatta, che sia online o no: quando il PC non
// risponde, le statistiche si aggregano da QUESTO log invece di sparire.
// FIFO cap 1200 voci (~120KB): copre mesi di ascolto tipico; le più vecchie
// escono e restano comunque sul PC (la storia completa è lì — questo log è
// la copertura per quando il PC non c'è). Mai usato per il gusto: quello
// vive in localAgg/pendingSync con le sue regole.
import type { ListenStats } from '../../shared/types';
import { trackBaseKey, listenClass } from '../../shared/taste';

export interface StatsLogEntry {
  k: 'l' | 's' | 'i';   // listen / skip / like (solo like positivi)
  a?: string;           // artista display
  t?: string;           // titolo display
  ts: number;           // timestamp del gesto
  ps?: number;          // secondi suonati (listen)
  ds?: number;          // durata nota (listen) — per listenClass
  vid?: string;         // videoId (per riascolto/copertina)
  th?: string;          // thumbnail
}

const CAP = 1200;

// ATTENZIONE: l'id utente va preso da myUserId() — 'mh-user' è un intero
// in chiaro (non JSON) e sui dispositivi pairati il profilo vive nella conf:
// leggerlo qui a mano romperebbe lo scoping multi-utente (regressione reale).
import { myUserId } from './remote';
function key(): string {
  return `mh-statslog:u${myUserId()}`;
}

export function statsLogRead(): StatsLogEntry[] {
  try { return JSON.parse(localStorage.getItem(key()) ?? '[]') as StatsLogEntry[]; } catch { return []; }
}

function statsLogWrite(entries: StatsLogEntry[]): void {
  try { localStorage.setItem(key(), JSON.stringify(entries.slice(-CAP))); } catch { /* storage pieno: statistiche non vitali */ }
}

export function statsLogAppend(e: Omit<StatsLogEntry, 'ts'> & { ts?: number }): void {
  const entries = statsLogRead();
  entries.push({ ...e, ts: e.ts ?? Date.now() });
  statsLogWrite(entries);
}

export function statsLogClear(): void {
  try { localStorage.removeItem(key()); } catch { /* noop */ }
}

// Aggregazione con la STESSA semantica di library.listenStatsWindow del PC:
// complete=1 / partial=0.5 (gli avvii non contano), minuti dai secondi
// suonati reali, brani uniti per chiave base, istogramma orario pesato sui
// minuti. La classificazione listen→complete/partial avviene QUI perché il
// log conserva il rapporto grezzo (playedS/durationS), come fa il PC.
export function aggregateStatsLog(
  entries: StatsLogEntry[],
  days: number,
  genreOf?: (baseKey: string) => string | undefined,
  end = Date.now(),
): ListenStats {
  const since = days > 0 ? end - days * 86_400_000 : 0;
  const out: ListenStats = {
    days, minutes: 0, plays: 0, completes: 0, skips: 0, likes: 0,
    topTracks: [], topArtists: [], topGenres: [], hourHist: new Array(24).fill(0),
    sinceTs: null, partial: true,
  };
  let first = Infinity;
  const tracks = new Map<string, { title: string; artist: string; videoId?: string; thumbnail?: string; count: number; sec: number }>();
  const artists = new Map<string, { count: number; sec: number }>();
  const genres = new Map<string, number>();
  for (const e of entries) {
    if (e.ts < since || e.ts > end + 1) continue;
    if (e.ts < first) first = e.ts;
    if (e.k === 's') { out.skips++; continue; }
    if (e.k === 'i') { out.likes++; continue; }
    const cls = listenClass(e.ps ?? 0, e.ds);
    if (!cls) continue;
    const w = cls === 'complete' ? 1 : 0.5;
    const sec = e.ps ?? 0;
    out.plays++;
    if (cls === 'complete') out.completes++;
    out.minutes += sec / 60;
    const h = new Date(e.ts).getHours();
    if (h >= 0 && h < 24) out.hourHist[h] += sec / 60;
    const artist = (e.a ?? '').trim();
    if (!artist) continue;
    const a = artists.get(artist) ?? { count: 0, sec: 0 };
    a.count += w; a.sec += sec;
    artists.set(artist, a);
    const bk = e.t ? trackBaseKey(artist, e.t) : '';
    const g = bk && genreOf ? genreOf(bk) : undefined;
    if (g) genres.set(g, (genres.get(g) ?? 0) + w);
    if (e.t) {
      const t = tracks.get(bk) ?? { title: e.t, artist, count: 0, sec: 0 };
      t.count += w; t.sec += sec;
      if (!t.videoId && e.vid) t.videoId = e.vid;
      if (!t.thumbnail && e.th) t.thumbnail = e.th;
      tracks.set(bk, t);
    }
  }
  out.topTracks = [...tracks.values()].sort((x, y) => y.count - x.count || y.sec - x.sec).slice(0, 10)
    .map((t) => ({ title: t.title, artist: t.artist, videoId: t.videoId, thumbnail: t.thumbnail, count: Math.round(t.count * 10) / 10, minutes: Math.round(t.sec / 60) }));
  out.topArtists = [...artists.entries()].sort((x, y) => y[1].count - x[1].count || y[1].sec - x[1].sec).slice(0, 8)
    .map(([artist, v]) => ({ artist, count: Math.round(v.count * 10) / 10, minutes: Math.round(v.sec / 60) }));
  out.topGenres = [...genres.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8)
    .map(([genre, count]) => ({ genre, count: Math.round(count * 10) / 10 }));
  out.minutes = Math.round(out.minutes);
  out.hourHist = out.hourHist.map((m) => Math.round(m));
  out.sinceTs = first === Infinity ? null : first;
  return out;
}

// Merge additivo di due viste aggregate: la snapshot del PC (storia completa
// fino all'ultimo contatto) + le voci del log successive allo snapshot. Ogni
// campo è sommabile per costruzione; sinceTs è il minimo. Il confronto col
// periodo precedente si perde (non componibile) — offline non lo mostriamo.
export function mergeStats(base: ListenStats, extra: ListenStats): ListenStats {
  const tracks = new Map<string, NonNullable<ListenStats['topTracks']>[number]>();
  for (const t of [...base.topTracks, ...extra.topTracks]) {
    const k = trackBaseKey(t.artist, t.title);
    const cur = tracks.get(k) ?? { ...t, count: 0, minutes: 0 };
    cur.count += t.count; cur.minutes += t.minutes;
    if (!cur.videoId && t.videoId) cur.videoId = t.videoId;
    if (!cur.thumbnail && t.thumbnail) cur.thumbnail = t.thumbnail;
    tracks.set(k, cur);
  }
  const artists = new Map<string, { artist: string; count: number; minutes: number }>();
  for (const a of [...base.topArtists, ...extra.topArtists]) {
    const cur = artists.get(a.artist) ?? { artist: a.artist, count: 0, minutes: 0 };
    cur.count += a.count; cur.minutes += a.minutes;
    artists.set(a.artist, cur);
  }
  const genres = new Map<string, number>();
  for (const g of [...base.topGenres, ...extra.topGenres]) genres.set(g.genre, (genres.get(g.genre) ?? 0) + g.count);
  const hourHist = base.hourHist.map((m, i) => m + (extra.hourHist[i] ?? 0));
  return {
    days: base.days,
    minutes: base.minutes + extra.minutes,
    plays: base.plays + extra.plays,
    completes: base.completes + extra.completes,
    skips: base.skips + extra.skips,
    likes: base.likes + extra.likes,
    topTracks: [...tracks.values()].sort((x, y) => y.count - x.count || y.minutes - x.minutes).slice(0, 10)
      .map((t) => ({ ...t, count: Math.round(t.count * 10) / 10 })),
    topArtists: [...artists.values()].sort((x, y) => y.count - x.count || y.minutes - x.minutes).slice(0, 8)
      .map((a) => ({ ...a, count: Math.round(a.count * 10) / 10 })),
    topGenres: [...genres.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8)
      .map(([genre, count]) => ({ genre, count: Math.round(count * 10) / 10 })),
    hourHist,
    sinceTs: base.sinceTs != null && extra.sinceTs != null ? Math.min(base.sinceTs, extra.sinceTs) : base.sinceTs ?? extra.sinceTs,
    partial: true,
  };
}
