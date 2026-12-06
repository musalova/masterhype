import { upNext, searchSongs, charts } from './ytmusic';
import { deezerRelatedArtists, deezerArtistTop, deezerChart, lastfmSimilarArtists, lastfmSimilarTracks, tagTopArtists, tagTopTracks, spotifyConnected, spotifyNewReleases, artistGenreTags, mbArtistTags, itunesArtistGenre } from './sources';
import { tasteProfile, listTracks, remoteLikes, negativeTracks, recentlyPlayed } from './library';
import { contextBoosts, cooccurring, trackAffinity, artistRawNames } from './engine';
import { getSettings } from '../settings';
import { getDb } from '../db';
import { mapLimit } from './util';
import type { TrackRef, SuggestedTrack, AssistantRequest, AssistantResult, StationDef } from '../../shared/types';
import { STATIONS } from '../../shared/types';
import { normText as norm, normTag, trackKey as key, trackBaseKey as baseKey, junkTrack, artistWeightBlocked, artistBlockedMatch, artistNameContained, cleanTitle, isPlaceholderArtist, isSeasonalTitle, type JunkFilterOpts } from '../../shared/taste';
import { parsePrompt, VIBE_TAGS } from '../../shared/promptParse';
export { parsePrompt }; // re-export: i test e ipc lo importano da qui

// ---- Ricerca ordinata sui gusti ----
// I risultati di YouTube Music arrivano in ordine "globale". Ricalcoliamo:
// boost per artisti/tag che il profilo ama, boost per brani già ascoltati/
// scaricati/amati, penalità per artisti dislikati (MA NON se l'utente li
// sta cercando per nome — un intent esplicito vince sempre) e dedup delle
// varianti dello stesso brano (Song/Video/Topic/Remaster) tenendo la
// versione con il punteggio migliore. Tutto per-utente.
export function rankSearchResults(u: number, q: string, songs: TrackRef[]): TrackRef[] {
  if (songs.length < 2) return songs;
  const aw = new Map(tasteProfile(u, 'artist').map((r) => [r.value, r.weight]));
  const tw = new Map(tasteProfile(u, 'tag').concat(tasteProfile(u, 'genre')).map((r) => [r.value, r.weight]));
  const aff = trackAffinity(u);
  // Possesso esplicito: un risultato già in libreria sale sopra le copie
  // YouTube equivalenti. Match per videoId (stessa fonte) e titolo-base
  // (remaster/live/ripubblicazioni — stessa chiave fuzzy del motore).
  const ownedKeys = new Set<string>();
  const ownedVids = new Set<string>();
  for (const x of listTracks(u)) {
    ownedKeys.add(baseKey(x.artist, x.title));
    if (x.videoId) ownedVids.add(x.videoId);
  }
  const nq = norm(q);
  const asks = (a: string) => {
    const na = norm(a);
    return !!na && (nq === na || nq.startsWith(na) || na.includes(nq) || nq.includes(na));
  };
  const score = (t: TrackRef, i: number): number => {
    let s = -i * 0.6; // base: ordine di YouTube, legato debolmente
    const aW = aw.get(norm(t.artist)) ?? 0;
    if (aW > 0) s += Math.min(6, aW) * 2;           // artisti amati su
    else if (aW < 0 && !asks(t.artist)) s += aW * 3; // disliked giù (se non li cerchi)
    const k = baseKey(t.artist ?? '', t.title ?? '');
    if (ownedVids.has(t.videoId) || ownedKeys.has(k)) s += 5;
    const a = aff.get(k) ?? 0;
    if (a > 0) s += Math.min(4, a);                  // brano già amato su
    else if (a < 0 && !nq.includes(norm(t.title))) s += a; // skip ripetuti giù (se non cerchi quel titolo)
    // Match debole col genere/tag del profilo: spinge il risultato "vicino ai gusti"
    const g = normTag(String(t.album ?? ''));
    if (g && (tw.get(g) ?? 0) > 0) s += 1;
    return s;
  };
  // dedup per chiave fuzzy: resta la versione col punteggio più alto
  const best = new Map<string, { t: TrackRef; s: number }>();
  songs.forEach((t, i) => {
    const k = baseKey(t.artist ?? '', t.title ?? '') || `${i}`;
    const s = score(t, i);
    const cur = best.get(k);
    if (!cur || s > cur.s) best.set(k, { t, s });
  });
  return [...best.values()].sort((x, y) => y.s - x.s).map((x) => x.t);
}

// Motore raccomandazione offline: aggrega candidati da più fonti e li pesa
// contro il profilo gusti memorizzato (artisti/generi/tag).

interface Candidate {
  key: string; // "artista|titolo" normalizzato
  title: string;
  artist: string;
  videoId?: string;
  thumbnail?: string;
  durationS?: number;
  sources: Set<string>;
  sim?: number;   // forza di similarità col seme (rank combinato delle fonti)
  rank?: number;  // posizione nella fonte originale (chart/query), 0-based
  seen?: boolean; // già mostrato nella scaletta precedente (Rigenera): riempe solo la coda
}

// Normalizzatori e chiavi brano: fonte unica in shared/taste.ts — il renderer
// (localData/offlineRec) usa le STESSE funzioni, la parità è strutturale.

// taste_profile memorizza il valore solo in lowercase, ma i lookup usano
// norm()/normTag(): senza normalizzazione "AC/DC" o "Måneskin" non trovavano
// MAI il loro peso — il segnale gusto spariva (e i blocchi venivano aggirati).
// Le collisioni (stesso artista scritto in due forme) si sommano.
const tasteMap = (rows: { value: string; weight: number }[], n: (s: string) => string): Map<string, number> => {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = n(r.value);
    if (k) m.set(k, (m.get(k) ?? 0) + r.weight);
  }
  return m;
};

// Fonti catalogo: qui l'artista è già risolto/verificato da Deezer, Last.fm o
// Spotify — una parola-tema o un suffisso ambiguo non basta più a chiamarlo
// "canale compilation". Le fonti YouTube nude ('query', 'upn', 'ytmusic')
// restano non verificate finché gusti/tag non dicono altro.
const VERIFIED_CAND_SOURCES = new Set(['deezer', 'lastfm', 'tag', 'tagtracks', 'seed', 'similar', 'rel', 'tilt', 'new', 'chart']);
type AddCandExtra = Partial<Candidate> & { taste?: TasteCtx; verifiedArtist?: boolean };

// Vista compatta dei segnali personali per il filtro anti-compilation: il like
// vince sempre sulla blacklist. L'affinità è indicizzata su titolo base, ma
// proviamo prima la chiave completa per compatibilità con righe storiche.
const junkAffinity = (t: TasteCtx, artist: string, title: string): number =>
  t.affinity.get(key(artist, title)) ?? t.affinity.get(baseKey(artist, title)) ?? 0;
const junkOptsFor = (t: TasteCtx | undefined, artist: string, title: string, verifiedArtist: boolean): JunkFilterOpts => ({
  artistWeight: t?.artistW.get(norm(artist)) ?? 0,
  trackWeight: t ? junkAffinity(t, artist, title) : 0,
  verifiedArtist,
});
const sourcesVerified = (sources: Iterable<string>): boolean => [...sources].some((s) => VERIFIED_CAND_SOURCES.has(s));
const candVerified = (c: Candidate): boolean => sourcesVerified(c.sources);

function addCand(map: Map<string, Candidate>, title: string, artist: string, source: string, extra?: AddCandExtra): void {
  // Titolo pulito alla fonte: "(Official Video)"/"Artista - Titolo" sporcano
  // chiave di dedup, query di resolve e display — cleanTitle è idempotente.
  title = cleanTitle(title, artist);
  // Senza artista reale il candidato non è punteggiabile (né gusto né tag) e
  // in scaletta si vede come "Sconosciuto" — meglio non averlo.
  if (!title || !artist || isPlaceholderArtist(artist)) return;
  const { taste, verifiedArtist, ...fields } = extra ?? {};
  // Canali-compilation/megamix YouTube: filtrati presto, ma col contesto —
  // artista verificato dalla fonte o peso positivo nel profilo non sono spam.
  const verified = verifiedArtist ?? VERIFIED_CAND_SOURCES.has(source);
  if (junkTrack(artist, title, fields.durationS, junkOptsFor(taste, artist, title, verified))) return;
  const k = key(artist, title);
  const c = map.get(k);
  if (c) {
    c.sources.add(source);
    if ((extra?.sim ?? 0) > (c.sim ?? 0)) c.sim = extra!.sim;
    if (extra?.rank != null && (c.rank == null || extra.rank < c.rank)) c.rank = extra.rank;
  } else map.set(k, { key: k, title, artist, sources: new Set([source]), ...fields });
}

async function candidatesFromArtist(artist: string, map: Map<string, Candidate>, taste?: TasteCtx): Promise<void> {
  // Simili via Deezer + Last.fm
  const [dz, lf] = await Promise.all([deezerRelatedArtists(artist), lastfmSimilarArtists(artist)]);
  const similar = [...new Set([...dz, ...lf])].slice(0, 10);
  await mapLimit(similar, 5, async (sim) => {
    const tops = await deezerArtistTop(sim);
    for (const t of tops.slice(0, 5)) addCand(map, t.title, t.artist, 'deezer', { taste });
  });
}

// Il primo risultato YT deve essere dell'artista giusto: evita cover/live di altri
// ("La Mia Storia Tra Le Dita" di Grignani risolta come video di Bocelli).
function artistMatches(expected: string, found: string): boolean {
  const e = norm(expected); const f = norm(found);
  if (!e || !f) return false;
  return f.includes(e) || e.includes(f) || f.split(' ').some((w) => w.length > 3 && e.includes(w));
}

// ---- Contesto gusti condiviso: UNA lettura DB per ogni generazione ----
// Prima ogni funzione rifaceva le stesse query (tasteProfile ×3, negativeTracks,
// recenti, affinity) — ora un solo snapshot per stazione/radio.
interface TasteCtx {
  artistW: Map<string, number>;   // artista norm → peso decaduto (negativo = bloccato)
  tagW: Map<string, number>;      // tag Last.fm → peso
  genreW: Map<string, number>;    // genere ID3 → peso
  blocked: string[];              // artisti a peso < -1 (match a parole, non sottostringa)
  negKeys: Set<string>;           // baseKey di brani skippati di proposito
  recentKeys: Set<string>;        // baseKey degli ultimi ~30 play (anti-ripetizione)
  affinity: Map<string, number>;  // key completa → saldo brano decaduto
  known: Set<string>;             // artisti con peso > 0
  ctx: Map<string, number>;       // boost orario/giorno 0..1
  raw: Map<string, string>;       // artista norm → nome reale (per le API esterne)
  maxA: number;
  maxT: number;
  maxG: number;
}

function tasteCtx(u: number): TasteCtx {
  const artistW = tasteMap(tasteProfile(u, 'artist'), norm);
  const tagW = tasteMap(tasteProfile(u, 'tag'), normTag);
  const genreW = tasteMap(tasteProfile(u, 'genre'), normTag);
  return {
    artistW, tagW, genreW,
    blocked: [...artistW].filter(([, w]) => artistWeightBlocked(w)).map(([a]) => a),
    negKeys: new Set(negativeTracks(u).map((t) => baseKey(t.artist, t.title))),
    recentKeys: new Set(recentlyPlayed(30, u).map((t) => baseKey(t.artist, t.title))),
    affinity: trackAffinity(u),
    known: new Set([...artistW].filter(([, w]) => w > 0).map(([a]) => a)),
    ctx: contextBoosts(u),
    raw: artistRawNames(u),
    maxA: Math.max(1, ...[...artistW.values()].map((w) => Math.max(0, w))),
    maxT: Math.max(1, ...[...tagW.values()].map((w) => Math.abs(w))),
    maxG: Math.max(1, ...[...genreW.values()].map((w) => Math.abs(w))),
  };
}

// Artista bloccato: match a PAROLE INTERE (shared.artistBlockedMatch) —
// "Jovanotti" blocca "Jovanotti feat. X" e "Lorenzo Jovanotti Cherubini",
// ma NON sottostringhe casuali: "nas" non copre "anastacia"/"jonas brothers",
// "sanremo" non copre "r.e.m.", "max pezzali" non copre "max".
function artistBlocked(t: TasteCtx, artist: string): boolean {
  return t.blocked.some((b) => artistBlockedMatch(b, artist));
}

// Affinità dei tag Last.fm di un artista col profilo: quota pesata dei tag
// coperti (i pesi negativi sottraggono — un artista taggato col genere che
// skippi scende). Il confronto è in forma normalizzata e i generi ID3 del
// profilo contano come segnale secondario — senza chiave Last.fm (o con tag
// radi) l'affinità non sparisce. -1..+1. La cache DB rende i fetch quasi gratis.
function tagAffinity(t: TasteCtx, tags: string[]): number {
  if (!tags.length) return 0;
  let s = 0;
  for (const x of tags) {
    const nx = normTag(x);
    s += (t.tagW.get(nx) ?? 0) + (t.genreW.get(nx) ?? 0) * 0.6;
  }
  return Math.max(-1, Math.min(1, s / (tags.length * Math.max(t.maxT, t.maxG * 0.6))));
}

// Saldo del brano (play/complete/like/skip decaduti): normalizzato -1..+1.
// Chiave completa, poi base: "Song (Live)" eredita il saldo di "Song".
function trackAff(t: TasteCtx, artist: string, title: string): number {
  const v = t.affinity.get(key(artist, title)) ?? t.affinity.get(baseKey(artist, title)) ?? 0;
  return Math.max(-1, Math.min(1, v / 4));
}

// Risolve i videoId mancanti via ricerca YT Music con CACHE persistente
// (tabella vid_cache): una stazione già generata non ripaga le ricerche.
// video_id='' = cache negativa (TTL corta) SOLO per una ricerca completata
// senza match: timeout/errori sono "non risposto", non "non trovato", e non
// devono seppellire il brano per giorni sotto rete lenta/throttling.
const VID_TTL_MS = 14 * 86_400_000;
const VID_TTL_NEG_MS = 2 * 86_400_000;
type VidSearchOutcome =
  | { settled: true; best?: TrackRef }
  | { settled: false; reason: 'timeout' | 'error' };

async function resolveVideoIds(cands: Candidate[], limit: number, budgetMs = 20000): Promise<void> {
  const missing = cands.filter((c) => !c.videoId).slice(0, limit);
  if (!missing.length) return;
  const db = getDb();
  const now = Date.now();
  const sel = db.prepare('SELECT video_id, thumbnail, duration_s, fetched_at FROM vid_cache WHERE k=?');
  const ins = db.prepare('INSERT OR REPLACE INTO vid_cache (k,video_id,thumbnail,duration_s,fetched_at) VALUES (?,?,?,?,?)');
  const todo: Candidate[] = [];
  for (const c of missing) {
    const row = sel.get(c.key) as { video_id: string; thumbnail: string | null; duration_s: number | null; fetched_at: number } | undefined;
    if (row && now - row.fetched_at < (row.video_id ? VID_TTL_MS : VID_TTL_NEG_MS)) {
      if (row.video_id) { c.videoId = row.video_id; c.thumbnail ??= row.thumbnail ?? undefined; c.durationS ??= row.duration_s ?? undefined; }
      continue;
    }
    todo.push(c);
  }
  // Budget duro: sotto throttling YT una searchSongs può impiegare decine di
  // secondi — senza cap, 45+ ricerche sforavano ogni timeout del client. Chi
  // non si risolve in tempo resta senza videoId e viene scartato a valle.
  const deadline = Date.now() + budgetMs;
  const dbg = process.env.MH_AUDIT_TAGS ? (s: string) => console.log(`[resolve] ${s}`) : () => {};
  let done = 0;
  await mapLimit(todo, 4, async (c) => {
    if (Date.now() > deadline) { dbg(`deadline skip ${c.artist}`); return; }
    const t0 = Date.now();
    try {
      // Timeout duro per-item: una searchSongs che pende (parser Innertube in
      // stallo, continuation infinita) non deve poter congelare il batch —
      // il candidato resta senza videoId e viene scartato a valle.
      const outcome: VidSearchOutcome = await Promise.race([
        searchSongs(`${c.artist} ${c.title}`)
          .then((r): VidSearchOutcome => ({ settled: true, best: r[0] }))
          .catch((): VidSearchOutcome => ({ settled: false, reason: 'error' })),
        new Promise<VidSearchOutcome>((r) => setTimeout(() => r({ settled: false, reason: 'timeout' }), 18000)),
      ]);
      if (!outcome.settled) {
        // Rete lenta/throttling/parser in stallo: esito ignoto. Mai scriverlo
        // come negativo persistente — al prossimo giro si riprova.
        dbg(`${c.artist} – ${c.title}: ${((Date.now() - t0) / 1000).toFixed(1)}s ${outcome.reason} (no cache)`);
      } else {
        const best = outcome.best;
        dbg(`${c.artist} – ${c.title}: ${((Date.now() - t0) / 1000).toFixed(1)}s ${best ? 'OK' : 'vuoto'}`);
        if (best && artistMatches(c.artist, best.artist)) {
          c.videoId = best.videoId; c.thumbnail = best.thumbnail; c.durationS = best.durationS;
        }
        ins.run(c.key, c.videoId ?? '', c.thumbnail ?? null, c.durationS ?? null, now);
      }
    } catch (e) { dbg(`${c.artist} – ${c.title}: ERR ${((Date.now() - t0) / 1000).toFixed(1)}s ${String(e).slice(0, 80)}`); }
    if (++done % 8 === 0) dbg(`${done}/${todo.length} @${((Date.now() - deadline + budgetMs) / 1000).toFixed(0)}s`);
  });
}

// Shelf/assistente: cap duro per artista — un solo nome non può occupare
// tutta la proposta anche quando le fonti lo restituiscono molte volte.
const SUGGEST_ARTIST_CAP = 3;
const capPerArtist = <T>(rows: T[], artistOf: (x: T) => string, cap = SUGGEST_ARTIST_CAP): T[] => {
  const counts = new Map<string, number>();
  return rows.filter((x) => {
    const a = norm(artistOf(x));
    const n = counts.get(a) ?? 0;
    if (n >= cap) return false;
    counts.set(a, n + 1);
    return true;
  });
};

export async function suggest(u: number, limit = 25): Promise<SuggestedTrack[]> {
  const t = tasteCtx(u);
  // Solo gli artisti POSITIVI sono semi: i disliked restano filtri/blocchi,
  // non evidenza di ciò che piace. Se il profilo ha soli pesi negativi è
  // come non avere un profilo: vale il cold start.
  const artists = tasteProfile(u, 'artist').filter((r) => r.weight > 0).slice(0, 6).map((r) => r.value);
  const lib = listTracks(u).filter((t) => t.liked).slice(0, 4);
  const remote = remoteLikes(u).slice(0, 4);
  const map = new Map<string, Candidate>();

  // Cold start: niente gusti E niente like (locali o remoti) -> propone le chart
  if (!artists.length && !lib.length && !remote.length) {
    const [ytChart, dzChart] = await Promise.all([
      charts(getSettings().country).catch(() => [] as TrackRef[]),
      deezerChart().catch(() => [] as { title: string; artist: string; rank: number; cover?: string }[]),
    ]);
    for (const tr of ytChart) {
      addCand(map, tr.title, tr.artist, 'ytmusic', { videoId: tr.videoId, thumbnail: tr.thumbnail, durationS: tr.durationS, taste: t });
    }
    for (const tr of dzChart) addCand(map, tr.title, tr.artist, 'deezer', { taste: t });
    const owned = new Set(listTracks(u).map((t) => baseKey(t.artist, t.title)));
    const cands = [...map.values()].filter((x) =>
      !owned.has(baseKey(x.artist, x.title)) &&
      !t.negKeys.has(baseKey(x.artist, x.title)) &&
      !t.recentKeys.has(baseKey(x.artist, x.title)));
    await resolveVideoIds(cands, limit * 2);
    const out: SuggestedTrack[] = [];
    for (const c of capPerArtist(cands, (x) => x.artist)) {
      if (out.length >= limit) break;
      if (!c.videoId) continue;
      out.push({
        videoId: c.videoId, title: c.title, artist: c.artist, thumbnail: c.thumbnail, durationS: c.durationS,
        source: 'ytmusic', score: 0.5, verifiedArtist: candVerified(c),
        reason: `in classifica su ${[...c.sources].map(s => s === 'ytmusic' ? 'YT Music' : s).join(' + ')}`,
        sources: [...c.sources],
      });
    }
    return out;
  }

  // I like remoti seedano come quelli locali: cuoricinare senza scaricare deve contare
  const seeds = [...lib.map((t) => ({ videoId: t.videoId, artist: t.artist, title: t.title })),
    ...remote.map((r) => ({ videoId: r.videoId, artist: r.artist, title: r.title }))].slice(0, 5);

  // 1) Correlati YouTube Music dai preferiti — locali E remoti (in parallelo)
  await mapLimit(seeds.filter((s) => s.videoId), 3, async (seed) => {
    try {
      for (const r of await upNext(seed.videoId)) {
        addCand(map, r.title, r.artist, 'ytmusic', { videoId: r.videoId, thumbnail: r.thumbnail, durationS: r.durationS, taste: t });
      }
    } catch { /* seed fallito, continua */ }
  });

  // 2) Artisti simili (Deezer + Last.fm) dai top artisti del profilo (in parallelo)
  await mapLimit(artists.slice(0, 4), 3, (a) => candidatesFromArtist(a, map, t));

  // 3) Last.fm track.getSimilar sui preferiti (locali + remoti)
  await mapLimit(seeds.slice(0, 4), 3, async (seed) => {
    for (const s of await lastfmSimilarTracks(seed.artist, seed.title)) {
      addCand(map, s.title, s.artist, 'lastfm', { taste: t });
    }
  });

  // Rimuovi ciò che è già in libreria, ciò che salti di proposito e ciò che
  // hai appena ascoltato. Titolo BASE: un remaster/live non aggira i filtri.
  const owned = new Set(listTracks(u).map((x) => baseKey(x.artist, x.title)));
  const cands = [...map.values()].filter((c) =>
    !owned.has(baseKey(c.artist, c.title)) &&
    !t.negKeys.has(baseKey(c.artist, c.title)) &&
    !t.recentKeys.has(baseKey(c.artist, c.title)));

  // Scoring: pesi artista possono essere negativi (skip/unlike) -> penalità.
  // Il budget tiene il doppio del cap finale: riserve se un videoId non si
  // risolve, senza che un artista occupi tutte le 60 valutazioni.
  const scored = await mapLimit(capPerArtist(cands, (c) => c.artist, SUGGEST_ARTIST_CAP * 2).slice(0, 60), 8, async (c) => {
    const w = t.artistW.get(norm(c.artist)) ?? 0;
    if (artistWeightBlocked(w)) return { c, score: -1, tags: [] as string[] }; // artista bloccato: sottozero
    const aAff = w / t.maxA;
    const tags = await artistGenreTags(c.artist);
    const gAff = tagAffinity(t, tags);
    const agreement = c.sources.size / 3;
    const novelty = t.artistW.has(norm(c.artist)) ? 0 : 0.6;
    const score = 0.45 * aAff + 0.25 * gAff + 0.15 * agreement + 0.15 * novelty;
    return { c, score, tags };
  });

  scored.sort((a, b) => b.score - a.score);

  // Risolvi videoId mancanti per i top candidati (in parallelo)
  const top = capPerArtist(scored.filter((s) => s.score >= 0), (s) => s.c.artist).slice(0, limit * 2);
  await resolveVideoIds(top.map((s) => s.c), limit * 2);

  const out: SuggestedTrack[] = [];
  for (const { c, score, tags } of top) {
    if (out.length >= limit) break;
    if (!c.videoId) continue;
    const srcList = [...c.sources];
    out.push({
      videoId: c.videoId, title: c.title, artist: c.artist,
      thumbnail: c.thumbnail, durationS: c.durationS,
      source: 'ytmusic', score, reason: buildReason(c, srcList, tags), sources: srcList,
      verifiedArtist: candVerified(c),
    });
  }
  return out;
}

function buildReason(c: Candidate, sources: string[], tags: string[]): string {
  const parts: string[] = [];
  if (sources.includes('ytmusic')) parts.push('correlato ai tuoi preferiti');
  if (sources.includes('lastfm')) parts.push('simile secondo Last.fm');
  if (sources.includes('deezer')) parts.push('artista affine su Deezer');
  if (sources.length > 1) parts.push(`confermato da ${sources.length} fonti`);
  if (tags.length) parts.push(`tag: ${tags.slice(0, 2).join(', ')}`);
  return parts.length ? parts.join(' · ') : `perché ascolti ${c.artist}`;
}

// ---- Assistente: compila una tracklist per CD ----
// VIBE_TAGS vive in shared/promptParse.ts — fonte unica PC+telefono.
export async function assistant(u: number, req: AssistantRequest): Promise<AssistantResult> {
  const pool = await suggest(u, 80);
  const taste = tasteCtx(u);
  const owned = listTracks(u).filter((t) => t.liked || t.playCount > 1);

  // --- Interpreta il prompt libero ---
  const parsed = req.prompt?.trim() ? parsePrompt(req.prompt) : { extraTags: [], seeds: [], excluded: [] };
  const vibe = parsed.vibe ?? req.vibe;
  const seeds = [...(req.seedArtists ?? []), ...parsed.seeds].slice(0, 4);
  const excluded = new Set([...(req.excludeArtists ?? []), ...parsed.excluded].map(norm));
  const tags = [...new Set([...(VIBE_TAGS[vibe] ?? []), ...parsed.extraTags])];

  // --- Seed artisti: i loro top brani entrano in testa al pool ---
  const seedTracks: SuggestedTrack[] = [];
  // Gli affini dei seed restano Candidate (con `key`) finché non passano da
  // resolveVideoIds: entrare in pool con videoId '' li faceva scartare TUTTI
  // dal filtro poolOk. Map condivisa tra i seed: un affine a due seed conta
  // una volta sola (il reason tiene il primo seme che lo ha trovato).
  const simCands = new Map<string, { c: Candidate; seed: string }>();
  await mapLimit(seeds, 3, async (a) => {
    try {
      for (const t of (await deezerArtistTop(a)).slice(0, 6)) {
        const isSeedArtist = artistNameContained(a, t.artist);
        seedTracks.push({
          videoId: '', title: t.title, artist: t.artist, source: 'ytmusic', score: isSeedArtist ? 2 : 1.3,
          reason: isSeedArtist ? `dal seed "${a}"` : `associato a ${a} su Deezer`, sources: ['seed'],
        });
      }
      // e i simili del seed arricchiscono il pool
      const map = new Map<string, Candidate>();
      await candidatesFromArtist(a, map, taste);
      for (const c of map.values()) if (!simCands.has(c.key)) simCands.set(c.key, { c, seed: a });
    } catch { /* seed non risolto */ }
  });
  // Risolvi i videoId (senza → scartati; artista verificato): seed tracks con
  // ricerca fresca, affini via vid_cache come suggest/stazioni (i top dei
  // simili non si ripagano a ogni CD). In parallelo: due code YT indipendenti.
  const sims = [...simCands.values()];
  await Promise.all([
    mapLimit(seedTracks, 4, async (t) => {
      try {
        const best = (await searchSongs(`${t.artist} ${t.title}`))[0];
        if (best && artistMatches(t.artist, best.artist)) {
          t.videoId = best.videoId; t.thumbnail = best.thumbnail; t.durationS = best.durationS;
        }
      } catch { /* resta senza */ }
    }),
    resolveVideoIds(sims.map((x) => x.c), 60),
  ]);
  for (const { c, seed } of sims) {
    if (!c.videoId) continue;
    pool.push({
      videoId: c.videoId, title: c.title, artist: c.artist,
      thumbnail: c.thumbnail, durationS: c.durationS, source: 'ytmusic',
      score: 1.2, reason: `artista affine a ${seed}`, sources: [...c.sources],
    });
  }
  // Ri-ordina il pool: i candidati arricchiti dai seed (score 1.2) devono salire
  if (seeds.length) pool.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  // Esclusione robusta a parole intere: "senza Jovanotti" blocca anche
  // "Jovanotti feat. X" e "Lorenzo Jovanotti", ma "senza Max Pezzali" non
  // tocca "Max" e "senza Sanremo" non tocca "R.E.M." (senza guardia <3:
  // "senza U2" è una richiesta esplicita e va onorata).
  const isExcluded = (a: string) => {
    const na = norm(a);
    if (!na) return false;
    for (const e of excluded) if (artistNameContained(e, na)) return true;
    return false;
  };
  // I seed dell'utente hanno priorità assoluta: stanno in testa e bypassano il filtro vibe
  const seedOk = seedTracks.filter((t) => t.videoId && !isExcluded(t.artist));
  const poolOk = pool.filter((t) => t.videoId && !isExcluded(t.artist));

  // Filtra per vibe via tag artista: i coerenti col vibe vanno in testa,
  // gli altri restano come coda di riserva (mai svuotare la tracklist).
  const byVibe = async (cands: SuggestedTrack[]): Promise<SuggestedTrack[]> => {
    if (!tags.length) return cands;
    const match: SuggestedTrack[] = [];
    const rest: SuggestedTrack[] = [];
    await mapLimit(cands, 8, async (c) => {
      const t = await artistGenreTags(c.artist);
      (t.length && t.some((x) => tags.includes(x)) ? match : rest).push(c);
    });
    return [...match, ...rest];
  };

  const discovered = [...seedOk, ...(await byVibe(poolOk.filter((t) => t.source !== 'library')))];
  // Anche i preferiti rispettano la vibe: un CD "chill" non pesca i tuoi preferiti metal.
  // E i brani che salti sempre (skip > play) non entrano mai nella tracklist.
  const negKeys = new Set(negativeTracks(u).map((t) => baseKey(t.artist, t.title)));
  const familiar: SuggestedTrack[] = await byVibe(
    owned
      .filter((t) => !isExcluded(t.artist) && !negKeys.has(baseKey(t.artist, t.title)))
      .map((t) => ({
        videoId: t.videoId, title: t.title, artist: t.artist, durationS: t.durationS,
        thumbnail: t.thumbnail, source: 'library' as const, score: 1,
        reason: 'tra i tuoi preferiti', sources: ['libreria'],
      })));

  const targetS = req.targetMinutes > 0 ? req.targetMinutes * 60 : Infinity;
  const discoveryRatio = vibe === 'scoperte' ? Math.max(0.7, req.discoveryPct / 100) : req.discoveryPct / 100;

  const tracks: SuggestedTrack[] = [];
  const alternates: SuggestedTrack[] = [];
  let total = 0;
  const seen = new Set<string>();
  const artistCount = new Map<string, number>();
  const push = (t: SuggestedTrack) => {
    const dur = t.durationS ?? 210;
    const k = baseKey(t.artist, t.title); // base: "Song" e "Song (Live)" non entrano entrambe
    const a = norm(t.artist);
    if (seen.has(k)) return false;
    if ((artistCount.get(a) ?? 0) >= 3) { alternates.push(t); return false; }
    if (total + dur > targetS) { alternates.push(t); return false; }
    seen.add(k);
    artistCount.set(a, (artistCount.get(a) ?? 0) + 1);
    tracks.push(t); total += dur; return true;
  };

  const pick = () => {
    const wantNew = tracks.filter((t) => t.source !== 'library').length / Math.max(1, tracks.length) < discoveryRatio;
    const list = wantNew ? discovered : familiar;
    for (const t of list) if (push(t)) return;
    for (const t of wantNew ? familiar : discovered) if (push(t)) return;
  };
  for (let i = 0; i < 300 && (total < targetS - 60 || req.targetMinutes === 0) && (discovered.length || familiar.length); i++) {
    const before = tracks.length;
    pick();
    if (tracks.length === before) break; // pool esaurito
    if (req.targetMinutes === 0 && tracks.length >= 30) break;
  }
  // Ricambi: i candidati scartati per cap/minuti + il resto del pool non ancora visto
  for (const t of [...discovered, ...familiar]) {
    if (alternates.length >= 25) break;
    const k = baseKey(t.artist, t.title);
    if (!seen.has(k) && !alternates.some((a) => baseKey(a.artist, a.title) === k)) alternates.push(t);
  }

  const fam = tracks.filter((t) => t.source === 'library').length;
  const parts = [`${tracks.length} brani (~${Math.round(total / 60)} min)`];
  parts.push(fam ? `${fam} preferiti + ${tracks.length - fam} scoperte` : `${tracks.length} scoperte`);
  if (tags.length && vibe !== 'scoperte') parts.push(`vibe: ${vibe}`);
  if (seeds.length) parts.push(`partendo da ${seeds.join(', ')}`);
  if (excluded.size) parts.push(`senza ${[...excluded].join(', ')}`);
  const explanation = 'Ecco il tuo CD: ' + parts.join(' · ') + '.';

  return {
    tracks, alternates: alternates.slice(0, 25), totalMinutes: Math.round(total / 60), explanation,
    parsed: { seeds, excluded: [...excluded], extraTags: parsed.extraTags },
  };
}

// ---- Stazioni: una coda iniziale da cui parte la radio infinita ----
// Algoritmo v2: i candidati vengono SCORATI sui gusti (peso artista × contesto,
// tag Last.fm, affinità del brano, forza di similarità) PRIMA di pagare le
// ricerche YouTube; il filtro "cinico" è fuzzy (alias/featuring) e lavora sul
// titolo base (un remaster non aggira uno skip). Le scalette sono ordinate a
// finestre mescolate: varietà a ogni apertura senza perdere il ranking.

type LibraryTrackLike = { playCount?: number };

const shuffle = <T,>(arr: T[]): T[] => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// Mescola a finestre di `win` su una lista GIÀ ordinata: il ranking resta a
// grandi blocchi, ma la scaletta non è mai identica tra due aperture.
const windowShuffle = <T,>(arr: T[], win = 5): T[] => {
  const out: T[] = [];
  for (let i = 0; i < arr.length; i += win) out.push(...shuffle(arr.slice(i, i + win)));
  return out;
};

// Pesca UN elemento dal primo bucket e ruota il bucket residuo in coda.
// Estratta come pura per i test: un bucket esaurito esce dalla rotazione,
// uno parzialmente consumato conserva gli elementi restanti — niente perdite.
export const takeRotated = <T,>(buckets: T[][]): T | undefined => {
  const b = buckets.shift();
  if (!b) return undefined;
  const c = b.shift();
  if (b.length) buckets.push(b);
  return c;
};

// Round-robin sui bucket per-artista: nessun artista occupa due posizioni vicine.
const roundRobin = (buckets: Candidate[][]): Candidate[] => {
  const out: Candidate[] = [];
  for (let r = 0; ; r++) {
    let any = false;
    for (const b of buckets) if (b[r]) { out.push(b[r]); any = true; }
    if (!any) return out;
  }
};

// Dedup su titolo BASE: "Song" e "Song (Remastered 2011)" non occupano due slot.
const dedupBase = (list: Candidate[]): Candidate[] => {
  const seen = new Set<string>();
  return list.filter((c) => {
    const k = baseKey(c.artist, c.title);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

const toRef = (t: { videoId?: string; title: string; artist: string; thumbnail?: string; durationS?: number; verifiedArtist?: boolean; sources?: Iterable<string> }): TrackRef => {
  const verifiedArtist = t.verifiedArtist ?? (t.sources ? sourcesVerified(t.sources) : false);
  return {
    videoId: t.videoId ?? '', title: t.title, artist: t.artist,
    thumbnail: t.thumbnail, durationS: t.durationS, source: 'ytmusic',
    ...(verifiedArtist ? { verifiedArtist: true } : {}),
  };
};

// ---- "Rigenera" = scaletta NUOVA, non la stessa rimescolata ----
// Il client passa la scaletta corrente (`prev`): i brani già mostrati escono
// dal pool candidati e i rimanenti competono per gli slot — il refill upNext
// e i semi per-tag portano titoli freschi. Il match è su videoId + chiave base
// (un upload diverso della stessa canzone conta comunque come "già vista").
interface PrevSeen { vids: Set<string>; keys: Set<string> }
const prevOf = (prev?: { videoId?: string; artist: string; title: string }[]): PrevSeen | null => {
  if (!prev?.length) return null;
  return {
    vids: new Set(prev.map((t) => t.videoId).filter((x): x is string => !!x)),
    keys: new Set(prev.map((t) => baseKey(t.artist, t.title)).filter(Boolean)),
  };
};
const prevSeen = (ex: PrevSeen | null, c: { videoId?: string; artist: string; title: string }): boolean =>
  !!ex && (!!c.videoId && ex.vids.has(c.videoId) || ex.keys.has(baseKey(c.artist, c.title)));
// Esclusione con pool minimo: se le novità residue non bastano a riempire la
// scaletta si riammettono gli esclusi in coda — una ripetizione occasionale
// batte una stazione mezza vuota.
const applyPrev = <T extends { videoId?: string; artist: string; title: string }>(pool: T[], ex: PrevSeen | null, min = 8): T[] => {
  if (!ex) return pool;
  const seen: T[] = [];
  const fresh = pool.filter((c) => (prevSeen(ex, c) ? (seen.push(c), false) : true));
  return fresh.length >= min ? fresh : [...fresh, ...seen];
};
// Versione per candidati: i già visti rientrano MARCATI (seen) quando i
// freschi non bastano a riempire la scaletta, e i punti di scoring li
// partizionano in coda — mai sopra un fresco, solo a riempire gli slot che
// restano. La soglia segue il TARGET della scaletta: con min=8 e 13 freschi
// i visti sparivano comunque e "Rigenera" su nicchia tirata tornava vuota.
const applyPrevCands = (cands: Candidate[], ex: PrevSeen | null, min = 8): Candidate[] => {
  if (!ex) return cands;
  const seen: Candidate[] = [];
  const fresh = cands.filter((c) => (prevSeen(ex, c) ? (seen.push(c), false) : true));
  if (fresh.length >= min) return fresh;
  for (const c of seen) c.seen = true;
  return [...fresh, ...seen];
};
// Partizione fresco-prima-seen preservando l'ordine di score dentro i due
// blocchi: i visti non scavalcano MAI un fresco a parità di pool.
const freshFirst = <T extends { c: Candidate }>(scored: T[]): T[] =>
  [...scored.filter((x) => !x.c.seen), ...scored.filter((x) => x.c.seen)];

// Il candidato passa il filtro cinico? (versione su TasteCtx già caricato)
// Il controllo anti-compilation vive qui con il contesto completo: like/affinità
// positiva salvano sempre; una fonte catalogo salva le parole ambigue.
const candOk = (t: TasteCtx, c: Candidate): boolean =>
  !junkTrack(c.artist, c.title, c.durationS, junkOptsFor(t, c.artist, c.title, candVerified(c))) &&
  !artistBlocked(t, c.artist) &&
  !t.negKeys.has(baseKey(c.artist, c.title)) &&
  !t.recentKeys.has(baseKey(c.artist, c.title));

// Filtro "cinico" comune: artisti che l'utente skippa/dislikka (match fuzzy —
// le collaborazioni non aggirano il blocco) e brani con saldo negativo non
// entrano in nessuna radio — tranne 'preferiti', dove il like esplicito vince.
// Ciò che hai suonato di recente esce, così ogni apertura propone novità.
function stationFilterCtx(list: TrackRef[], t: TasteCtx): TrackRef[] {
  return list.filter((x) =>
    !isPlaceholderArtist(x.artist) && // senza artista reale la riga appare rotta
    !junkTrack(x.artist, x.title, x.durationS, junkOptsFor(t, x.artist, x.title, !!x.verifiedArtist)) && // no canali-megamix
    !artistBlocked(t, x.artist) &&
    !t.negKeys.has(baseKey(x.artist, x.title)) &&
    !t.recentKeys.has(baseKey(x.artist, x.title)));
}
function stationFilter(list: TrackRef[], u: number): TrackRef[] {
  return stationFilterCtx(list, tasteCtx(u));
}

// Tag/genere per ogni artista candidato: UNA fetch per chiave norm (dedup —
// "P!nk" e "pnk" sono lo stesso artista). INGRESSO nomi ORIGINALI: norm()
// serve ai confronti interni, ma alle API distrugge la forma leggibile
// ("AC/DC"→"acdc" fallisce o trova omonimi). Le chiavi in uscita restano la
// forma norm: i lookup interni (tags.get(norm(artist))) non cambiano.
// Sorgenti in cascata: genere ID3 della libreria (offline, gratis) +
// artistGenreTags (Last.fm → iTunes → MusicBrainz): il gate di genere
// funziona ANCHE senza chiave Last.fm — parità col telefono.
async function artistTagsOf(artists: string[], max = 30): Promise<Map<string, string[]>> {
  const uniq = [...new Map(artists.map((a) => [norm(a), a] as const))].filter(([k]) => k).slice(0, max);
  const out = new Map<string, string[]>();
  // Genere ID3 dai file in libreria: un Queen posseduto ("Rock") non serve
  // nemmeno la rete per essere classificato.
  const lib = new Map<string, string>();
  for (const r of getDb().prepare('SELECT artist, genre FROM tracks WHERE genre IS NOT NULL AND genre != \'\'').all() as { artist: string; genre: string }[]) {
    const k = norm(r.artist), g = normTag(r.genre);
    if (k && g && !lib.has(k)) lib.set(k, g);
  }
  await mapLimit(uniq, 6, async ([k, a]) => {
    const set = new Set(await artistGenreTags(a).catch(() => [] as string[]));
    const g = lib.get(k);
    if (g) set.add(g);
    out.set(k, [...set]);
  });
  return out;
}

// "La tua stazione": top artisti (peso × contesto orario) + affini da TRE
// segnali — co-ascolti tuoi (segnale più forte), Deezer, Last.fm — rankati
// per forza e affinità coi tuoi tag. Un simile fuori dai tuoi generi non vale
// quanto uno che ci sta dentro: "vicino ai gusti", non "simile a caso".
async function stationForYou(u: number, prev?: TrackRef[]): Promise<TrackRef[]> {
  const t = tasteCtx(u);
  const weightOf = (a: string) => (t.artistW.get(norm(a)) ?? 0) * (1 + 0.6 * (t.ctx.get(norm(a)) ?? 0));
  const top = tasteProfile(u, 'artist').filter((r) => r.weight > 0.5)
    .sort((a, b) => weightOf(b.value) - weightOf(a.value)).slice(0, 6).map((r) => r.value);
  if (!top.length) {
    // Profilo ancora vuoto: i preferiti (locali + remoti) fanno da seme,
    // altrimenti "La tua stazione" nasceva deserta.
    const seen = new Set<string>();
    for (const a of [
      ...listTracks(u).filter((x) => x.liked).map((x) => x.artist),
      ...remoteLikes(u).map((x) => x.artist),
    ]) {
      const k = norm(a);
      if (k && !seen.has(k)) { seen.add(k); top.push(a); }
      if (top.length >= 6) break;
    }
  }
  const map = new Map<string, Candidate>();
  await mapLimit(top, 4, async (a) => {
    for (const tr of (await deezerArtistTop(a).catch(() => [])).slice(0, 5)) addCand(map, tr.title, tr.artist, 'seed', { taste: t });
    const co = cooccurring(u, a, 3);
    const [dz, lf] = await Promise.all([
      deezerRelatedArtists(a).catch(() => [] as string[]),
      lastfmSimilarArtists(a).catch(() => [] as string[]),
    ]);
    // Forza della similarità: posizione nella sua lista × peso della fonte.
    // `orig` conserva il nome originale: le API digeriscono meglio "AC/DC"
    // della forma normalizzata "acdc".
    const ranked = new Map<string, number>();
    const orig = new Map<string, string>();
    const bump = (list: string[], w: number) => list.forEach((s, i) => {
      const k = norm(s);
      if (k) { ranked.set(k, (ranked.get(k) ?? 0) + w / (1 + i)); if (!orig.has(k)) orig.set(k, s); }
    });
    // artist_cooc è in forma norm: per le API serve il nome reale dagli eventi
    bump(co.map((c) => t.raw.get(c) ?? c), 1.5); bump(dz, 1); bump(lf, 1);
    // I simili vengono scelti per forza E affinità coi gusti PRIMA di
    // espanderli: un artista affine al seme ma in un genere che l'utente
    // skippa non consuma slot né ricerche Deezer.
    const sims = [...ranked.entries()].sort((x, y) => y[1] - x[1]).slice(0, 10);
    const simTags = await artistTagsOf(sims.map(([s]) => orig.get(s) ?? s));
    const picked = sims
      .map(([s, sc]) => {
        const name = orig.get(s) ?? s;
        return { s: name, sc, aff: tagAffinity(t, simTags.get(s) ?? []) };
      })
      .filter((x) => x.aff > -0.4)
      .sort((a, b) => (b.sc + b.aff * 2) - (a.sc + a.aff * 2))
      .slice(0, 6);
    await mapLimit(picked, 3, async ({ s, sc }) => {
      for (const tr of (await deezerArtistTop(s).catch(() => [])).slice(0, 3)) {
        addCand(map, tr.title, tr.artist, 'similar', { sim: sc, taste: t });
      }
    });
  });
  const cands = applyPrevCands([...map.values()].filter((c) => candOk(t, c)), prevOf(prev), 20);
  const tags = await artistTagsOf(cands.map((c) => c.artist));
  const scored = cands.map((c) => {
    const a = norm(c.artist);
    const s =
      (c.sources.has('seed') ? 1.5 : 0) +
      Math.max(-1, (t.artistW.get(a) ?? 0) / t.maxA) * (1 + 0.6 * (t.ctx.get(a) ?? 0)) * 1.2 +
      tagAffinity(t, tags.get(a) ?? []) * 0.9 +
      Math.min(1, (c.sim ?? 0) / 3) * 0.5 +
      trackAff(t, c.artist, c.title) * 0.4;
    return { c, s };
  }).sort((a, b) => b.s - a.s);
  const best = freshFirst(scored).filter((x) => x.s > -0.3).slice(0, 45);
  await resolveVideoIds(best.map((x) => x.c), 45, 15000);
  const playable = best.filter((x) => x.c.videoId);
  // Bucket per artista (cap 3): i familiari in testa per peso, l'esplorazione
  // entra ogni ~4 posizioni ma ordinata per score — gli affini più vicini ai
  // gusti hanno la precedenza, non l'estrazione casuale.
  const byArtist = new Map<string, Candidate[]>();
  for (const { c } of playable) {
    const a = norm(c.artist);
    const l = byArtist.get(a) ?? [];
    if (l.length < 3) { l.push(c); byArtist.set(a, l); }
  }
  const fam = windowShuffle(
    [...byArtist.values()].filter((b) => t.known.has(norm(b[0].artist)))
      .sort((a, b) => weightOf(b[0].artist) - weightOf(a[0].artist)), 3);
  const explore = windowShuffle(
    [...byArtist.values()].filter((b) => !t.known.has(norm(b[0].artist)))
      .sort((a, b) => {
        const sc = (x: Candidate) => Math.min(1, (x.sim ?? 0) / 3) + tagAffinity(t, tags.get(norm(x.artist)) ?? []);
        return sc(b[0]) - sc(a[0]);
      }), 3);
  const out: Candidate[] = [];
  const usedKeys = new Set<string>();
  const push = (c: Candidate | undefined) => {
    if (!c) return;
    const k = baseKey(c.artist, c.title);
    if (usedKeys.has(k)) return;
    usedKeys.add(k); out.push(c);
  };
  // L'esplorazione entra ogni ~4 posizioni pescando dai bucket a rotazione
  // (takeRotated): prima si consumava l'intero bucket per un solo brano e gli
  // altri sparivano dalla scaletta senza mai competere — ogni artista ora
  // contribuisce i suoi brani, uno per giro come i familiari.
  for (let round = 0; round < 3; round++) {
    let i = 0;
    for (const b of fam) {
      push(b[round]);
      if (++i % 4 === 0) push(takeRotated(explore));
    }
    if (!fam.length) break;
  }
  for (const e of explore) for (const c of e) { if (out.length >= 36) break; push(c); }
  return out.slice(0, 32).map(toRef);
}

// "Novità per te": chart + nuove uscite ordinate per pertinenza ai gusti.
// Contano il rank nella chart, i tag Last.fm e — senza chiave — i co-ascolti
// coi tuoi artisti (mai più una scaletta quasi casuale come prima).
async function stationNovita(u: number, prev?: TrackRef[]): Promise<TrackRef[]> {
  const t = tasteCtx(u);
  const country = getSettings().country;
  const [ytChart, dzChart, spNew] = await Promise.all([
    charts(country).catch(() => [] as TrackRef[]),
    deezerChart().catch(() => [] as { title: string; artist: string; rank: number; cover?: string }[]),
    (await spotifyConnected().catch(() => false)) ? spotifyNewReleases().catch(() => [] as { title: string; artist: string }[]) : Promise.resolve([]),
  ]);
  const map = new Map<string, Candidate>();
  ytChart.forEach((tr, i) => addCand(map, tr.title, tr.artist, 'chart-yt', { videoId: tr.videoId, thumbnail: tr.thumbnail, durationS: tr.durationS, rank: i, taste: t }));
  dzChart.forEach((tr) => addCand(map, tr.title, tr.artist, 'chart', { rank: tr.rank, taste: t }));
  spNew.forEach((tr, i) => addCand(map, tr.title, tr.artist, 'new', { rank: i, taste: t }));
  let cands = applyPrevCands([...map.values()].filter((c) => !artistBlocked(t, c.artist) && !t.negKeys.has(baseKey(c.artist, c.title))), prevOf(prev), 20);
  // Rete di co-ascolto dei top artisti: affinità "tua" senza bisogno di Last.fm
  const coNet = new Set<string>();
  for (const a of [...t.known].slice(0, 10)) for (const o of cooccurring(u, a, 4)) coNet.add(o);
  const tags = await artistTagsOf(cands.map((c) => c.artist));
  // Coerenza coi gusti: la chart infilava nicchie fuori tema (baby-dance,
  // uploader locali) perché il rank bastava a entrare. Ora l'artista deve
  // condividere almeno un genere/tag col profilo — verificabile anche senza
  // chiave (iTunes/MB/ID3). Un artista già amato o non verificabile resta;
  // profilo muto o filtro troppo cinico → pool intero.
  const likedGenres = [...new Set([...t.tagW, ...t.genreW].filter(([, w]) => w > 0.3).map(([g]) => g))];
  if (likedGenres.length) {
    await mbSecondChance(cands.filter((c) => {
      const a = norm(c.artist);
      if ((t.artistW.get(a) ?? 0) > 0) return false;
      const at = tags.get(a) ?? [];
      return at.length > 0 && !sceneVeto(at, likedGenres) && wantHits(at, likedGenres) === 0;
    }), tags, 8);
    const gated = cands.filter((c) => {
      const a = norm(c.artist);
      if ((t.artistW.get(a) ?? 0) > 0) return true;
      const at = tags.get(a) ?? [];
      if (!at.length) return true;
      if (sceneVeto(at, likedGenres)) return false;
      return wantHits(at, likedGenres) >= 1;
    });
    if (gated.length >= 10) cands = gated;
  }
  const scored = cands.map((c) => {
    const a = norm(c.artist);
    const w = t.artistW.get(a) ?? 0;
    let s = w > 0.5 ? 2 + Math.min(1, w / t.maxA) : 0;
    s += tagAffinity(t, tags.get(a) ?? []) * 1.4;
    if (coNet.has(a)) s += 0.8;
    if (c.sources.has('new')) s += 0.6;
    if (c.rank != null) s += Math.max(0, 45 - c.rank) / 100;
    s += trackAff(t, c.artist, c.title) * 0.4;
    return { c, s };
  }).sort((a, b) => b.s - a.s);
  const best = freshFirst(scored).filter((x) => x.s > -0.5).slice(0, 40);
  await resolveVideoIds(best.map((x) => x.c), 40, 15000);
  return windowShuffle(dedupBase(best.filter((x) => x.c.videoId).map((x) => x.c)), 5).slice(0, 25).map(toRef);
}

// Tag Last.fm associati alle stazioni generiche: guidano il "tilt" —
// gli artisti del profilo coerenti col tema entrano nella scaletta.
const STATION_TAGS: Record<string, string[]> = {
  energia: VIBE_TAGS.energico,
  chill: VIBE_TAGS.chill,
  festa: VIBE_TAGS.festa,
  viaggio: VIBE_TAGS.viaggio,
  romantico: VIBE_TAGS.romantico,
  sera: VIBE_TAGS.sera,
  italiana: VIBE_TAGS.italiana,
  'rap-it': ['hip hop', 'rap', 'trap', 'italian hip hop'],
  rock: ['rock', 'classic rock', 'hard rock', 'alternative rock', 'indie rock'],
  dance: ['edm', 'dance', 'electronic', 'house', 'club'],
  'indie-it': ['indie', 'indie pop', 'italian indie', 'alternative'],
  latina: ['latin', 'reggaeton', 'latin pop'],
  pop: ['pop', 'dance pop', 'electropop'],
  'pop-it': ['italian pop', 'pop italiano', 'italian'],
  cantautori: ['singer-songwriter', 'cantautori', 'italian'],
  'hip-hop': ['hip hop', 'rap', 'trap'],
  rnb: ['rnb', 'soul', 'contemporary r&b'],
  soul: ['soul', 'motown', 'gospel'],
  funk: ['funk', 'soul', 'disco'],
  metal: ['metal', 'heavy metal', 'thrash metal', 'hard rock'],
  punk: ['punk', 'punk rock', 'hardcore punk'],
  alternative: ['alternative', 'alternative rock', 'indie rock', 'indie'],
  jazz: ['jazz', 'swing', 'bebop', 'smooth jazz'],
  blues: ['blues', 'blues rock', 'delta blues'],
  folk: ['folk', 'acoustic', 'singer-songwriter'],
  country: ['country', 'americana', 'country rock'],
  reggae: ['reggae', 'dub', 'ska', 'roots reggae'],
  classica: ['classical', 'orchestral', 'opera', 'symphony'],
  // L'ombrello iTunes 'Dance'/'Electronic' copre techno/dnb/house veri:
  // senza, un Berghain-act taggato solo 'Dance' cade al gate mentre la
  // dance-pop 'Pop'/'R&B' è già fuori per conto suo.
  techno: ['techno', 'electronic', 'minimal techno', 'dance', 'edm', 'electronica'],
  house: ['house', 'deep house', 'dance', 'electronic'],
  soundtrack: ['soundtrack', 'score', 'film score', 'orchestral'],
  'trap-it': ['italian trap', 'trap', 'italian hip hop'],
  trap: ['trap', 'hip hop', 'rap'],
  drill: ['drill', 'uk drill', 'trap'],
  'hard-rock': ['hard rock', 'heavy metal', 'classic rock'],
  grunge: ['grunge', 'alternative rock', '90s'],
  'new-wave': ['new wave', 'post-punk', '80s', 'synthpop'],
  'pop-punk': ['pop punk', 'punk', 'skate punk'],
  emo: ['emo', 'pop punk', 'post-hardcore'],
  disco: ['disco', 'funk', 'dance', '70s'],
  synthwave: ['synthwave', 'retrowave', 'synthpop', 'electronic'],
  lofi: ['lo-fi', 'chillhop', 'chill', 'downtempo'],
  dnb: ['drum and bass', 'dnb', 'jungle', 'electronic', 'dance', 'edm'],
  bossa: ['bossa nova', 'samba', 'mpb', 'brazilian'],
  kpop: ['k-pop', 'kpop', 'korean pop'],
  afrobeat: ['afrobeats', 'afrobeat', 'afropop'],
  neomelodica: ['neomelodica', 'napoletana', 'italian'],
  anni70: ['70s'], anni80: ['80s'], anni90: ['90s'], anni2000: ['2000s'], anni2010: ['2010s'],
  indie: ['indie', 'indie rock', 'indie pop'],
  britpop: ['britpop', 'indie', '90s'],
  'post-punk': ['post-punk', 'new wave', 'gothic rock'],
  prog: ['progressive rock', 'prog rock', 'art rock'],
  ska: ['ska', 'ska punk', 'rocksteady'],
  swing: ['swing', 'big band', 'vocal jazz'],
  eurodance: ['eurodance', 'italodance', 'dance'],
  trance: ['trance', 'uplifting trance', 'psytrance'],
  'deep-house': ['deep house', 'house', 'tech house'],
  salsa: ['salsa', 'latin', 'tropical'],
  ambient: ['ambient', 'downtempo', 'atmospheric'],
  reggaeton: ['reggaeton', 'latin urban', 'latin'],
  elettronica: ['electronic', 'electronica', 'edm', 'electro'],
  anni60: ['60s'],
};

// Stazioni generiche (mood/genere/decennio): la query YT dà il catalogo di
// base, il profilo decide l'ordine — e gli artisti tuoi coerenti col tema
// entrano direttamente in scaletta. Stessa card, scaletta diversa per ogni
// utente: la stazione si avvicina ai gusti senza tradire il tema.
// Se la stazione dichiara un tag genere (def.genre) il pool si arricchisce
// coi top artisti/tracce del tag su Last.fm + Deezer — la query YT da sola
// ("<genere> hits") restituiva hit generiche fuori tema.
// Quanti tag voluti collimano coi tag dell'artista, con match normalizzato e
// substring ("italian trap" ↔ "trap"): i tag Last.fm non sono uniformi.
function wantHits(artistTags: string[], want: string[]): number {
  const at = artistTags.map(normTag);
  return want.filter((w) => at.some((x) => x === w
    || (x.length > 2 && w.length > 2 && (x.includes(w) || w.includes(x))))).length;
}

// Versione stretta: il tag dell'artista deve essere ALMENO specifico quanto
// il wanted ('pop' come genere PRIMARIO non copre 'italian pop' — è il
// genere-ombrello, non la prova che sei pop italiano). Serve quando il tag
// è un'etichetta autorevole (iTunes primaryGenre): l'artista è nel tema se
// il suo genere principale È il tema o ne è un sottogenere.
function wantHitsStrict(artistTags: string[], want: string[]): number {
  const at = artistTags.map(normTag);
  return want.filter((w) => at.some((x) => x === w
    || (x.length > 2 && w.length > 2 && x.includes(w)))).length;
}

// Quanti tag DELL'ARTISTA collimano col tema: conta le prove dal lato
// artista, non i wanted coperti — 'electronic' + 'dance' nella stessa
// nuvola valgono 2 segnali indipendenti (la concordanza della nuvola).
const artistHits = (artistTags: string[], want: string[]): number =>
  artistTags.filter((x) => wantHits([x], want) > 0).length;

// Etichette ombrello: classificazioni larghe condivise da tante stazioni
// ('electronic' su Tinashe non la rende techno, 'pop' su Måneskin non è la
// prova che è pop italiano). I wantTag NON ombrello sono la "prova
// specifica" che salva un artista col primario fuori tema.
const UMBRELLA_TAGS = new Set([
  'pop', 'dance', 'electronic', 'electronica', 'edm', 'hip hop', 'rap', 'rock',
  'alternative', 'indie', 'soul', 'rnb', 'r b', 'jazz', 'folk', 'country',
  'reggae', 'metal', 'punk', 'classical', 'latin', 'world', 'worldwide',
  'soundtrack', 'blues', 'funk', 'italian', 'dance pop', 'urban', 'new wave',
]);

// Scene/nicchie che "contengono" parole-tema senza esserne sottogeneri:
// 'indian pop' non è pop da Festa, 'children's music' non è pop da classifica,
// 'hindi filmi' non è pop italiano. Se un tag-scena dell'artista NON è a sua
// volta richiesto dal tema, squalifica l'artista anche quando un'altra
// etichetta collima per sottostringa (è il veto che chiude il leak Bollywood).
// Junk universale: fuori tema in QUALSIASI paese (compilation, karaoke, kids).
const OFF_THEME_JUNK = /\b(children|kids|toddler|nursery|lullab\w*|karaoke|tribute)\b/i;
// Scene regionali: mainstream nel loro mercato, leak altrove. Il veto si
// calibra su settings.country — in India Bollywood È il pop locale, non rumore.
const OFF_THEME_REGIONAL: [RegExp, string[]][] = [
  [/\b(bollywood|punjabi|bhangra|desi|filmi|hindi|tamil|telugu|kollywood|tollywood)\b/i, ['IN', 'PK', 'BD', 'LK', 'NP', 'BT', 'MV']],
];
const sceneVeto = (artistTags: string[], want: string[]): boolean => {
  const cc = (getSettings().country ?? 'IT').toUpperCase();
  return artistTags.some((x) => {
    if (wantHits([x], want) > 0) return false; // la scena È il tema richiesto
    if (OFF_THEME_JUNK.test(x)) return true;
    return OFF_THEME_REGIONAL.some(([re, home]) => re.test(x) && !home.includes(cc));
  });
};

// Seconda chance MusicBrainz per gli artisti in procinto di cadere dal gate:
// il primaryGenre iTunes è uno solo e perde sfumature (Vasco iTunes='Rock' —
// fuori da "Italiana" — mentre MB lo tagga italian/pop/singer-songwriter).
// Bounded: ≤cap lookup, pacing 1 req/s interno, cache artist_genres perenne.
async function mbSecondChance(fails: Candidate[], tags: Map<string, string[]>, cap = 10): Promise<void> {
  for (const c of fails.slice(0, cap)) {
    const a = norm(c.artist);
    const mb = await mbArtistTags(c.artist).catch(() => [] as string[]);
    if (mb.length) tags.set(a, [...(tags.get(a) ?? []), ...mb]);
  }
}

// Gate di fedeltà al tema, condiviso da stazioni di genere e radio di genere.
// Semi 'tag'/'tagtracks' inclusi (il catalogo Deezer per-genere è un ombrello
// largo: 'electro' semina dance-pop, 'rock' in Italia semina rap). 'tilt'
// esente: già verificato ≥2 tag a monte.
//   · GENERE (genre valorizzato): primario iTunes = verdetto autorevole —
//     'r&b/soul' primario non è techno nemmeno se MusicBrainz gli regala un
//     'electronic' nella nuvola (Tinashe). Match STRICT sul primario ('pop'
//     primario non copre 'italian pop'); senza primario serve prova specifica
//     (tag NON-ombrello) o nuvola concorde (≥2 prove). Veto di primario
//     irrevocabile: non rientra nemmeno col pool tirato (hardOut).
//   · SENZA genere (mood): basta 1 hit di nuvola + niente veto di scena.
// Artista senza ALCUNA classificazione: passa (beneficio del dubbio) — tranne
// se il primario noto lo dichiara fuori tema.
async function genreGate(
  cands: Candidate[],
  tags: Map<string, string[]>,
  prim: Map<string, string>,
  wantTags: string[],
  genre: string | undefined,
  preScore: (c: Candidate) => number,
): Promise<{ gated: Candidate[]; hardOut: Set<string> }> {
  const spec = wantTags.filter((w) => !UMBRELLA_TAGS.has(normTag(w)));
  if (genre) {
    // Lookup primario solo dove è DECISIVO: chi ha già la prova specifica
    // (spec-hit) passa al gate a prescindere — verificarlo è spesa inutile.
    // Gli altri si verificano per pre-score; la coda iTunes è un pool da 3
    // (~0.7s cad.) quindi ogni lookup risparmiato sono secondi veri.
    const need = [...cands]
      .filter((c) => artistHits(tags.get(norm(c.artist)) ?? [], spec) < 1)
      .sort((a, b) => preScore(b) - preScore(a))
      .slice(0, 24);
    await mapLimit(need, 6, async (c) => {
      const a = norm(c.artist);
      if (!prim.has(a)) {
        const p = await itunesArtistGenre(c.artist).catch(() => null);
        if (p) prim.set(a, p);
      }
    });
  }
  // Seconda chance prima di scartare: primaryGenre iTunes 'rock' non dice
  // che Vasco è anche 'italian' — MusicBrainz sì (solo sui drop-bound).
  await mbSecondChance(cands.filter((c) => {
    if (c.sources.has('tilt')) return false;
    const a = norm(c.artist);
    const at = tags.get(a) ?? [];
    if (!at.length || sceneVeto(at, wantTags)) return false;
    if (!genre) return wantHits(at, wantTags) === 0;
    if (artistHits(at, spec) >= 1) return false;              // già prova specifica
    const p = prim.get(a);
    if (p && wantHitsStrict([p], wantTags) >= 1) return false; // primario nel tema
    return true;                                             // drop-bound: MB può salvare
  }), tags);
  const hardOut = new Set<string>();
  const gated = cands.filter((c) => {
    const a = norm(c.artist);
    const at = tags.get(a) ?? [];
    const p = genre ? prim.get(a) : undefined;
    // Senza nuvola di tag il veto primario decide da solo quando c'è:
    // 'pop'/'alternative' iTunes su una stazione techno = fuori tema
    // certificato anche se il lookup completo è fallito a mezza via.
    if (!at.length) {
      if (p && wantHitsStrict([p], wantTags) < 1) { hardOut.add(c.key); return false; }
      return true; // davvero non classificato: la fonte decide
    }
    if (sceneVeto(at, wantTags)) return false;
    if (c.sources.has('tilt')) return true;
    if (genre) {
      if (artistHits(at, spec) >= 1) return true;
      if (p) {
        if (wantHitsStrict([p], wantTags) < 1) { hardOut.add(c.key); return false; }
        return true;
      }
      return artistHits(at, wantTags) >= 2;
    }
    return wantHits(at, wantTags) >= 1;
  });
  return { gated, hardOut };
}

async function stationQuery(u: number, def: StationDef, prev?: TrackRef[]): Promise<TrackRef[]> {
  const t = tasteCtx(u);
  const map = new Map<string, Candidate>();
  const wantTags = STATION_TAGS[def.id] ?? (def.genre ? [def.genre] : undefined);
  // Catalogo Last.fm dei tag tema: artisti e brani di punta (semi di qualità).
  // Stazioni di genere → il tag dichiarato (def.genre); mood/decennio → i
  // primi tag del tema ('energetic'/'workout' per Energia, '80s' per Anni '80):
  // la sola query YT ("workout hits") restituiva soprattutto canali-megamix.
  // Artisti del tag ordinati per rilevanza+gusti → i loro top Deezer entrano
  // come 'tag' e concorrono allo scoring coi risultati della query.
  // Primo tag extra di STATION_TAGS come secondo seme: più varietà dentro il
  // tema ("soundtrack" da sola monopolizzava Bollywood → + 'score').
  const seedTags = def.genre
    ? [def.genre, ...(wantTags ?? []).filter((x) => x !== def.genre)].slice(0, 2)
    : (wantTags ?? []).slice(0, 2);
  for (const stag of seedTags) {
    const [tagArtists, tagTracks] = await Promise.all([
      tagTopArtists(stag).catch(() => [] as string[]),
      tagTopTracks(stag).catch(() => [] as { title: string; artist: string }[]),
    ]);
    tagTracks.slice(0, seedTags.length > 1 ? 7 : 12).forEach((tr, i) => addCand(map, tr.title, tr.artist, 'tagtracks', { rank: i, taste: t }));
    const ranked = tagArtists.slice(0, 16)
      .map((a, i) => ({ a, s: 1 / (1 + i) + Math.max(0, (t.artistW.get(norm(a)) ?? 0) / t.maxA) }))
      .sort((x, y) => y.s - x.s).slice(0, seedTags.length > 1 ? 5 : 8);
    await mapLimit(ranked, 4, async ({ a, s }) => {
      for (const tr of (await deezerArtistTop(a).catch(() => [])).slice(0, 2)) {
        addCand(map, tr.title, tr.artist, 'tag', { sim: s, taste: t });
      }
    });
  }
  const res = await searchSongs(def.query ?? `${def.genre} hits`).catch(() => [] as TrackRef[]);
  res.slice(0, 30).forEach((r, i) => addCand(map, r.title, r.artist, 'query', { videoId: r.videoId, thumbnail: r.thumbnail, durationS: r.durationS, rank: i, taste: t }));
  if (def.genre) {
    // Seconda query con altra formulazione: '<genere> music' attinge risultati
    // diversi da '<genere> hits' — i pool di nicchia si allargano (e 'music'
    // attrae tracce, 'hits' attrae compilation).
    const res2 = await searchSongs(`${def.genre} music`).catch(() => [] as TrackRef[]);
    res2.slice(0, 20).forEach((r, i) => addCand(map, r.title, r.artist, 'query', { videoId: r.videoId, thumbnail: r.thumbnail, durationS: r.durationS, rank: 30 + i, taste: t }));
  }
  if (wantTags?.length) {
    // Artisti del profilo i cui tag collimano col tema → i loro top brani
    // entrano come 'tilt' (scoring + dedup li mescolano nel ranking).
    // Stazione di genere: servono ≥2 tag collimanti — un 'jazz' marginale su
    // un'artista pop non basta, o entrano hit fuori tema (preferiti d'altro
    // genere nella stazione jazz). Mood/decennio restano a 1 (larghezza voluta).
    const needed = def.genre ? 2 : 1;
    const prof = tasteProfile(u, 'artist').filter((r) => r.weight > 1).slice(0, 18).map((r) => r.value);
    const matched: string[] = [];
    await mapLimit(prof, 6, async (a) => {
      const at = await artistGenreTags(a).catch(() => [] as string[]);
      if (wantHits(at, wantTags) >= needed) matched.push(a);
    });
    await mapLimit(shuffle(matched).slice(0, 4), 3, async (a) => {
      for (const tr of (await deezerArtistTop(a).catch(() => [])).slice(0, 2)) {
        addCand(map, tr.title, tr.artist, 'tilt', { taste: t });
      }
    });
  }
  let cands = applyPrevCands([...map.values()].filter((c) => candOk(t, c)), prevOf(prev), 18);
  // Pre-score economico (fonte+rank, niente rete): ordina CHI vale un lookup
  // — su pool gonfiati dal refill verificare tutti sforava i 45s del telefono.
  const preScore = (c: Candidate) =>
    (c.rank != null ? 1 - Math.min(1, c.rank / 40) : 0)
    + (c.sources.has('tag') || c.sources.has('tagtracks') ? 1 : 0)
    + (c.sources.has('seed') || c.sources.has('tilt') ? 0.8 : 0)
    + (c.sources.has('rel') ? 0.4 : 0)
    + (c.sources.has('query') ? 0.25 : 0)
    + (c.sources.has('upn') ? 0.15 : 0)
    - (c.seen ? 0.5 : 0); // i lookup vanno prima ai freschi
  // Affinità coi gusti anche dentro il tema: a parità di query salgono gli
  // artisti nei generi che l'utente ama e scendono quelli che skippa.
  // tags/prim vivono FUORI da rankAndScore: il refill re-score riusa i lookup
  // già fatti (cache condivisa, non si pagano due volte).
  let tags = new Map<string, string[]>();
  const prim = new Map<string, string>();
  const rankAndScore = async () => {
    tags = await artistTagsOf([...cands].sort((a, b) => preScore(b) - preScore(a)).map((c) => c.artist));
    // Artista senza ALCUNA classificazione (iTunes/MB/ID3/Last.fm muti): il
    // gate lo lascia passare, ma sulla stazione di genere paga un malus —
    // quando iTunes rate-limita (blocco 10min) o l'artista è minore, un
    // brano fuori tema non deve pareggiare uno verificato. È la falla per
    // cui in "Techno" entravano jazz e pop: nessuna info → passaggio libero
    // E stesso punteggio.
    const unverified = (c: Candidate): boolean =>
      !!def.genre && !c.sources.has('tag') && !c.sources.has('tagtracks') && !c.sources.has('tilt')
      && !(tags.get(norm(c.artist)) ?? []).length;
    if (wantTags?.length && def.group !== 'decennio') {
      // Fedeltà al tema (genreGate condiviso con la radio di genere): fonti
      // nate dal tag sempre dentro; le altre solo se i tag/genere dell'artista
      // confermano il tema — i tag arrivano da Last.fm, iTunes, MusicBrainz e
      // genere ID3, quindi il gate vale anche senza chiave (e copre i MOOD:
      // Bollywood fuori da "Festa", stock/AI fuori da "Chill"). Artista senza
      // info: passa. I decenni non hanno un genere da verificare: lì il gate
      // sarebbe solo un costo. Se il filtro svuotasse troppo la scaletta si
      // ripiega sul pool intero — tranne i veto di primario (hardOut): meglio
      // una scaletta corta a tema che lunga fuori tema.
      const { gated, hardOut } = await genreGate(cands, tags, prim, wantTags, def.genre, preScore);
      if (gated.length >= 8) cands = gated;
      else {
        const kept = cands.filter((c) => !hardOut.has(c.key));
        if (kept.length) cands = kept;
      }
      if (process.env.MH_AUDIT_TAGS) {
        const withT = cands.filter((c) => (tags.get(norm(c.artist)) ?? []).length).length;
        console.log(`[station:${def.id}] cands=${cands.length} gated=${gated.length} hardOut=${hardOut.size} tagged=${withT} untagged=${cands.length - withT}`);
        for (const c of cands.slice(0, 25)) {
          const a = norm(c.artist);
          const at = tags.get(a) ?? [];
          const hit = at.length ? wantHits(at, wantTags) : -1;
          console.log(`  ${c.artist} | tags=[${at.join(',')}] hit=${hit} prim=${prim.get(a) ?? '-'} src=${[...c.sources].join('+')}${c.seen ? ' SEEN' : ''}`);
        }
      }
    }
    return freshFirst(cands.map((c) => {
      const a = norm(c.artist);
      const s = (c.rank != null ? 1 - c.rank / 30 : 0)
        + Math.max(-1, Math.min(1, (t.artistW.get(a) ?? 0) / t.maxA)) * 1.1
        + (c.sources.has('tilt') ? 0.9 : 0)
        + (c.sources.has('tag') || c.sources.has('tagtracks') ? 0.8 : 0)
        + (c.sources.has('upn') ? 0.5 : 0)
        + tagAffinity(t, tags.get(a) ?? []) * 0.7
        + trackAff(t, c.artist, c.title) * 0.4
        + (unverified(c) ? -0.7 : 0)
        // Stagionali in fondo: a dicembre YouTube allaga le query di genere
        // di musica natalizia e la stazione Rock si riempiva di 'Happy Xmas'
        // (osservato in audit reale). Malus forte, non filtro: restano ultima
        // spiaggia se il pool non ha altro.
        + (isSeasonalTitle(c.title) ? -2.5 : 0);
      return { c, s };
    }).sort((a, b) => b.s - a.s));
  };
  let scored = await rankAndScore();
  // Ricarica via upNext se il pool filtrato è scarso (senza chiave Last.fm i
  // semi tag mancano e la query ripulita dai canali-junk lascia poco): i
  // correlati dei migliori brani risolti portano canzoni reali dello stesso tema.
  // Un giro basta: il gate corre PRIMA del refill, quindi i correlati ereditano
  // il tema dei sopravvissuti (e un secondo giro sforava il timeout del client).
  if (scored.length < 14) {
    const early = scored.slice(0, 10);
    await resolveVideoIds(early.map((x) => x.c), 10, 8000);
    const seen = new Set(cands.map((c) => c.key));
    let added = 0;
    // Due canali di correlato sui SOPRAVVISSUTI al gate (a tema per costruzione):
    // · upNext dei brani risolti — correlati di traccia (larghezza)
    // · artisti Deezer affini → loro top — correlati di ARTISTA: su nicchie
    //   tirate è il canale che porta techno vera (l'upNext di un dance-pop
    //   seed deriva al pop, il related di HUGEL resta house/electro)
    await mapLimit(early.filter((x) => x.c.videoId).slice(0, 3), 2, async (x) => {
      for (const u of await upNext(x.c.videoId!).catch(() => [] as TrackRef[])) {
        const k = key(u.artist, u.title);
        if (!seen.has(k)) {
          seen.add(k);
          addCand(map, u.title, u.artist, 'upn', { videoId: u.videoId, thumbnail: u.thumbnail, durationS: u.durationS, taste: t });
          added++;
        }
      }
    });
    await mapLimit(early.filter((x) => !x.c.artist.includes(',')).slice(0, 3), 2, async (x) => {
      for (const rel of (await deezerRelatedArtists(x.c.artist).catch(() => [] as string[])).slice(0, 4)) {
        for (const tr of (await deezerArtistTop(rel).catch(() => [])).slice(0, 2)) {
          const k = key(tr.artist, tr.title);
          if (!seen.has(k)) { seen.add(k); addCand(map, tr.title, tr.artist, 'rel', { taste: t }); added++; }
        }
      }
    });
    if (added) {
      cands = applyPrevCands([...map.values()].filter((c) => candOk(t, c)), prevOf(prev), 18);
      scored = await rankAndScore();
    }
  }
  // Veto di confine: il prefetch del primario copre il top per pre-score —
  // un correlato di coda senza tag entrerebbe "non classificato" anche con
  // primario pop. Solo chi è in zona scaletta (top-25 = target 20 + slack) E
  // ancora senza classificazione paga un lookup, con budget duro ~8s: la coda
  // iTunes è seriale — oltre il budget gli scoperti restano col malus
  // 'unverified' invece di sforare il timeout del client.
  if (def.genre && wantTags?.length) {
    const needPrim: string[] = [];
    {
      const seenA = new Set<string>();
      for (const x of scored.slice(0, 25)) {
        const a = norm(x.c.artist);
        if (seenA.has(a) || (tags.get(a) ?? []).length || prim.has(a)) continue;
        seenA.add(a); needPrim.push(x.c.artist);
      }
    }
    const deadline = Date.now() + 8000;
    await mapLimit(needPrim.slice(0, 15), 4, async (name) => {
      if (Date.now() > deadline) return;
      const p = await itunesArtistGenre(name).catch(() => null);
      if (p) prim.set(norm(name), p);
    });
    scored = scored.filter((x) => {
      const a = norm(x.c.artist);
      if ((tags.get(a) ?? []).length) return true;       // con tag ha già deciso il gate
      const p = prim.get(a);
      return !p || wantHitsStrict([p], wantTags) >= 1;    // primario noto fuori tema → fuori
    });
  }
  const best = scored.slice(0, 30);
  await resolveVideoIds(best.map((x) => x.c), 30, 12000);
  const byArtist = new Map<string, Candidate[]>();
  for (const { c } of best.filter((x) => x.c.videoId)) {
    const a = norm(c.artist);
    const l = byArtist.get(a) ?? [];
    if (l.length < 2) { l.push(c); byArtist.set(a, l); }
  }
  return dedupBase(roundRobin(windowShuffle([...byArtist.values()], 4))).slice(0, 20).map(toRef);
}

export async function stationTracks(u: number, stationId: string, prev?: TrackRef[]): Promise<TrackRef[]> {
  const ex = prevOf(prev);
  switch (stationId) {
    case 'preferiti': {
      // I like che ascolti fino in fondo salgono, quelli che ormai salti scendono:
      // ordine per affinità con rumore casuale (stessa radio, scaletta diversa).
      // Dedup su titolo base: like remoto e file locale della stessa canzone
      // (o remaster) non occupano due posizioni.
      const aff = trackAffinity(u);
      const seenB = new Set<string>();
      const all = applyPrev([...listTracks(u).filter((t) => t.liked), ...remoteLikes(u).map((r) => toRef(r))]
        .map((t) => ({ t, s: (aff.get(key(t.artist, t.title)) ?? aff.get(baseKey(t.artist, t.title)) ?? 0) + Math.random() * 2 }))
        .sort((a, b) => b.s - a.s)
        .map((x) => x.t), ex, 20)
        .filter((t) => { const k = baseKey(t.artist, t.title); if (seenB.has(k)) return false; seenB.add(k); return true; });
      return all.length ? all : stationForYou(u, prev);
    }
    case 'per-te': return stationForYou(u, prev);
    case 'novita-te': return stationNovita(u, prev);
    case 'scoperte': return applyPrev(stationFilter((await suggest(u, 30)).map(toRef), u), ex, 20);
    case 'classifiche': return applyPrev(stationFilter(await charts(getSettings().country).catch(() => [] as TrackRef[]), u), ex, 20);
    default: {
      const def = STATIONS.find((s) => s.id === stationId);
      if (!def || (!def.query && !def.genre)) return stationForYou(u, prev);
      return stationQuery(u, def, prev);
    }
  }
}

// Continuazione della radio infinita: upNext del brano corrente filtrato e
// riordinato sui gusti, con un'ancora al seme della stazione per non derivare
// verso il popolare. ctx: 'radio:artist:<nome>' | 'radio:genre:<tag>' | 'station:<id>'.
export async function stationContinue(u: number, videoId: string, artist: string, ctxStr?: string): Promise<TrackRef[]> {
  const ups = await upNext(videoId).catch(() => [] as TrackRef[]);
  if (!ups.length) return [];
  const t = tasteCtx(u);
  const fresh = stationFilterCtx(ups, t);
  let seedArtist = '';
  let wantTags: string[] = [];
  if (ctxStr?.startsWith('radio:artist:')) seedArtist = ctxStr.slice(13);
  else if (ctxStr?.startsWith('radio:genre:')) wantTags = [ctxStr.slice(12)];
  else if (ctxStr?.startsWith('station:')) {
    wantTags = STATION_TAGS[ctxStr.slice(8)] ?? [];
    // Stazione personale (senza tema fisso): l'ancora è il profilo stesso —
    // i tag che pesano di più nei gusti. Senza, la radio infinita deriva
    // verso il popolare a ogni continuazione.
    if (!wantTags.length) {
      wantTags = [...t.tagW.entries()]
        .filter(([, w]) => w > 0.5)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([x]) => x);
    }
  }
  const tagMap = wantTags.length
    ? await artistTagsOf(fresh.map((x) => x.artist), fresh.length)
    : new Map<string, string[]>();
  const scored = fresh.map((c, i) => {
    const a = norm(c.artist);
    let s = Math.max(-1, Math.min(1, (t.artistW.get(a) ?? 0) / t.maxA)) * 1.1
      + trackAff(t, c.artist, c.title) * 0.5
      + (1 - i / Math.max(1, ups.length)) * 0.35; // il rank upNext resta un segnale
    if (seedArtist && artistNameContained(seedArtist, c.artist)) s += 1.3;
    if (artistNameContained(artist, c.artist)) s += 0.7; // resta vicino a ciò che suona
    // Ancora al tema con match substring ("italian trap" ↔ "trap"): il match
    // esatto lasciava derivare le radio di genere a ogni continuazione.
    if (wantTags.length) s += wantHits(tagMap.get(a) ?? [], wantTags) ? 0.9 : -0.35;
    return { c, s };
  }).sort((a, b) => b.s - a.s);
  const out: TrackRef[] = [];
  const perArtist = new Map<string, number>();
  const used = new Set<string>();
  for (const { c } of windowShuffle(scored, 4)) {
    const a = norm(c.artist);
    const bk = baseKey(c.artist, c.title);
    if ((perArtist.get(a) ?? 0) >= 2 || used.has(bk)) continue;
    perArtist.set(a, (perArtist.get(a) ?? 0) + 1);
    used.add(bk);
    out.push(c);
    if (out.length >= 15) break;
  }
  return out;
}

// ---- Radio dinamiche: da un artista o da un genere/tag, generate al volo ----

// Composizione comune: scoring sui gusti, poi interlaccio. Il seed artista
// tiene ~1/3 della scaletta DISTRIBUITA (non solo in testa) — "Radio di X"
// senza X in coda non è una radio di X. I simili seguono la forza del segnale
// e l'affinità coi tuoi tag, con ordine a finestre mescolate.
async function finalizeRadio(map: Map<string, Candidate>, u: number, seedArtist?: string, prev?: TrackRef[], gate?: { genre: string; wantTags: string[] }, taste?: TasteCtx): Promise<TrackRef[]> {
  const dbg = process.env.MH_AUDIT_TAGS ? (s: string) => console.log(`[radio] ${s} @${((Date.now() - t0) / 1000).toFixed(1)}s`) : () => {};
  const t0 = Date.now();
  const t = taste ?? tasteCtx(u);
  let cands = applyPrevCands([...map.values()].filter((c) => candOk(t, c)), prevOf(prev), 26);
  dbg(`cands=${cands.length} → artistTagsOf`);
  const tags = await artistTagsOf(cands.map((c) => c.artist), 24);
  dbg(`tags ok (${tags.size}) → score`);
  const prim = new Map<string, string>();
  const radioPre = (c: Candidate) => Math.min(1, (c.sim ?? 0) / 2.5) + Math.max(0, (t.artistW.get(norm(c.artist)) ?? 0) / t.maxA);
  const applyGate = async () => {
    if (!gate?.wantTags.length) return;
    // Stesso gate delle stazioni di genere: senza, i semi 'tag'/'tagtracks'
    // del catalogo Deezer ('rock' in Italia = rap/pop dei chart locali)
    // entrano in scaletta libera. Soglia 10 su target 30 (stazioni usano 8/20).
    const { gated, hardOut } = await genreGate(cands, tags, prim, gate.wantTags, gate.genre, radioPre);
    dbg(`gate: ${cands.length}→${gated.length} hardOut=${hardOut.size}`);
    if (gated.length >= 10) cands = gated;
    else {
      const kept = cands.filter((c) => !hardOut.has(c.key));
      if (kept.length) cands = kept;
    }
  };
  await applyGate();
  const unverified = (c: Candidate): boolean =>
    !!gate && !c.sources.has('tag') && !c.sources.has('tagtracks')
    && !(tags.get(norm(c.artist)) ?? []).length;
  const seedN = seedArtist ? norm(seedArtist) : '';
  const scoreAll = () => cands.map((c) => {
    const a = norm(c.artist);
    const isSeed = !!(seedN && artistNameContained(seedN, c.artist));
    const s =
      (isSeed ? 2.2 : 0) +
      Math.min(1, (c.sim ?? 0) / 2.5) * 0.9 +
      Math.max(-1, Math.min(1, (t.artistW.get(a) ?? 0) / t.maxA)) * 1.0 +
      tagAffinity(t, tags.get(a) ?? []) * 0.7 +
      trackAff(t, c.artist, c.title) * 0.4 +
      (unverified(c) ? -0.7 : 0);
    return { c, s, isSeed };
  }).sort((a, b) => b.s - a.s);
  let scored = scoreAll();
  // Pool deterministico → Rigenera senza fresco = stessa scaletta. Si ricarica
  // solo quando i freschi non coprono l'ossatura della scaletta (15 su ~30 —
  // la coda seen colma il resto): correlati dei sopravvissuti al gate, upNext
  // dei top risolti + artisti Deezer affini, stesso tema per costruzione.
  if (gate && scored.filter((x) => !x.c.seen).length < 15) {
    dbg(`fresh=${scored.filter((x) => !x.c.seen).length} <15 → refill`);
    const early = scored.slice(0, 10);
    await resolveVideoIds(early.map((x) => x.c), 10, 8000);
    const seenK = new Set(cands.map((c) => c.key));
    await mapLimit(early.filter((x) => x.c.videoId).slice(0, 3), 2, async (x) => {
      for (const u2 of await upNext(x.c.videoId!).catch(() => [] as TrackRef[])) {
        const k = key(u2.artist, u2.title);
        if (!seenK.has(k)) {
          seenK.add(k);
          addCand(map, u2.title, u2.artist, 'upn', { videoId: u2.videoId, thumbnail: u2.thumbnail, durationS: u2.durationS, taste: t });
        }
      }
    });
    await mapLimit(early.filter((x) => !x.c.artist.includes(',')).slice(0, 3), 2, async (x) => {
      for (const rel of (await deezerRelatedArtists(x.c.artist).catch(() => [] as string[])).slice(0, 4)) {
        for (const tr of (await deezerArtistTop(rel).catch(() => [])).slice(0, 2)) {
          const k = key(tr.artist, tr.title);
          if (!seenK.has(k)) { seenK.add(k); addCand(map, tr.title, tr.artist, 'rel', { taste: t }); }
        }
      }
    });
    cands = applyPrevCands([...map.values()].filter((c) => candOk(t, c)), prevOf(prev), 26);
    await applyGate();
    // I nuovi arrivati non hanno tag (artistTagsOf non gira due volte): il
    // gate li valuta via primario; chi resta non classificato paga il malus.
    scored = scoreAll();
  }
  if (gate?.wantTags.length) {
    // Veto di confine (come stationQuery): i prim prefettchi coprono il top —
    // un artista di coda senza tag entrerebbe non classificato anche col
    // primario pop. Solo zona-scaletta (top-35) e senza classificazione,
    // budget duro ~8s (coda iTunes pool-3).
    const needPrim: string[] = [];
    {
      const seenA = new Set<string>();
      for (const x of scored.slice(0, 35)) {
        const a = norm(x.c.artist);
        if (seenA.has(a) || (tags.get(a) ?? []).length || prim.has(a)) continue;
        seenA.add(a); needPrim.push(x.c.artist);
      }
    }
    const deadline = Date.now() + 8000;
    await mapLimit(needPrim.slice(0, 15), 4, async (name) => {
      if (Date.now() > deadline) return;
      const p = await itunesArtistGenre(name).catch(() => null);
      if (p) prim.set(norm(name), p);
    });
    scored = scored.filter((x) => {
      const a = norm(x.c.artist);
      if ((tags.get(a) ?? []).length) return true;
      const p = prim.get(a);
      return !p || wantHitsStrict([p], gate.wantTags) >= 1;
    });
  }
  const best = freshFirst(scored).slice(0, 45);
  dbg(`score ok → resolve ${best.filter((x) => !x.c.videoId).length} missing`);
  await resolveVideoIds(best.map((x) => x.c), 45, 22000);
  dbg(`resolve ok: ${best.filter((x) => x.c.videoId).length}/${best.length} → emit`);
  const ok = best.filter((x) => x.c.videoId);
  const seedQ = dedupBase(shuffle(ok.filter((x) => x.isSeed).map((x) => x.c))).slice(0, 9);
  const byArtist = new Map<string, Candidate[]>();
  for (const x of ok.filter((x) => !x.isSeed)) {
    const a = norm(x.c.artist);
    const l = byArtist.get(a) ?? [];
    if (l.length < 3) { l.push(x.c); byArtist.set(a, l); }
  }
  // Bucket ordinati per score del miglior candidato, finestre mescolate
  const bucketScore = new Map<string, number>();
  for (const x of ok) bucketScore.set(x.c.key, x.s);
  const buckets = windowShuffle(
    [...byArtist.values()].sort((a, b) => (bucketScore.get(b[0].key) ?? 0) - (bucketScore.get(a[0].key) ?? 0)), 4);
  const restQ = dedupBase(roundRobin(buckets));
  // Seed distribuito ~1 ogni 3 posizioni: in testa e mai solo in testa.
  const out: Candidate[] = [];
  let ri = 0;
  while (out.length < 30 && (seedQ.length || ri < restQ.length)) {
    if (seedQ.length && (out.length === 0 || out.length % 3 === 2)) out.push(seedQ.shift()!);
    else if (ri < restQ.length) out.push(restQ[ri++]);
    else if (seedQ.length) out.push(seedQ.shift()!);
    else break;
  }
  return out.map(toRef);
}

// "Radio di X": i suoi top brani (~30% della scaletta) + i simili da
// Deezer + Last.fm + i tuoi co-ascolti, ordinati per forza e gusti.
export async function radioForArtist(u: number, name: string, prev?: TrackRef[]): Promise<TrackRef[]> {
  const taste = tasteCtx(u);
  const map = new Map<string, Candidate>();
  for (const tr of (await deezerArtistTop(name).catch(() => [])).slice(0, 10)) {
    addCand(map, tr.title, tr.artist, 'seed', { taste });
  }
  const [dz, lf] = await Promise.all([
    deezerRelatedArtists(name).catch(() => [] as string[]),
    lastfmSimilarArtists(name).catch(() => [] as string[]),
  ]);
  const simRank = new Map<string, number>();
  const simOrig = new Map<string, string>();
  const bump = (list: string[], w: number) => list.forEach((s, i) => {
    const k = norm(s);
    if (k) { simRank.set(k, (simRank.get(k) ?? 0) + w / (1 + i)); if (!simOrig.has(k)) simOrig.set(k, s); }
  });
  bump(dz, 1); bump(lf, 1.2);
  // Chi ascolti insieme al seed sale di più: il segnale personale vince.
  // artist_cooc è in forma norm — il nome reale (per le API) viene dagli eventi.
  const raw = artistRawNames(u);
  bump(cooccurring(u, name, 4).map((c) => raw.get(c) ?? c), 1.5);
  const sims = [...simRank.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  await mapLimit(sims, 4, async ([s, sc]) => {
    for (const tr of (await deezerArtistTop(simOrig.get(s) ?? s).catch(() => [])).slice(0, 3)) {
      addCand(map, tr.title, tr.artist, 'similar', { sim: sc, taste });
    }
  });
  const out = await finalizeRadio(map, u, name, prev, undefined, taste);
  if (out.length >= 5) return out;
  // Fallback: ricerca diretta se le fonti non hanno dato abbastanza
  const ex = prevOf(prev);
  const res = await searchSongs(`${name} best songs`).catch(() => [] as TrackRef[]);
  return stationFilter([...out, ...res.filter((r) => !prevSeen(ex, r) && !out.some((o) => key(o.artist, o.title) === key(r.artist, r.title)))].slice(0, 30), u);
}

// "Radio <genere>": top artisti e top tracce del tag su Last.fm → top Deezer.
// Gli artisti del tag che hai già nei gusti (o co-ascoltati) prendono più slot:
// la radio resta di genere ma parla la tua lingua.
export async function radioForGenre(u: number, tag: string, prev?: TrackRef[]): Promise<TrackRef[]> {
  const t = tasteCtx(u);
  const map = new Map<string, Candidate>();
  const [artists, tracks] = await Promise.all([
    tagTopArtists(tag).catch(() => [] as string[]),
    tagTopTracks(tag).catch(() => [] as { title: string; artist: string }[]),
  ]);
  tracks.slice(0, 15).forEach((tr, i) => addCand(map, tr.title, tr.artist, 'tagtracks', { rank: i, taste: t }));
  // Artisti del tag ordinati per (rilevanza nel tag + peso nei tuoi gusti)
  const ranked = artists.slice(0, 20)
    .map((a, i) => ({ a, s: 1 / (1 + i) + Math.max(0, (t.artistW.get(norm(a)) ?? 0) / t.maxA) }))
    .sort((x, y) => y.s - x.s).slice(0, 12);
  await mapLimit(ranked, 4, async ({ a, s }) => {
    for (const tr of (await deezerArtistTop(a).catch(() => [])).slice(0, 2)) {
      addCand(map, tr.title, tr.artist, 'tag', { sim: s, taste: t });
    }
  });
  if (map.size < 10) {
    const res = await searchSongs(`${tag} hits`).catch(() => [] as TrackRef[]);
    for (const tr of res) addCand(map, tr.title, tr.artist, 'yt', { videoId: tr.videoId, thumbnail: tr.thumbnail, durationS: tr.durationS, taste: t });
  }
  return finalizeRadio(map, u, undefined, prev, { genre: tag, wantTags: STATION_TAGS[tag] ?? [tag] }, t);
}

// ---- Playlist autogenerate (stile Spotify): non sono radio, sono scalette ----
// 'mix' = preferiti + simili interlacciati · 'scoperte' = solo novità sui gusti
// 'top' = le più ascoltate · 'nuove' = uscite recenti · 'liked' = Brani che ti piacciono
// 'artist:<nome>' = mix artista · 'genre:<tag>' = mix di genere (i "Daily Mix")
export async function autoPlaylist(u: number, id: string, prev?: TrackRef[]): Promise<TrackRef[]> {
  if (id.startsWith('artist:')) return radioForArtist(u, id.slice(7), prev);
  if (id.startsWith('genre:')) return radioForGenre(u, id.slice(6), prev);
  const ex = prevOf(prev);
  switch (id) {
    case 'liked': {
      // "Brani che ti piacciono": like locali (added_at DESC) + like remoti
      // (ts DESC), dedup sul titolo BASE — "Song" e "Song (feat. X)" sono la
      // stessa canzone anche se arrivano una dai file e una dagli stream.
      const local = listTracks(u).filter((t) => t.liked) as unknown as TrackRef[];
      const seen = new Set(local.map((t) => baseKey(t.artist, t.title)));
      const unseen = (t: { artist: string; title: string }): boolean => {
        const k = baseKey(t.artist, t.title);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      };
      return applyPrev([...local, ...remoteLikes(u).map(toRef).filter(unseen)], ex, 20);
    }
    case 'top': {
      // "Le tue più ascoltate": affinità reale (play completi pesano più di
      // play interrotti, skip sottraggono) su locali E stream; fallback play_count.
      // trackAffinity è indicizzata su trackBaseKey: la chiave esatta azzera
      // il saldo di ogni titolo con parentesi (remaster/feat./live).
      const aff = trackAffinity(u);
      const local = listTracks(u).filter((t) => t.playCount > 0 || aff.has(baseKey(t.artist, t.title)));
      const seen = new Set(local.map((t) => baseKey(t.artist, t.title)));
      const unseen = (t: { artist: string; title: string }): boolean => {
        const k = baseKey(t.artist, t.title);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      };
      const remote = remoteLikes(u).map(toRef).filter(unseen);
      const streamed = recentlyPlayed(60, u).filter((r) => !r.filePath).filter(unseen);
      const pool = applyPrev([...(local as unknown as TrackRef[]), ...remote, ...streamed], ex, 20);
      const dedup = new Map<string, TrackRef>();
      for (const t of pool) if (!dedup.has(baseKey(t.artist, t.title))) dedup.set(baseKey(t.artist, t.title), t);
      return [...dedup.values()]
        .map((t) => ({ t, s: (aff.get(baseKey(t.artist, t.title)) ?? 0) + ((t as LibraryTrackLike).playCount ?? 0) * 0.5 }))
        .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 40).map((x) => x.t);
    }
    case 'scoperte': return applyPrev(stationFilter((await suggest(u, 30)).map(toRef), u), ex, 20);
    case 'nuove': return stationNovita(u, prev);
    case 'mix':
    default: {
      // "Il tuo mix": i preferiti (locali+remoti) + affini, max 3 per artista
      const liked = applyPrev(shuffle([
        ...listTracks(u).filter((t) => t.liked).map((t) => t as unknown as TrackRef),
        ...remoteLikes(u).map(toRef),
      ]).slice(0, 14), ex, 4);
      const fresh = applyPrev(await stationForYou(u, prev), ex, 18);
      // Dedup su titolo BASE anche qui: "Song" nei preferiti e "Song (Live)"
      // dagli affini sono la stessa canzone — altrimenti il mix la doppia.
      const seen = new Set(liked.map((t) => baseKey(t.artist, t.title)));
      const pool = stationFilter([...liked, ...fresh.filter((t) => !seen.has(baseKey(t.artist, t.title)))], u);
      const byArtist = new Map<string, TrackRef[]>();
      for (const t of pool) {
        const a = norm(t.artist);
        const l = byArtist.get(a) ?? [];
        if (l.length < 3) { l.push(t); byArtist.set(a, l); }
      }
      const out: TrackRef[] = [];
      for (let r = 0; r < 3; r++) for (const b of byArtist.values()) if (b[r]) out.push(b[r]);
      return out.slice(0, 45);
    }
  }
}
