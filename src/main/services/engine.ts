// Motore dei gusti — segnali "di seconda generazione" oltre al semplice
// play/like/skip:
//   • completamento: quanto del brano è stato davvero ascoltato (0..1)
//   • contesto: ora del giorno / giorno della settimana degli ascolti
//   • co-occorrenza: artisti ascoltati nella stessa sessione si rafforzano
//   • affinità per brano: saldo pesato con decadimento (play/complete/skip/hide)
//   • esplorazione ε: quota di artisti fuori dal profilo per non chiudere la bolla
//   • cold start: onboarding "scegli gli artisti che ami" → semina il profilo
//   • uso funzioni: quali schermate/azioni vengono davvero usate (solo locale)
// Tutto per utente (`u`), tutto in SQLite, niente esce dal PC.

import { getDb } from '../db';
import { bumpTaste, tasteProfile } from './library';
import { normText, LISTEN_COMPLETE_WEIGHT, listenClass, junkArtist, SEED_WEIGHT, AFFINITY_WEIGHT, AFFINITY_HALF_LIFE_DAYS, trackBaseKey, decayedWeight, isPlaceholderArtist } from '../../shared/taste';
import { charts } from './ytmusic';
import { mapLimit } from './util';
import { deezerChart, deezerArtistTop, itunesArtistGenre } from './sources';
import { getSettings } from '../settings';
import type { OnboardArtist } from '../../shared/types';

const SESSION_MS = 30 * 60_000; // due play entro 30' = stessa sessione

// Normalizzatore artisti = shared/taste.normText (unica fonte: stessa funzione
// usata dal renderer — parità strutturale, non più copia a mano).
export const normArtist = normText;

// ---- Contesto + co-occorrenza: chiamati da library.recordEvent ----

// Arricchisce l'ultimo evento inserito con ora/giorno e, se è un play,
// aggiorna la co-occorrenza con il play precedente della stessa sessione.
// Ora/giorno/finestra si calcolano sul ts DELL'EVENTO, non su quello della
// scrittura: un ascolto drenato dal telefono dopo una settimana ha l'ora e la
// sessione REALI (il play accoppiato è nello stesso batch con lo stesso ts
// relativo — la finestra li trova, ma non inventa coppie tra giorni diversi).
export function enrichEvent(eventId: number | bigint, type: string, artist: string | null, u: number): void {
  try {
    const db = getDb();
    const row = db.prepare('SELECT ts FROM events WHERE id=?').get(eventId) as { ts: number } | undefined;
    // Riga sparita = play annullato da uno skip prima che questo enrich
    // (asincrono) girasse: senza il ritorno anticipato il fallback a now
    // creava una co-occorrenza FANTASMA per un evento che non esiste più.
    if (!row) return;
    const ts = row.ts;
    const d = new Date(ts);
    db.prepare('UPDATE events SET hour=?, dow=? WHERE id=?').run(d.getHours(), d.getDay(), eventId);
    if (type !== 'play' || !artist) return;
    const prev = db.prepare(
      `SELECT artist FROM events WHERE user_id=? AND type='play' AND id<>? AND ts BETWEEN ? AND ? AND artist IS NOT NULL
       ORDER BY ts DESC LIMIT 1`).get(u, eventId, ts - SESSION_MS, ts) as { artist: string } | undefined;
    if (!prev) return;
    // Coppie col placeholder ('sconosciuto'…): insegnano un legame verso un
    // non-artista — rumore puro per i suggerimenti. Il brano successivo si
    // accoppierà col precedente reale alla prossima occasione (approssimazione
    // accettata: la catena A→X→B perde la coppia A-B, non si inventa nulla).
    if (isPlaceholderArtist(artist) || isPlaceholderArtist(prev.artist)) return;
    const a = normArtist(prev.artist), b = normArtist(artist);
    if (!a || !b || a === b) return;
    const [x, y] = a < b ? [a, b] : [b, a];
    db.prepare(`INSERT INTO artist_cooc (user_id,a,b,n,ts) VALUES (?,?,?,1,?)
      ON CONFLICT(user_id,a,b) DO UPDATE SET n=n+1, ts=excluded.ts`).run(u, x, y, Date.now());
  } catch { /* segnali accessori: mai rompere il flusso */ }
}

// ---- Completamento: quanto del brano è stato ascoltato davvero ----

export interface ListenReport {
  trackId?: number; videoId?: string; artist: string; title?: string; thumbnail?: string;
  playedS: number; durationS?: number; ts?: number; eid?: string;
}

// Regola: ≥85% (o ≥4 min se la durata è ignota) = 'complete' (+1.2 sull'artista, come un mezzo like).
// 25-85% = 'partial' (registrato, peso 0: informa l'affinità del brano).
// <25% con meno di 30s = già coperto dallo 'skip' del renderer: qui si ignora.
export function recordListen(r: ListenReport, u: number): void {
  const dur = r.durationS && r.durationS > 0 ? r.durationS : undefined;
  const type = listenClass(r.playedS, dur);
  if (!type) return;
  const db = getDb();
  // ts originale del completamento (drain dal telefono): il decadimento e il
  // contesto si ancorano a quando è avvenuto l'ascolto, non a quando il PC
  // lo ha ricevuto. Stessa sanificazione di library.recordEvent.
  const now = Date.now();
  const ts = r.ts && Number.isFinite(r.ts) && r.ts > 0
    ? Math.min(now, Math.max(now - 400 * 86_400_000, Math.round(r.ts)))
    : now;
  // Dedup at-least-once come recordEvent: un completamento riconsegnato non
  // pesa due volte (né in affinità né nel +1.2 del gusto).
  if (r.eid && db.prepare('SELECT 1 FROM events WHERE user_id=? AND eid=? LIMIT 1').get(u, r.eid)) return;
  const keyId = r.videoId ?? (r.trackId != null && r.trackId > 0 ? `#${r.trackId}` : null);
  if (!r.eid && keyId != null && db.prepare(
    `SELECT 1 FROM events WHERE user_id=? AND type=? AND ts=? AND COALESCE(video_id, '#' || track_id) = ? LIMIT 1`)
    .get(u, type, ts, keyId)) return;
  const res = db.prepare(
    `INSERT INTO events (track_id, artist, type, title, video_id, thumbnail, ts, user_id, played_s, duration_s, eid)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(r.trackId ?? null, r.artist, type, r.title ?? null, r.videoId ?? null, r.thumbnail ?? null, ts, u,
      Math.round(r.playedS), dur ?? null, r.eid ?? null);
  enrichEvent(res.lastInsertRowid, type, r.artist, u);
  // Come recordEvent: il completamento drenato dal telefono entra col valore
  // decaduto alla data dell'ascolto, non ringiovanito al giorno del drain.
  // Artisti placeholder: stessa esclusione di applyArtistSignal — il +1.2 di
  // un ascolto completo non deve gonfiare un non-artista.
  if (type === 'complete' && !isPlaceholderArtist(r.artist)) bumpTaste('artist', r.artist, decayedWeight(LISTEN_COMPLETE_WEIGHT, ts), u);
}

// ---- Contesto orario: cosa ascolti di solito a quest'ora ----

// Ritorna artista → boost (0..1) per la fascia oraria corrente (±2h, stesso
// tipo di giorno feriale/festivo). Serve per ordinare la "stazione per te".
export function contextBoosts(u: number, now = new Date()): Map<string, number> {
  const out = new Map<string, number>();
  try {
    const h = now.getHours();
    const weekend = now.getDay() === 0 || now.getDay() === 6;
    const rows = getDb().prepare(
      `SELECT artist, COUNT(*) n FROM events
       WHERE user_id=? AND type IN ('play','complete') AND artist IS NOT NULL AND hour IS NOT NULL
         AND ((hour - ? + 24) % 24 <= 2 OR (? - hour + 24) % 24 <= 2)
         AND (CASE WHEN dow IN (0,6) THEN 1 ELSE 0 END) = ?
         AND ts > ?
       GROUP BY artist ORDER BY n DESC LIMIT 30`)
      .all(u, h, h, weekend ? 1 : 0, Date.now() - 120 * 86_400_000) as { artist: string; n: number }[];
    const max = rows[0]?.n ?? 0;
    if (max < 2) return out; // troppo pochi dati: nessun bias
    for (const r of rows) out.set(normArtist(r.artist), r.n / max);
  } catch { /* colonne assenti su DB vecchissimo */ }
  return out;
}

// ---- Co-occorrenza: artisti che ascolti insieme ----

// Chiave norm → nome artista reale (la forma più recente negli eventi, poi la
// libreria): artist_cooc/taste_profile memorizzano la forma normalizzata, ma
// alle API esterne (Deezer/Last.fm) serve il nome vero — "ac/dc" risolve,
// "acdc" può fallire o trovare omonimi.
export function artistRawNames(u: number): Map<string, string> {
  const m = new Map<string, string>();
  const put = (artist: string | null | undefined) => {
    if (!artist) return;
    const k = normArtist(artist);
    if (k && !m.has(k)) m.set(k, artist);
  };
  try {
    for (const r of getDb().prepare(
      `SELECT artist, MAX(ts) AS ts FROM events WHERE user_id=? AND artist IS NOT NULL GROUP BY artist ORDER BY ts DESC`)
      .all(u) as { artist: string }[]) put(r.artist);
    for (const r of getDb().prepare('SELECT DISTINCT artist FROM tracks WHERE deleted_at IS NULL AND artist IS NOT NULL')
      .all() as { artist: string }[]) put(r.artist);
  } catch { /* */ }
  return m;
}

// ---- Export per il telefono: stessa verità del PC, non una ricostruzione ----

// Coppie co-ascolto (chiavi norm, come artist_cooc) ordinate per forza: il
// telefono le cacha e le fonde con le coppie del log pendente — la "stazione
// per te" offline espande con la storia reale, non solo col periodo offline.
export function exportCooc(u: number, limit = 400): [string, string, number][] {
  try {
    return (getDb().prepare(
      `SELECT a, b, n FROM artist_cooc WHERE user_id=? ORDER BY n DESC LIMIT ?`)
      .all(u, limit) as { a: string; b: string; n: number }[])
      .map((r) => [r.a, r.b, r.n]);
  } catch { return []; }
}

// Griglia oraria grezza [artistaNorm, ora, weekend(0/1), conteggio] su 120gg —
// la stessa base della query contextBoosts. Il telefono applica il filtro
// ±2h/feriale-festivo al momento della lettura: boostare "ora" col contesto
// di quando la cache è stata scaricata sarebbe il bug del drain al contrario.
export function exportContextGrid(u: number): [string, number, number, number][] {
  try {
    return (getDb().prepare(
      `SELECT artist, hour, (CASE WHEN dow IN (0,6) THEN 1 ELSE 0 END) AS we, COUNT(*) AS n
       FROM events
       WHERE user_id=? AND type IN ('play','complete') AND artist IS NOT NULL AND hour IS NOT NULL
         AND ts > ?
       GROUP BY artist, hour, we`)
      .all(u, Date.now() - 120 * 86_400_000) as { artist: string; hour: number; we: number; n: number }[])
      .map((r) => [normArtist(r.artist), r.hour, r.we, r.n]);
  } catch { return []; }
}

export function cooccurring(u: number, artist: string, limit = 6): string[] {
  const a = normArtist(artist);
  if (!a) return [];
  try {
    const rows = getDb().prepare(
      `SELECT CASE WHEN a=? THEN b ELSE a END AS other, n FROM artist_cooc
       WHERE user_id=? AND (a=? OR b=?) ORDER BY n DESC, ts DESC LIMIT ?`).all(a, u, a, a, limit) as { other: string }[];
    return rows.map((r) => r.other);
  } catch { return []; }
}

// ---- Affinità per brano: saldo con decadimento ----

// key "artista|titolo-BASE" (trackBaseKey condivisa) → punteggio. Positivo =
// brano che ami, negativo = che salti. Usato per ordinare preferiti/top e per
// l'assistente. Pesi e half-life: shared/taste (AFFINITY_WEIGHT — stessa
// tabella del telefono). Chiave base: "Song" e "Song (Remastered)" sono lo
// stesso amore — la chiave esatta spezzava il saldo tra versioni.
export function trackAffinity(u: number): Map<string, number> {
  const out = new Map<string, number>();
  try {
    const rows = getDb().prepare(
      `SELECT artist, title, type, ts FROM events
       WHERE user_id=? AND title IS NOT NULL AND artist IS NOT NULL AND ts > ?`)
      .all(u, Date.now() - 365 * 86_400_000) as { artist: string; title: string; type: string; ts: number }[];
    const now = Date.now();
    for (const r of rows) {
      const w = AFFINITY_WEIGHT[r.type];
      if (!w) continue;
      const days = (now - r.ts) / 86_400_000;
      const k = trackBaseKey(r.artist, r.title);
      out.set(k, (out.get(k) ?? 0) + w * Math.pow(0.5, days / AFFINITY_HALF_LIFE_DAYS));
    }
  } catch { /* */ }
  return out;
}

// ---- Esplorazione: artisti fuori dal profilo ma vicini ai suoi generi ----

// Ritorna il set di artisti "noti" (peso > 0) per capire cosa è esplorazione.
export function knownArtists(u: number): Set<string> {
  return new Set(tasteProfile(u, 'artist').filter((r) => r.weight > 0).map((r) => r.value));
}

// ---- Cold start: onboarding ----

// Artisti proposti al primo avvio: dalle classifiche (YT Music + Deezer) del
// paese, dedup, con thumbnail. Il profilo nuovo sceglie quelli che ama.
export async function onboardArtists(): Promise<OnboardArtist[]> {
  const [yt, dz] = await Promise.all([
    charts(getSettings().country).catch(() => []),
    deezerChart().catch(() => [] as { title: string; artist: string; cover?: string }[]),
  ]);
  const seen = new Map<string, OnboardArtist>();
  for (const t of yt) {
    const k = normArtist(t.artist);
    if (k && !seen.has(k)) seen.set(k, { name: t.artist, thumbnail: t.thumbnail });
  }
  for (const t of dz) {
    const k = normArtist(t.artist);
    if (k && !seen.has(k)) seen.set(k, { name: t.artist, thumbnail: t.cover });
  }
  // Classici sempre presenti (l'onboarding non deve essere solo "chart di oggi")
  const curated = new Set<string>();
  for (const name of ['Vasco Rossi', 'Ligabue', 'Coldplay', 'Queen', 'Eminem', 'Tiziano Ferro', 'Pink Floyd', 'Rihanna', 'Måneskin', 'Lucio Battisti', 'Daft Punk', 'Adele']) {
    const k = normArtist(name);
    curated.add(k);
    if (!seen.has(k)) seen.set(k, { name });
  }
  // Le chart infilano canali-compilation e nicchie non-artist (baby-dance):
  // junkArtist per i canali-uploader (parità col telefono), genere iTunes per
  // i "children" che i junk-word non coprono (cache persistente, si paga una
  // volta sola). I classici curati non vanno verificati.
  const entries = [...seen.entries()];
  const genres = await mapLimit(entries, 4, async ([k, a]) =>
    curated.has(k) ? null : await itunesArtistGenre(a.name).catch(() => null));
  const out: OnboardArtist[] = [];
  entries.forEach(([, a], i) => {
    const g = genres[i];
    if (junkArtist(a.name, { verifiedArtist: !!g })) return;
    if (g && /children|kids|baby|lullab|toddler|nursery/i.test(g)) return;
    out.push(a);
  });
  return out.slice(0, 36);
}

// Semina il profilo: ogni artista scelto pesa come 2 like. I tag Last.fm
// arrivano tramite bumpTaste→recordEvent no: qui bumpiamo direttamente e
// lasciamo che gli ascolti successivi affinino i tag.
export async function seedTaste(names: string[], u: number): Promise<void> {
  for (const n of names.slice(0, 20)) {
    if (!n?.trim()) continue;
    bumpTaste('artist', n, SEED_WEIGHT, u);
    // Un top brano per artista come "like remoto" no — solo profilo. Ma i tag
    // dell'artista arricchiscono i generi (import dinamico: evita il ciclo).
    // artistGenreTags = cascata Last.fm→iTunes→MusicBrainz: senza chiave il
    // profilo generi non resta vuoto (e il gate di "Novità" ha di che lavorare).
    void import('./sources').then((s) => s.artistGenreTags(n))
      .then((tags) => { for (const t of tags.slice(0, 3)) bumpTaste('tag', t, 2, u); })
      .catch(() => {});
  }
  // Riscalda la cache dei top brani: la prima "stazione per te" è istantanea
  void Promise.all(names.slice(0, 6).map((n) => deezerArtistTop(n).catch(() => []))).catch(() => {});
}

// ---- Uso funzioni (solo locale): cosa viene usato davvero ----

export function trackUsage(name: string, u: number): void {
  if (!name || name.length > 60) return;
  try {
    getDb().prepare(`INSERT INTO usage (user_id,name,n,ts) VALUES (?,?,1,?)
      ON CONFLICT(user_id,name) DO UPDATE SET n=n+1, ts=excluded.ts`).run(u, name, Date.now());
  } catch { /* */ }
}

export function usageStats(): { name: string; n: number }[] {
  try {
    return getDb().prepare('SELECT name, SUM(n) n FROM usage GROUP BY name ORDER BY n DESC LIMIT 40').all() as { name: string; n: number }[];
  } catch { return []; }
}
