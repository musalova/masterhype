import { STATIONS } from '../../shared/types';
import type { AssistantRequest, AssistantResult, LibraryTrack, RemoteLike, SuggestedTrack, TrackRef, TrendItem } from '../../shared/types';
import { myUserId, isStandalone } from './remote';
import { localTaste, mergeTaste, localSkipKeys, trackBaseKey, localAffinity, localContextBoosts, localCooc, knownLibrary, localRecent } from './localData';
import { normText, normTag, trackKey, junkTrack, artistWeightBlocked, artistBlockedMatch, artistNameContained, isPlaceholderArtist, isSeasonalTitle } from '../../shared/taste';
import { parsePrompt, VIBE_TAGS } from '../../shared/promptParse';
import { spillGenreOf, gcGet, gcHas, gcSet } from './spillGenres';

// Approssimazioni locali delle funzioni "taste" che normalmente calcola il PC
// (suggest, autoplaylist, stazioni, radio, assistente, trends). Con il PC spento
// il telefono ricostruisce risultati ragionevoli da: cache dell'ultima scaletta
// generata dal PC, libreria/likes cachate e ricerca diretta su YouTube.
// Tutto è scope-ato per profilo come il resto dei dati locali.

// ---- cache "ultima scaletta buona" per-profilo (stazioni/autoplaylist) ----
const CK = (id: string) => `mh-auto-cache:u${myUserId()}:${id}`;

export function cachedAuto<T>(id: string): T | null {
  try {
    const raw = localStorage.getItem(CK(id));
    if (!raw) return null;
    return (JSON.parse(raw) as { v: T }).v ?? null;
  } catch { return null; }
}

export function cacheAuto(id: string, v: unknown): void {
  try {
    if (v == null || (Array.isArray(v) && !v.length)) return; // non avvelenare la cache con vuoti
    localStorage.setItem(CK(id), JSON.stringify({ at: Date.now(), v }));
  } catch {}
}

// Cache CON età: le decisioni di freschezza (scaletta di quando?) stanno al chiamante.
export function cachedAutoFull<T>(id: string): { at: number; v: T } | null {
  try {
    const raw = localStorage.getItem(CK(id));
    if (!raw) return null;
    const j = JSON.parse(raw) as { at?: number; v?: T };
    return j?.v != null ? { at: j.at ?? 0, v: j.v } : null;
  } catch { return null; }
}

// Scaletta a PC spento con la freschezza percepita del PC. Sul PC ogni
// apertura genera una scaletta NUOVA; il telefono invece serviva la copia
// cachata di giorni prima ("sempre aggiornata" solo a parole). Ora: cache
// solo se giovane — oltre la soglia si rigenera dalla rete del telefono, e
// la copia vecchia resta l'ultima spiaggia se la generazione non dà niente.
// Il risultato rigenerato si ri-cachea: riaprire subito non ripaga la rete.
export async function stationOfflineFresh(
  ck: string, gen: () => Promise<TrackRef[]>, maxAgeMs = 3 * 3600_000,
): Promise<TrackRef[]> {
  const c = cachedAutoFull<TrackRef[]>(ck);
  const re = c ? refilterCached(c.v) : [];
  if (c && re.length && Date.now() - c.at < maxAgeMs) return re;
  const fresh = await gen().catch(() => null);
  if (fresh?.length) {
    cacheAuto(ck, fresh);
    return fresh;
  }
  return re.length ? re : (fresh ?? []);
}

export function cachedTrends(): TrendItem[] | null {
  try {
    const raw = localStorage.getItem(`mh-trends-cache:u${myUserId()}`);
    return raw ? (JSON.parse(raw) as TrendItem[]) : null;
  } catch { return null; }
}
export function cacheTrends(items: TrendItem[]): void {
  try { if (items.length) localStorage.setItem(`mh-trends-cache:u${myUserId()}`, JSON.stringify(items)); } catch {}
}

// Tag Last.fm che non sono generi veri: mai proporli come mix/radio.
// Unica fonte — Home, Stazioni e Playlist filtravano ciascuna la sua copia.
export const JUNK_TAGS = new Set([
  'seen live', 'favorites', 'favourite', 'favorite', 'love', 'hate', 'my favorite',
  'male vocalists', 'female vocalists', 'all', 'misc', 'other', 'various',
]);
// Filtra una lista di tag/generi: fuori la spazzatura e i duplicati
// case-insensitive ("Pop" e "pop" non devono apparire due volte).
export function cleanTags(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const k = normText(v);
    if (!k || JUNK_TAGS.has(k) || seen.has(k)) continue;
    seen.add(k); out.push(v);
  }
  return out;
}

// ---- helpers ----
const shuffle = <T,>(a: T[]): T[] => {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
};

const dedupe = (list: TrackRef[]): TrackRef[] => {
  const seen = new Set<string>();
  return list.filter((t) => {
    // Chiave artista|titolo come sul PC: lo stesso brano da due upload/videoId
    // diversi è UN candidato — prima la preferenza al videoId lo faceva entrare
    // due volte in scaletta. Il videoId resta solo per le righe senza metadati.
    const k = trackKey(t.artist, t.title) || t.videoId || '';
    if (!k || seen.has(k)) return false;
    seen.add(k); return true;
  });
};

const toRef = (t: LibraryTrack): TrackRef => ({
  videoId: t.videoId, title: t.title, artist: t.artist,
  durationS: t.durationS, thumbnail: t.thumbnail, source: 'ytmusic',
});

/** Brani piaciuti: libreria liked + like remoti non ancora in libreria */
export function likedTracks(library: LibraryTrack[], remoteLikes: RemoteLike[]): TrackRef[] {
  const owned = new Set(library.map((t) => t.videoId).filter(Boolean));
  return dedupe([
    ...library.filter((t) => t.liked).map(toRef),
    ...remoteLikes.filter((r) => !r.videoId || !owned.has(r.videoId))
      .map((r) => ({ ...r, source: 'ytmusic' as const })),
  ]);
}

const ownedVids = (library: LibraryTrack[]) => new Set(library.map((t) => t.videoId).filter(Boolean));
// Possesso per TITOLO BASE come sul PC ("Song (Live)" posseduta copre "Song"):
// il filtro per videoId lasciava passare lo stesso brano da un upload diverso —
// il telefono riproponeva in scoperta ciò che hai già in libreria.
const ownedBaseKeys = (library: LibraryTrack[]) =>
  new Set(library.map((t) => trackBaseKey(t.artist, t.title)));

// Cap condiviso dalla shelf offline: un artista non può occupare tutta la
// proposta. Chiave normalizzata come sul PC ("Artista" e "ARTISTA" contano insieme).
const capPerArtist = <T extends { artist?: string }>(list: T[], cap = 3): T[] => {
  const counts = new Map<string, number>();
  return list.filter((t) => {
    const a = normText(t.artist ?? '');
    const n = counts.get(a) ?? 0;
    if (n >= cap) return false;
    counts.set(a, n + 1);
    return true;
  });
};

// Ultimi ascolti ricostruiti a PC spento: play accodati sul telefono + ultima
// copia dei recenti vista dal PC. Titolo base: live/remaster non aggira il filtro.
function recentKeysOffline(): Set<string> {
  const out = new Set<string>();
  const add = (t: { artist?: string; title?: string }) => {
    if (!t.artist || !t.title) return;
    out.add(trackBaseKey(t.artist, t.title));
  };
  try { for (const t of localRecent(30)) add(t); } catch { /* niente storage */ }
  try {
    const raw = localStorage.getItem(`mh-recent-cache:u${myUserId()}`);
    const cached = raw ? JSON.parse(raw) as TrackRef[] : [];
    if (Array.isArray(cached)) for (const t of cached.slice(0, 30)) add(t);
  } catch { /* cache assente o corrotta */ }
  return out;
}

// ---- Gusti locali: stessa logica del TasteCtx del PC, fonti offline ----
// Pesi artista da localTaste (like/play negativi inclusi), artisti "bloccati"
// solo con segnale deciso (artistWeightBlocked: 1 solo skip non basta) e match
// a parole intere (artistBlockedMatch: "nas" non copre "anastacia"), brani
// skippati/nascosti su titolo base. Normalizzatori: shared/taste (parità PC).

interface LocalTaste { w: Map<string, number>; max: number; blocked: string[]; neg: Set<string> }
function tasteSnapshot(): LocalTaste {
  const rows = tasteRowsOffline('artist');
  return {
    w: new Map(rows.map((r) => [normText(r.value), r.weight])),
    max: Math.max(1, ...rows.map((r) => Math.max(0, r.weight))),
    blocked: rows.filter((r) => artistWeightBlocked(r.weight)).map((r) => normText(r.value)),
    neg: localSkipKeys(),
  };
}
const blockedLocal = (t: LocalTaste, artist: string): boolean =>
  t.blocked.some((b) => artistBlockedMatch(b, artist));

// Pesi di genere/tag per lo scoring: la controparte telefono del 0.25×tag
// del PC. Le righe 'genre' si imparano offline (spillover ID3/iTunes/MB), le
// righe 'tag' arrivano dalla copia del PC — entrambe decadono con la stessa
// formula del PC. I token del genere noto dell'artista (iTunes/MB/ID3 — le
// STESSE fonti del fallback artistGenreTags del PC) fanno da chiave.
function genreTagWeights(): { tagW: Map<string, number>; genreW: Map<string, number>; maxT: number; maxG: number } {
  const tags = tasteRowsOffline('tag');
  const genres = tasteRowsOffline('genre');
  return {
    tagW: new Map(tags.map((r) => [normTag(r.value), r.weight])),
    genreW: new Map(genres.map((r) => [normTag(r.value), r.weight])),
    maxT: Math.max(1, ...tags.map((r) => Math.abs(r.weight))),
    maxG: Math.max(1, ...genres.map((r) => Math.abs(r.weight))),
  };
}

// Affinità genere/tag di un artista — formula speculare a tagAffinity del PC:
// tag a peso pieno, generi a 0.6, normalizzata e clampata. Senza conoscenza
// del genere (artista mai risolto) è neutra: non sposta la classifica.
// Esportata per i test di contratto (è pura).
export function genreTagAff(w: ReturnType<typeof genreTagWeights>, genreStr: string | null): number {
  if (!genreStr) return 0;
  const tokens = genreStr.split(/[|/,]/).map((x) => normTag(x)).filter((x) => x.length > 2);
  if (!tokens.length) return 0;
  let s = 0;
  for (const nx of tokens) s += (w.tagW.get(nx) ?? 0) + (w.genreW.get(nx) ?? 0) * 0.6;
  return Math.max(-1, Math.min(1, s / (tokens.length * Math.max(w.maxT, w.maxG * 0.6))));
}

// Boost di co-ascolto: gli artisti che suonano nella stessa mezz'ora dei tuoi
// top-artisti salgono — il segnale più forte del PC (stationForYou) replicato
// sulle coppie note al telefono (cache PC + compattate + coda pendente).
function coocBoostMap(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of tasteRowsOffline('artist').filter((x) => x.weight > 0).slice(0, 5))
    for (const c of localCooc(r.value, 4)) counts.set(c, (counts.get(c) ?? 0) + 1);
  const mx = Math.max(1, ...counts.values());
  return new Map([...counts].map(([a, n]) => [a, n / mx]));
}

// Tracce del pool con metadati di provenienza: srcN = quante fonti
// indipendenti le hanno proposte (accordo fonti del PC), from = l'artista
// seme che le ha generate (per il "perché te lo propongo").
export type PooledRef = TrackRef & { srcN?: number; from?: string };

// Filtra + riordina col gusto locale: i negativi escono, gli artisti amati
// salgono (il rank della fonte resta un segnale secondario). Dimensioni di
// scoring in parità col PC: peso artista × contesto orario, affinità brano,
// affinità genere/tag, co-ascolti, accordo tra fonti, novità esplicita.
function tasteOrder(list: TrackRef[]): TrackRef[] {
  const t = tasteSnapshot();
  const aff = localAffinity();
  const ctx = localContextBoosts();
  const gtw = genreTagWeights();
  const cooc = coocBoostMap();
  const n = Math.max(1, list.length);
  return dedupe(list)
    .filter((x) => {
      const bk = trackBaseKey(x.artist, x.title);
      // Parità col PC: un artista/brano con peso positivo non è mai spam,
      // anche se il nome contiene parole-tema o suffissi da canale.
      const clean = !junkTrack(x.artist, x.title, x.durationS, {
        artistWeight: t.w.get(normText(x.artist)) ?? 0,
        trackWeight: aff.get(bk) ?? 0,
      });
      return !isPlaceholderArtist(x.artist) && clean
        && !blockedLocal(t, x.artist) && !t.neg.has(bk);
    })
    .map((x, i) => {
      const a = normText(x.artist);
      // Come il PC: peso artista × boost contestuale fascia oraria, affinità
      // del brano (like/skip/completamenti decaduti), rank della fonte.
      const artistS = Math.max(-1, Math.min(1, (t.w.get(a) ?? 0) / t.max)) * (1 + 0.6 * (ctx.get(a) ?? 0)) * 1.2;
      const affS = Math.max(-1, Math.min(1, (aff.get(trackBaseKey(x.artist, x.title)) ?? 0) / 4)) * 0.4;
      // Dimensione genere/tag (0.25 sul PC): il genere noto dell'artista
      // matcha i pesi imparati — una scoperta nel tuo genere batte una fuori.
      const gAff = genreTagAff(gtw, spillGenreOf(a)) * 0.55;
      // Co-ascolti coi top-artisti: cresce chi condivide le tue sessioni.
      const coS = (cooc.get(a) ?? 0) * 0.35;
      // Accordo fonti + novità come sul PC: proposto da più grafi = segnale;
      // mai visto nel profilo = esplorazione premiata un poco.
      const agS = Math.min(2, ((x as PooledRef).srcN ?? 1) - 1) * 0.2;
      const novS = t.w.has(a) ? 0 : 0.12;
      return { x, s: artistS + affS + gAff + coS + agS + novS + (1 - i / n) * 0.3 };
    })
    .sort((a, b) => b.s - a.s)
    .map((x) => x.x);
}

// Ordinamento col gusto dopo aver scaldato la conoscenza di genere: senza
// questo passo i lookup sincroni trovano la cache vuota e la dimensione
// genere/tag resta muta. Budgeted e paced — costo zero a cache calda.
// Tetto di 2.5s all'attesa: senza rete i retry/backoff dei lookup terrebbero
// la generazione appesa per secondi. Le chiamate in volo proseguono comunque
// in background e scrivono la cache condivisa — il prossimo ordinamento
// (anche di pochi secondi dopo) trova i generi già risolti.
async function orderPool(list: TrackRef[], warmBudget = 12): Promise<TrackRef[]> {
  if (list.length) {
    const artists = [...new Set(list.map((x) => x.artist ?? '').filter(Boolean))];
    await Promise.race([
      vibeGenresFor(artists, warmBudget).catch(() => new Map<string, string | null>()),
      new Promise((r) => setTimeout(r, 2500)),
    ]);
  }
  return tasteOrder(list);
}

// Interlaccio familiari/esplorazione come la "stazione per te" del PC:
// gli artisti che NON conosci entrano ogni ~4 posizioni — la bolla non si
// chiude mai del tutto, ma non domina nemmeno. I co-ascolti del log pendente
// contano come familiari (è il segnale più forte anche sul PC).
function interleaveExplore(list: TrackRef[], everyN = 4): TrackRef[] {
  const known = new Set(tasteRowsOffline('artist').filter((r) => r.weight > 0).map((r) => normText(r.value)));
  for (const r of tasteRowsOffline('artist').filter((x) => x.weight > 0).slice(0, 6))
    for (const c of localCooc(r.value, 3)) known.add(c);
  const fam = list.filter((t) => known.has(normText(t.artist)));
  const exp = list.filter((t) => !known.has(normText(t.artist)));
  const out: TrackRef[] = [];
  let fi = 0, ei = 0;
  while (fi < fam.length || ei < exp.length) {
    if (fi < fam.length) {
      out.push(fam[fi++]);
      if (out.length % everyN === 0 && ei < exp.length) out.push(exp[ei++]);
    } else out.push(exp[ei++]);
  }
  return dedupe(out);
}

// ---- Profilo gusti completo, usabile a PC spento ----
// mergeTaste = ultima copia del PC (cache mh-taste-cache per kind) + segnali
// raccolti offline nel frattempo. Senza copia PC (mai pairato / standalone
// puro) si ricostruisce tutto da libreria+segnali locali. I suggerimenti
// autonomi usano SEMPRE questa vista — non solo la libreria cachata.
type TasteRow = { kind: string; value: string; weight: number };
export function tasteRowsOffline(kind: 'artist' | 'tag' | 'genre'): TasteRow[] {
  // L'envelope {at, rows} porta l'ancora temporale dello snapshot: mergeTaste
  // decade da lì. Array legacy (pre-envelope) = fresco per prudenza.
  const read = (k: string): (TasteRow & { at?: number })[] => {
    try {
      const s = localStorage.getItem(`mh-taste-cache:u${myUserId()}:${k}`);
      const j = s ? JSON.parse(s) : null;
      if (Array.isArray(j)) return j as TasteRow[];
      if (j?.rows && Array.isArray(j.rows)) return (j.rows as TasteRow[]).map((r) => ({ ...r, at: j.at }));
      return [];
    } catch { return []; }
  };
  const base = [...read(kind), ...read('all')].filter((r) => r?.kind === kind);
  const merged = mergeTaste(base, kind).filter((r) => r.kind === kind);
  return merged.length ? merged : localTaste(kind);
}

// Artisti del profilo che matchano il prefisso digitato — stessa regola del
// server (handlers[searchSuggest]): prefisso sul nome o su una parola, i più
// amati prima. Funziona senza rete → i suggerimenti non spariscono MAI.
export function localSuggestArtists(q: string, limit = 3): string[] {
  const nq = normText(q.trim());
  if (!nq) return [];
  return tasteRowsOffline('artist')
    .filter((r) => { const v = normText(r.value); return r.weight > 0 && (v.startsWith(nq) || v.split(' ').some((w) => w.startsWith(nq))); })
    .slice(0, limit)
    .map((r) => normText(r.value).replace(/\b\p{L}/gu, (c) => c.toUpperCase()));
}

// Autocomplete completo lato telefono: i TUOI artisti prima dei suggerimenti
// YouTube (che da soli tirano fuori nomi sconosciuti). La parte locale non
// può fallire → esiste sempre qualcosa da proporre.
export async function localSuggestions(q: string): Promise<string[]> {
  const mine = localSuggestArtists(q);
  let yt: string[] = [];
  try { const { directSuggestions } = await import('./direct'); yt = await directSuggestions(q); } catch { /* */ }
  const nq = normText(q.trim());
  const seen = new Set(yt.map((s) => normText(s)));
  return [...mine.filter((m) => !seen.has(normText(m)) && normText(m) !== nq), ...yt].slice(0, 10);
}

/** arricchimento "consigliati": upNext su qualche seme preso dai preferiti/più ascoltati */
async function upNextPool(seeds: TrackRef[], n = 2): Promise<TrackRef[]> {
  return (await upNextTagged(seeds, n)).map((x) => x.t);
}

// Come upNextPool ma conserva l'artista del seme: serve per il "perché te lo
// propongo" dei suggerimenti (parità col `reason` del motore PC).
async function upNextTagged(seeds: TrackRef[], n = 2): Promise<{ t: TrackRef; from: string }[]> {
  const { directUpNext } = await import('./direct');
  const out: { t: TrackRef; from: string }[] = [];
  for (const s of shuffle(seeds).slice(0, n)) {
    if (!s.videoId) continue;
    try { for (const t of await directUpNext(s.videoId)) out.push({ t, from: s.artist ?? '' }); } catch {}
  }
  return out;
}

async function searchPool(query: string): Promise<TrackRef[]> {
  const { directSearch } = await import('./direct');
  try { return (await directSearch(query, false)).songs; } catch { return []; }
}

async function chartsPool(): Promise<TrackRef[]> {
  const { directCharts } = await import('./direct');
  try { return await directCharts(); } catch { return []; }
}

// ---- Risoluzione videoId per candidati senza (fonte Deezer) ----
// Controparte telefono della vid_cache del PC: i candidati Deezer/MusicBrainz
// arrivano senza videoId — per suonarli serve una ricerca YouTube. Costosa,
// quindi: cache persistente (positivi 30gg, negativi 2gg), budget per
// generazione, deadline dura — in parità col budget del PC.
const VIDK = () => `mh-vid-cache:u${myUserId()}`;
const VID_POS_TTL = 30 * 86_400_000;
const VID_NEG_TTL = 2 * 86_400_000;
type VidRow = { at: number; vid: string | null; th?: string; dur?: number };
function vidCacheRead(): Record<string, VidRow> {
  try { return JSON.parse(localStorage.getItem(VIDK()) ?? '{}') as Record<string, VidRow>; }
  catch { return {}; }
}
function vidCacheWrite(c: Record<string, VidRow>): void {
  try {
    const rows = Object.entries(c);
    if (rows.length > 400) {
      rows.sort((a, b) => b[1].at - a[1].at);
      c = Object.fromEntries(rows.slice(0, 400));
    }
    localStorage.setItem(VIDK(), JSON.stringify(c));
  } catch { /* quota: acceleratore, non dato vitale */ }
}

// Risolve IN ORDINE i videoId mancanti fino a esaurimento budget: chi resta
// senza viene scartato a valle (non si può suonare). Concurrency bassa —
// directSearch è una ricerca Innertube piena, su rete mobile va dosata.
export async function resolveVideoIdsLocal<T extends { artist?: string; title: string; videoId?: string; thumbnail?: string; durationS?: number }>(
  list: T[], budget = 10, deadlineMs = 18_000,
): Promise<T[]> {
  const missing = list.filter((x) => !x.videoId && x.artist && x.title);
  if (!missing.length) return list;
  const cache = vidCacheRead();
  const now = Date.now();
  const todo: T[] = [];
  for (const x of missing) {
    const k = trackKey(x.artist ?? '', x.title);
    const row = cache[k];
    if (row && now - row.at < (row.vid ? VID_POS_TTL : VID_NEG_TTL)) {
      if (row.vid) { x.videoId = row.vid; x.thumbnail ??= row.th; x.durationS ??= row.dur; }
      continue;
    }
    if (todo.length < budget) todo.push(x);
  }
  const deadline = Date.now() + deadlineMs;
  let dirty = false;
  for (let i = 0; i < todo.length; i += 3) {
    if (Date.now() > deadline) break;
    await Promise.all(todo.slice(i, i + 3).map(async (x) => {
      const k = trackKey(x.artist ?? '', x.title);
      // Solo l'esito CERTO si cachea: ricerca riuscita (con o senza risultati).
      // Un errore di rete è ignoto — scriverlo come negativo terrebbe il brano
      // fuori per due giorni per colpa di un singolo calo di connessione (la
      // stessa trappola che la vid_cache del PC documenta di evitare).
      let settled = false;
      try {
        // directSearch diretta, non searchPool: quest'ultima ingoia gli errori
        // di rete restituendo [] — indistinguibile da "brano davvero assente".
        const { directSearch } = await import('./direct');
        const r = (await directSearch(`${x.artist} ${x.title}`, false)).songs[0];
        settled = true;
        if (r?.videoId) {
          // La cache positiva si scrive SEMPRE: prima la deadline scaduta
          // trasformava un brano trovato in un falso negativo da 2 giorni.
          // La deadline decide solo se USARLO in questa generazione.
          cache[k] = { at: Date.now(), vid: r.videoId, th: r.thumbnail, dur: r.durationS };
          if (Date.now() <= deadline) {
            x.videoId = r.videoId; x.thumbnail ??= r.thumbnail; x.durationS ??= r.durationS;
          }
        } else cache[k] = { at: Date.now(), vid: null };
      } catch { /* esito ignoto: niente cache — si riprova alla prossima generazione */ }
      dirty = dirty || settled;
    }));
  }
  if (dirty) vidCacheWrite(cache);
  return list;
}

// ---- Pool di scoperta tarato sui gusti ----
// Prima il grosso della pool erano le classifiche globali: artisti mai visti
// in cima a ogni lista autonoma. Ora i semi sono i TUOI brani più amati —
// upNext dà correlati vicini ai gusti, le classifiche restano una quota
// minore (la novità vera serve ancora, ma non deve dominare).
async function tasteSeededPool(library: LibraryTrack[], remoteLikes: RemoteLike[], seedsN = 4, chartsN = 12): Promise<TrackRef[]> {
  const likes = likedTracks(library, remoteLikes);
  const top = [...library].sort((a, b) => b.playCount - a.playCount).map(toRef);
  const seeds = shuffle(likes.length ? likes : top).slice(0, seedsN);
  const tastePos = tasteRowsOffline('artist').filter((x) => x.weight > 0);
  const [ups, charts, artistSongs, deezer] = await Promise.all([
    upNextPool(seeds, Math.max(2, seedsN - 1)),
    chartsPool(),
    // Gusti senza tracce locali (seed di onboarding a PC spento, storico del
    // PC senza libreria scaricabile): le canzoni dei top-artisti del profilo
    // cercate direttamente fanno da semi REALI — "mix sui tuoi artisti" vero
    // già prima del drain, non solo come peso nominale.
    (async () => {
      const covered = new Set([...likes, ...top.slice(0, 15)].map((t) => normText(t.artist)));
      const out: TrackRef[] = [];
      for (const r of tastePos.slice(0, 3)) {
        const a = normText(r.value);
        if (!a || covered.has(a)) continue;
        covered.add(a);
        out.push(...(await searchPool(r.value)).slice(0, 5));
      }
      return out;
    })(),
    // Espansione Deezer — la fonte che sul PC rompe la camera d'eco di
    // YouTube: gli artisti SIMILI ai tuoi top (grafo diverso da upNext) e i
    // loro brani migliori. Senza videoId: li risolve chi consuma il pool.
    (async (): Promise<PooledRef[]> => {
      try {
        const { deezerExpansion } = await import('./deezerDirect');
        const rows = await deezerExpansion(tastePos.slice(0, 3).map((r) => r.value), 3, 3);
        return rows.map((r) => ({
          videoId: '', title: r.title, artist: r.artist, from: r.from, srcN: 1, source: 'ytmusic' as const,
        }));
      } catch { return []; }
    })(),
  ]);
  // Accordo fonti alla PC: stesso brano da più grafi indipendenti = segnale
  // più forte (srcN entra nello scoring di tasteOrder).
  const srcCount = new Map<string, number>();
  const bump = (x: TrackRef) => {
    const k = trackBaseKey(x.artist, x.title);
    srcCount.set(k, (srcCount.get(k) ?? 0) + 1);
    if ((srcCount.get(k) ?? 0) > 1) (x as PooledRef).srcN = srcCount.get(k);
  };
  for (const x of ups) bump(x);
  for (const x of artistSongs) bump(x);
  for (const x of deezer) bump(x);
  return [...artistSongs, ...ups, ...deezer, ...charts.slice(0, chartsN)];
}

// Tracce TUE nel genere richiesto (libreria cachata: il campo genre è
// valorizzato dai download/tag). Sono i semi dei mix/radio di genere —
// così "Radio rock" parte da ciò che ascolti davvero, non da "rock hits".
function genreSeedTracks(genre: string, library: LibraryTrack[]): LibraryTrack[] {
  const g = normText(genre);
  if (!g || g.length < 2) return [];
  return [...library]
    .filter((t) => {
      const tg = normText(t.genre ?? '');
      return !!tg && tg.length >= 2 && (tg === g || tg.includes(g) || g.includes(tg));
    })
    .sort((a, b) => (b.liked ? 5 : 0) + b.playCount - ((a.liked ? 5 : 0) + a.playCount));
}

// ---- Verifica genere via iTunes Search API (parità del gate Last.fm del PC) ----
// Senza gate un preferito off-genere (Queen) entrava in "blues": la query lo
// tirava su e niente controllava che il suo genere fosse davvero blues.
// L'API è pubblica con CORS → funziona sul telefono senza chiavi.
// [genre della stazione normalizzato] → regex dei primaryGenre iTunes ammessi.
const ITUNES_ACCEPT: [RegExp, RegExp][] = [
  [/^blues/, /\bblues/i],
  [/^jazz|bebop/, /jazz|bebop|swing|big band|dixieland|ragtime|vocal|bossa|torch|lounge|standards|easy listening/i],
  [/bossa/, /bossa|brazil|latin|jazz|mpb/i],
  [/metal/, /metal|thrash|doom|sludge|grind|death|hardcore/i],
  [/hip.?hop|rap|trap|drill/, /hip.?hop|rap|trap|drill|grime|urban/i],
  [/soul|funk/, /soul|r&b|rnb|funk|motown|gospel|neo|disco|quiet storm/i],
  [/r&b|rnb/, /soul|r&b|rnb|funk|motown|neo|quiet storm|urban/i],
  [/techno/, /techno|electronic|dance|house|minimal|acid/i],
  [/house/, /house|electronic|dance|techno|deep|acid|garage/i],
  [/drum|dnb/, /drum|bass|jungle|dubstep|electronic|dance|breakbeat/i],
  [/lo.?fi|chill/, /lo.?fi|chill|ambient|downtempo|electronic|instrumental|new age/i],
  [/disco|dance|synth|edm|club|eurodance/, /disco|dance|electronic|house|techno|euro|synth|edm|trance|club/i],
  [/country/, /country|americana|bluegrass|honky|western/i],
  [/folk/, /folk|americana|singer|acoustic|bluegrass|traditional|world|celtic|country/i],
  [/reggae|dancehall|ska/, /reggae|ska|dub|dancehall|rocksteady/i],
  [/soundtrack|colonne/, /soundtrack|score|classical|orchestr|film|original cast/i],
  [/classic/, /classical|opera|orchestr|baroque|chamber|symphon|choral|score|soundtrack|piano|violin/i],
  [/latin|reggaeton|urbano/, /latin|reggaeton|salsa|bachata|tropical|cumbia|merengue|urban|balada|mexican|tejano/i],
  [/salsa/, /salsa|latin|tropical|cuban|merengue|bachata|cumbia|son|mambo/i],
  [/britpop/, /alternative|rock|indie|britpop|pop/i],
  [/trance/, /trance|electronic|dance|edm|psy|goa|techno|uplifting/i],
  [/swing/, /jazz|swing|big band|vocal|standards|easy listening|lounge|crooner|torch/i],
  [/ambient/, /ambient|new age|electronic|instrumental|downtempo|chill|drone|space/i],
  // Umbrella elettronica: accetta i sottogeneri ma non pop/rock fuori tema.
  [/electronic/, /electronic|electronica|edm|electro|house|techno|trance|dubstep|dance|synth|drum|bass|ambient|idm|breakbeat|industrial|garage/i],
  [/k.?pop/, /k.?pop|korean|asia/i],
  [/afro/, /afro|african|world|highlife|soca/i],
  [/neomelodica/, /pop|italian|vocal|easy listening|world/i],
  [/cantautor/, /singer|pop|italian|folk|rock/i],
  [/italiana/, /italian|pop|vocal|singer|easy listening|world/i],
  [/rock|punk|grunge|emo|wave|indie|alternative|hard rock/, /rock|alternative|indie|punk|metal|grunge|emo|new wave|garage|surf|hardcore|post|britpop|glam|singer\/songwriter|pop/i],
  [/pop|vocal/, /pop|italian|vocal|easy listening|singer|europop|teen|adult contemporary|soft rock|italo|dance/i],
];

const itunesAccept = (stationGenre: string): RegExp | null => {
  const g = normText(stationGenre);
  for (const [re, acc] of ITUNES_ACCEPT) if (re.test(g)) return acc;
  return null;
};

// La cache generi vive in spillGenres (UNICA copia in memoria, write-through,
// merge-on-write): prima c'erano due mappe parallele sulla stessa chiave e
// l'ultimo scrittore perdeva le scoperte dell'altro — gate e spillover si
// cancellavano i generi a vicenda per una sessione intera.

// primaryGenreName iTunes di un artista (cache + match esatto preferito al
// primo risultato, così "Queen" non diventa "Queensrÿche"). Un retry con
// piccolo backoff; un 403/429 marca il breaker — iTunes blocca l'IP sotto
// raffica e insistere peggiora solo.
const ITG_BLOCKED = '__itunes_blocked';
async function itunesGenreOf(artist: string): Promise<string | null> {
  const a = normText(artist);
  if (!a) return null;
  if (gcHas(a)) return gcGet(a) ?? null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (attempt) await new Promise((r) => setTimeout(r, 350 + Math.random() * 300));
      const r = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(artist)}&entity=musicArtist&limit=3`);
      if (!r.ok) { gcSet(ITG_BLOCKED, String(Date.now())); break; }
      const j = (await r.json()) as { results?: { artistName?: string; primaryGenreName?: string }[] };
      const res = j?.results ?? [];
      const pick = res.find((x) => normText(x.artistName ?? '') === a) ?? res[0];
      const g = pick?.primaryGenreName ? String(pick.primaryGenreName).toLowerCase() : null;
      gcSet(a, g);
      return g;
    } catch { /* riprova */ }
  }
  return null;
}

// Tag artista da MusicBrainz (fallback dei preferiti: servizio diverso, niente
// rate-limit condiviso con iTunes). Uniti in 'a|b|c' — gli stessi regex accept.
async function mbGenreOf(artist: string): Promise<string | null> {
  const a = normText(artist);
  if (!a) return null;
  const k = `mb:${a}`;
  if (gcHas(k)) return gcGet(k) ?? null;
  try {
    const r = await fetch(`https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(`artist:"${artist}"`)}&fmt=json&limit=1`);
    if (!r.ok) return null;
    const j = (await r.json()) as { artists?: { name?: string; tags?: { name?: string }[] }[] };
    const art = (j?.artists ?? []).find((x) => normText(x.name ?? '') === a) ?? j?.artists?.[0];
    const tags = (art?.tags ?? []).map((t) => String(t.name ?? '').toLowerCase()).filter(Boolean);
    const g = tags.length ? tags.join('|') : null;
    gcSet(k, g);
    return g;
  } catch { return null; }
}

// Filtra i candidati la cui etichetta iTunes smentisce il genere della stazione.
// I preferiti del profilo si verificano per primi: sono loro il vettore del
// leak (il "tilt" dei gusti) — un Queen in blues si becca qui. Artista non
// trovato/non classificato → resta (beneficio del dubbio). Se il gate stronca
// più della metà dei candidati il mapping è sospetto → meglio non svuotare.
async function itunesGate(genre: string, tracks: TrackRef[]): Promise<TrackRef[]> {
  const acc = itunesAccept(genre);
  if (!acc || !tracks.length) return tracks;
  const liked = new Set(tasteRowsOffline('artist').map((r) => normText(r.value)));
  const uniq = [...new Set(tracks.map((t) => t.artist).filter((a): a is string => !!a))];
  uniq.sort((a, b) => Number(liked.has(normText(b))) - Number(liked.has(normText(a))));
  const genres = new Map<string, string | null>();
  // Prima fonte, gratis e offline-pura: il tag genre della libreria cachata.
  // Un Queen posseduto (tag 'rock') in "blues" cade senza nemmeno la rete.
  try {
    const lib = JSON.parse(localStorage.getItem(`mh-lib-cache:u${myUserId()}`) ?? '[]') as LibraryTrack[];
    for (const t of lib) {
      const a = normText(t.artist ?? '');
      const g = normText(t.genre ?? '');
      if (a && g && !genres.has(a)) genres.set(a, g);
    }
  } catch { /* */ }
  const needLookup = uniq.filter((a) => !genres.has(normText(a)));
  // iTunes a raffica gentile + breaker: se l'IP viene bloccato si smette subito
  // (un 403 oggi non deve né martellare né compromettere i controlli futuri).
  const blocked = Number(gcGet(ITG_BLOCKED) ?? 0);
  if (Date.now() - blocked > 10 * 60_000) {
    for (let i = 0; i < Math.min(needLookup.length, 36); i += 3) {
      if (i) await new Promise((r) => setTimeout(r, 160)); // pacing anti-429
      await Promise.all(needLookup.slice(i, i + 3).map((a) => itunesGenreOf(a).then((g) => genres.set(normText(a), g))));
      if (gcHas(ITG_BLOCKED)) break;
    }
  }
  // Fallback MusicBrainz SOLO sui preferiti rimasti non verificati: sono loro
  // il vettore del leak — Queen in blues non può dipendere da un 403 di iTunes.
  const missing = needLookup.filter((a) => genres.get(normText(a)) == null && liked.has(normText(a))).slice(0, 8);
  for (const a of missing) {
    genres.set(normText(a), await mbGenreOf(a));
    await new Promise((r) => setTimeout(r, 850)); // MB: ~1 req/s
  }
  const kept = tracks.filter((t) => { const g = genres.get(normText(t.artist ?? '')); return g == null || acc.test(g); });
  // Parità col PC ("meglio una scaletta corta a tema che lunga fuori tema"):
  // i bocciati VERIFICATI non rientrano mai — prima, se il gate filtrava più
  // della metà del pool, tornava TUTTO il pool non filtrato e le hit pop
  // rumorose di YouTube invadevano le stazioni di nicchia. Unico ripiego:
  // kept vuoto (pool interamente bocciato = mapping o pool patologico).
  if (kept.length) return kept;
  return tracks;
}

// Pool "genere X": tuoi brani del genere + correlati upNext sui migliori +
// una quota di ricerca "${genre} hits" (o la query curata della stazione) per
// la scoperta. Se la libreria non copre il genere (tag senza file locali)
// resta solo la ricerca — tasteOrder comunque filtra e ordina sui gusti.
async function genrePool(genre: string, library: LibraryTrack[], query?: string): Promise<TrackRef[]> {
  const own = genreSeedTracks(genre, library).slice(0, 10).map(toRef);
  const hits = await searchPool(query ?? `${genre} hits`);
  // Semi upNext: i tuoi brani del genere, o — se la libreria non ne ha — i
  // risultati del genere stesso. MAI i like generici: seminare upNext dai
  // preferiti riempiva la stazione jazz di pezzi pop che ami.
  const seeds = own.length ? own : hits.slice(0, 4);
  const ups = await upNextPool(seeds, 3);
  // Stagionali fuori dalle stazioni a tema (parità PC): a dicembre la query
  // "<genere> hits" è allagata di musica natalizia. I tuoi brani posseduti
  // (own) restano — sono scelta tua, non rumore. Se filtrare svuota tutto
  // si ripiega: meglio Natale che una stazione vuota.
  const disc = [...ups, ...hits.slice(0, 15)];
  const nonSeas = disc.filter((t) => !isSeasonalTitle(t.title));
  const usable = nonSeas.length >= 4 || !disc.length ? nonSeas : disc;
  return itunesGate(genre, [...own, ...usable]);
}

// Una scaletta/shelf è fatta di brani SUONABILI: i candidati senza videoId
// (fonte Deezer) si risolvono solo se in testa alla classifica — il budget di
// ricerche è per i brani che contano, non per la coda che nessuno vedrà.
async function playable(list: TrackRef[], limit: number, budget = 8): Promise<TrackRef[]> {
  if (!list.some((x) => !x.videoId)) return list.slice(0, limit);
  const head = list.slice(0, limit + budget);
  await resolveVideoIdsLocal(head, budget).catch(() => head);
  return head.filter((x) => !!x.videoId).slice(0, limit);
}

// ---- suggest (Home hero) ----
// Suggerimenti VERI anche senza PC: correlati upNext dei brani più amati
// (novità vicine ai gusti, mai già posseduti) + qualche certezza locale.
// Cache 30 min: su rete mobile ogni apertura di Home non deve ripagare
// N chiamate upNext.
const SUGG_LOCAL_TTL = 30 * 60_000;
export async function offlineSuggest(library: LibraryTrack[], remoteLikes: RemoteLike[]): Promise<SuggestedTrack[]> {
  const recentKeys = recentKeysOffline();
  try {
    const raw = localStorage.getItem(CK('sugg:local'));
    if (raw) {
      const c = JSON.parse(raw) as { at?: number; v?: SuggestedTrack[] };
      // La cache evita le chiamate di rete, non i filtri: ciò che è entrato
      // nei recenti DOPO il calcolo esce lo stesso, e i vecchi record senza
      // cap vengono rimisurati alla lettura.
      const cached = Array.isArray(c.v) ? capPerArtist(c.v.filter((t) => !recentKeys.has(trackBaseKey(t.artist, t.title)))) : [];
      if (Date.now() - (c.at ?? 0) < SUGG_LOCAL_TTL && cached.length) return cached;
    }
  } catch { /* */ }
  const out: SuggestedTrack[] = [];
  const likes = likedTracks(library, remoteLikes);
  const owned = ownedVids(library);
  const ownedB = ownedBaseKeys(library);
  // Senza like i playCount fanno da semi, ma un artista con peso negativo non
  // è più una prova di gradimento: resta un filtro, non un seme.
  const artistW = new Map(tasteRowsOffline('artist').map((r) => [normText(r.value), r.weight]));
  const topSeeds = [...library].sort((a, b) => b.playCount - a.playCount)
    .filter((t) => (artistW.get(normText(t.artist)) ?? 0) >= 0).map(toRef);
  let seeds = shuffle(likes.length ? likes : topSeeds).slice(0, 6);
  // Profilo appena seminato (onboarding a PC spento) o storico senza brani:
  // niente like né play → le canzoni dei top-artisti del gusto fanno da semi
  // reali, così i "perché ascolti X" arrivano dagli artisti scelti.
  if (!seeds.length) {
    for (const r of tasteRowsOffline('artist').filter((x) => x.weight > 0).slice(0, 3)) {
      seeds.push(...(await searchPool(r.value)).slice(0, 4));
    }
    seeds = shuffle(seeds).slice(0, 6);
  }
  const tagged = await upNextTagged(seeds, 4).catch(() => [] as { t: TrackRef; from: string }[]);
  // Espansione Deezer come sul PC: gli artisti simili ai tuoi top portano
  // scoperte che la camera d'eco di YouTube non vedrebbe mai. Il "perché"
  // resta l'artista seme del profilo che ha generato la pista.
  const dzRows = await (async (): Promise<PooledRef[]> => {
    try {
      const { deezerExpansion } = await import('./deezerDirect');
      const artists = tasteRowsOffline('artist').filter((x) => x.weight > 0).slice(0, 3).map((r) => r.value);
      if (!artists.length) return [];
      return (await deezerExpansion(artists, 3, 3)).map((r) => ({
        videoId: '', title: r.title, artist: r.artist, from: r.from, source: 'ytmusic' as const,
      }));
    } catch { return []; }
  })();
  const fromOf = new Map(tagged.map((x) => [x.t, x.from]));
  const fromByKey = new Map<string, string>();
  for (const r of dzRows) if (r.from) fromByKey.set(trackBaseKey(r.artist, r.title), r.from);
  const cands = dedupe([...tagged.map((x) => x.t), ...dzRows]);
  const picks: TrackRef[] = [];
  for (const t of await orderPool(cands)) {
    if ((t.videoId && owned.has(t.videoId)) || ownedB.has(trackBaseKey(t.artist, t.title))) continue;
    if (recentKeys.has(trackBaseKey(t.artist, t.title))) continue;
    picks.push(t);
    if (picks.length >= 14) break;
  }
  // I senza-id si risolvono solo qui, in testa: mai spendere ricerche sulla coda
  await resolveVideoIdsLocal(picks, 8).catch(() => picks);
  for (const t of picks) {
    if (!t.videoId) continue;
    const from = fromOf.get(t) ?? fromByKey.get(trackBaseKey(t.artist, t.title));
    out.push({ ...t, score: 1, reason: from ? `perché ascolti ${from}` : 'correlato ai tuoi preferiti', sources: ['direct'] });
  }
  // Se la rete non dà niente restano le certezze — la shelf non resta vuota,
  // ma nemmeno qui riproponiamo ciò che è appena stato ascoltato.
  if (out.length < 4) {
    const freshTop = [...library].sort((a, b) => b.playCount - a.playCount)
      .filter((t) => !recentKeys.has(trackBaseKey(t.artist, t.title))).slice(0, 8);
    for (const t of shuffle(freshTop))
      out.push({ ...toRef(t), score: 1, reason: `tra i tuoi più ascoltati (${t.playCount} play)`, sources: ['local'] });
    for (const t of shuffle(likes.filter((x) => !recentKeys.has(trackBaseKey(x.artist, x.title)))).slice(0, 8))
      out.push({ ...t, score: 1, reason: 'hai messo mi piace', sources: ['local'] });
  }
  const list = capPerArtist(dedupe(out) as SuggestedTrack[]);
  if (list.length) cacheAuto('sugg:local', list);
  return list;
}

// Scaletta cachata (generata dal PC o da una generazione precedente) riletta
// coi gusti di ORA: uno skip/hide/unlike fatto offline dopo la generazione
// deve valere subito anche sulle copie cachate — parità col PC, dove ogni
// scaletta nasce filtrata dal profilo corrente. Solo FILTRO, mai riordino:
// l'ordine della generazione originale resta.
export function refilterCached<T extends { artist?: string; title: string }>(list: T[]): T[] {
  if (!list.length) return list;
  const snap = tasteSnapshot();
  return list.filter((t) =>
    !isPlaceholderArtist(t.artist ?? '')
    && !blockedLocal(snap, t.artist ?? '')
    && !snap.neg.has(trackBaseKey(t.artist ?? '', t.title)));
}

// ---- autoplaylist ----
export async function offlineAutoplaylist(id: string, library: LibraryTrack[], remoteLikes: RemoteLike[], prev?: TrackRef[]): Promise<TrackRef[]> {
  const likes = likedTracks(library, remoteLikes);
  const top = [...library].sort((a, b) => b.playCount - a.playCount).map(toRef);
  const owned = ownedVids(library);

  const ownedB = ownedBaseKeys(library);
  const fresh = async (minus = true): Promise<TrackRef[]> => {
    const pool = await tasteSeededPool(library, remoteLikes);
    return minus ? pool.filter((t) => (!t.videoId || !owned.has(t.videoId)) && !ownedB.has(trackBaseKey(t.artist, t.title))) : pool;
  };

  let list: TrackRef[] = [];
  if (id === 'liked') list = shuffle(likes);
  else if (id === 'top') {
    // "Le tue più ascoltate": affinità reale decaduta (i completi pesano più
    // dei play interrotti, gli skip sottraggono) + playCount come spinta
    // secondaria — la formula del PC, non il conteggio grezzo.
    const aff = localAffinity();
    list = dedupe([...likes, ...top])
      .map((t) => ({ t, s: (aff.get(trackBaseKey(t.artist, t.title)) ?? 0) + ((t as LibraryTrack).playCount ?? 0) * 0.5 }))
      .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.t);
  }
  else if (id === 'mix') list = await orderPool([...likes, ...top.slice(0, 15), ...(await fresh(false)).slice(0, 10)]);
  // Scoperte/novità: pool tarata sui gusti e ORDINATA — prima usciva in ordine
  // grezzo (le classifiche dominavano → artisti sconosciuti in testa).
  else if (id === 'scoperte' || id === 'nuove') list = await orderPool(await fresh(true));
  else if (id.startsWith('genre:')) list = await orderPool(await genrePool(id.slice(6), library));
  else if (id.startsWith('artist:')) list = await orderPool(dedupe([...await searchPool(id.slice(7)), ...await upNextPool(likes, 1)]));
  return playable(dropPrev(dedupe(list), prev, 10), 50);
}

// ---- stazioni / radio ----
// "Rigenera" a PC spento: stessa semantica del PC — la scaletta corrente
// esce dal pool, i titoli freschi prendono i suoi slot. Fallback: se il pool
// locale non ha abbastanza novità si riammettono i già visti in coda.
function dropPrev<T extends { videoId?: string; artist: string; title: string }>(list: T[], prev?: TrackRef[], min = 8): T[] {
  if (!prev?.length) return list;
  const vids = new Set(prev.map((t) => t.videoId).filter(Boolean));
  const keys = new Set(prev.map((t) => trackBaseKey(t.artist, t.title)).filter(Boolean));
  const seen: T[] = [];
  const fresh = list.filter((t) =>
    (t.videoId && vids.has(t.videoId)) || keys.has(trackBaseKey(t.artist, t.title)) ? (seen.push(t), false) : true);
  return fresh.length >= min ? fresh : [...fresh, ...seen];
}

export async function offlineStation(id: string, library: LibraryTrack[], remoteLikes: RemoteLike[], prev?: TrackRef[]): Promise<TrackRef[]> {
  const def = STATIONS.find((s) => s.id === id);
  // Stazione di genere: i tuoi brani di quel genere + correlati + catalogo,
  // non solo la query nuda (parità col seed Last.fm del PC).
  if (def?.genre) return playable(dropPrev(await orderPool(await genrePool(def.genre, library, def.query)), prev), 40);
  if (def?.query) {
    // Mood/decenni: stesso filtro stagionale delle stazioni di genere —
    // "hits anni 80" a dicembre tirava su musica natalizia generica.
    const res = await searchPool(def.query);
    const nonSeas = res.filter((t) => !isSeasonalTitle(t.title));
    return playable(dropPrev(await orderPool(nonSeas.length >= 4 ? nonSeas : res), prev), 40);
  }

  // stazioni personali: equivalenti locali
  const likes = likedTracks(library, remoteLikes);
  const top = [...library].sort((a, b) => b.playCount - a.playCount).map(toRef);
  const owned = ownedVids(library);
  let list: TrackRef[];
  if (id === 'preferiti') {
    // Come il PC: i like che ascolti fino in fondo salgono, quelli che ormai
    // salti scendono — affinità decaduta + rumore, non shuffle cieco.
    const aff = localAffinity();
    list = likes
      .map((t) => ({ t, s: (aff.get(trackBaseKey(t.artist, t.title)) ?? 0) + Math.random() * 2 }))
      .sort((a, b) => b.s - a.s).map((x) => x.t);
  }
  else if (id === 'classifiche') list = await chartsPool();
  else if (id === 'per-te') {
    // Struttura del PC: tuoi artisti pesati × contesto + correlati, poi
    // familiari con esplorazione interlacciata ogni ~4 posizioni.
    const pool = await tasteSeededPool(library, remoteLikes, 5, 6);
    const own = [...likes.slice(0, 20), ...top.slice(0, 10)];
    const ordered = await orderPool(dedupe([...own, ...pool]));
    return playable(dropPrev(interleaveExplore(ordered), prev), 40);
  }
  else { // 'novita-te' | 'scoperte' | id sconosciuti: novità + correlati ai gusti
    const pool = await tasteSeededPool(library, remoteLikes);
    list = pool.filter((t) => (!t.videoId || !owned.has(t.videoId)) && !ownedBaseKeys(library).has(trackBaseKey(t.artist, t.title)));
  }
  // Il filtro/ordine sui gusti locali replica il TasteCtx del PC:
  // artisti dislikati fuori, brani skippati fuori, artisti amati in testa.
  return playable(dropPrev(await orderPool(list), prev), 40);
}

export async function offlineRadio(kind: 'artist' | 'genre', value: string, library: LibraryTrack[] = [], prev?: TrackRef[]): Promise<TrackRef[]> {
  // Genere: i semi sono i TUOI brani di quel genere (era "${genre} hits" nudo —
  // tirava fuori roba generica e artisti sconosciuti).
  if (kind === 'genre') return playable(dropPrev(await orderPool(await genrePool(value, library)), prev), 40);
  const found = await searchPool(value);
  // Il seed tiene ~1/3 della scaletta (parità col PC), interlacciato coi
  // correlati ordinati sui gusti locali. Match a parole intere: una radio
  // su "Nas" non semina "Anastacia" (era sottostringa nuda).
  const seed = found.filter((t) => artistNameContained(value, t.artist ?? ''));
  const rest = (await orderPool(dedupe([...(await upNextPool(seed.length ? seed : found, 1)), ...found])))
    .filter((t) => !seed.some((s) => s.videoId === t.videoId));
  const out: TrackRef[] = [];
  let ri = 0;
  while (out.length < 40 && (seed.length || ri < rest.length)) {
    if (seed.length && (out.length === 0 || out.length % 3 === 2)) out.push(seed.shift()!);
    else if (ri < rest.length) out.push(rest[ri++]);
    else if (seed.length) out.push(seed.shift()!);
    else break;
  }
  return playable(dropPrev(dedupe(out), prev), 40);
}

// Continuazione radio col PC spento: upNext diretto filtrato sui gusti
// locali, con ancora al seme della stazione (stesso contratto di rec:next).
export async function offlineContinue(videoId: string, artist: string, ctx?: string): Promise<TrackRef[]> {
  const { directUpNext } = await import('./direct');
  const ups = await directUpNext(videoId).catch(() => [] as TrackRef[]);
  if (!ups.length) return [];
  const ordered = await orderPool(ups, 6);
  // Contesto di genere: la continuazione non deve derivare — lo stesso gate
  // iTunes della scaletta (era il buco per cui "blues" scivolava nel rock).
  const genreCtx = ctx?.startsWith('radio:genre:') ? ctx.slice(12)
    : ctx?.startsWith('station:') ? STATIONS.find((s) => s.id === ctx.slice(8))?.genre ?? ''
    : '';
  const seedArtist = ctx?.startsWith('radio:artist:') ? normText(ctx.slice(13)) : '';
  if (!seedArtist) {
    const gated = genreCtx ? await itunesGate(genreCtx, ordered) : ordered;
    return gated.slice(0, 15);
  }
  // Il seme resta presente durante la continuazione (salgono i suoi brani)
  return ordered
    .map((x) => ({ x, boost: artist && normText(x.artist) === seedArtist ? 1 : 0 }))
    .sort((a, b) => b.boost - a.boost)
    .map((y) => y.x)
    .slice(0, 15);
}

// ---- assistente ----
// Parità strutturale col PC (recommend.assistant), non più una ricerca nuda:
// stesso parser del prompt (shared/promptParse), seed in testa che bypassano
// il vibe, esclusioni a parole intere, brani negativi/artisti bloccati fuori,
// tilt per vibe via conoscenza di genere locale (iTunes/MusicBrainz/ID3 — al
// posto dei tag Last.fm che il telefono non ha), preferiti che rispettano il
// vibe, miscelazione scoperte/familiari col discoveryPct, cap 3 per artista,
// dedupe sul titolo base, tetto minuti. Le fonti sono dirette (ricerca/upNext
// YouTube dal telefono): la differenza residua rispetto al PC è il pool di
// partenza — lì suggest() attinge a Deezer/Last.fm, qui a YouTube + gusti.

// Il genere noto di un artista copre il tag del vibe? Match tollerante in
// entrambe le direzioni: 'rock' copre 'hard rock' e viceversa; i tag di
// decennio ('90s') non matchano mai un genere — ci pensa la query a portarli.
const genreHitsVibe = (genre: string | null | undefined, tags: string[]): boolean => {
  if (!genre || !tags.length) return false;
  const gl = genre.toLowerCase();
  const first = gl.split(/[|/,]/)[0]?.trim() ?? '';
  return tags.some((raw) => {
    const t = raw.toLowerCase();
    return t.length > 2 && (gl.includes(t) || (first.length > 2 && t.includes(first)));
  });
};

// Genere dell'artista dalla conoscenza locale: prima la cache sincrona
// (spillGenres condivide mh-itunes-genres col gate), poi — se serve — il
// lookup di rete con breaker/pacing già collaudati nel gate. Mai oltre il
// budget: l'assistente è un gesto utente, non un batch.
async function vibeGenresFor(artists: string[], budget = 18): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const missing: string[] = [];
  for (const a of artists) {
    const na = normText(a);
    if (!na || out.has(na)) continue;
    const g = spillGenreOf(na);
    if (g != null) out.set(na, g);
    else missing.push(a);
  }
  const need = missing.slice(0, budget);
  for (let i = 0; i < need.length; i += 3) {
    if (i) await new Promise((r) => setTimeout(r, 140));
    await Promise.all(need.slice(i, i + 3).map(async (a) => {
      const g = await itunesGenreOf(a);
      out.set(normText(a), g);
    }));
    if (gcHas(ITG_BLOCKED)) break;
  }
  // MusicBrainz solo per gli artisti del profilo rimasti scoperti (stessa
  // priorità del gate: i preferiti sono il vettore del tilt).
  const liked = new Set(tasteRowsOffline('artist').map((r) => normText(r.value)));
  for (const a of need.filter((x) => out.get(normText(x)) == null && liked.has(normText(x))).slice(0, 5)) {
    out.set(normText(a), await mbGenreOf(a));
    await new Promise((r) => setTimeout(r, 850));
  }
  return out;
}

export async function offlineAssistant(req: AssistantRequest): Promise<AssistantResult> {
  const parsed = req.prompt?.trim() ? parsePrompt(req.prompt) : { extraTags: [], seeds: [], excluded: [] };
  const vibe = parsed.vibe ?? req.vibe;
  const seeds = [...(req.seedArtists ?? []), ...parsed.seeds].slice(0, 4);
  const excluded = new Set([...(req.excludeArtists ?? []), ...parsed.excluded].map(normText));
  const tags = [...new Set([...(VIBE_TAGS[vibe] ?? []), ...parsed.extraTags])];

  // Libreria + like cachati: i "preferiti" dell'assistente (PC: owned =
  // liked || playCount>1). Match a parole intere come sul PC: "senza Max
  // Pezzali" non tocca "Max".
  // knownLibrary: copia PC + righe solo-telefono − soft-delete in coda — un
  // preferito scaricato sul telefono è un "tuo preferito" anche per il CD.
  const lib = knownLibrary();
  const likesCache = (() => {
    try { return JSON.parse(localStorage.getItem(`mh-likes-cache:u${myUserId()}`) ?? '[]') as RemoteLike[]; }
    catch { return [] as RemoteLike[]; }
  })();
  const isExcluded = (a: string): boolean => {
    const na = normText(a);
    if (!na) return false;
    for (const e of excluded) if (artistNameContained(e, na)) return true;
    return false;
  };

  // Query di scoperta: i tag estratti dal prompt/vibe portano il tema meglio
  // del prompt grezzo (che contiene connettori e nomi — rumore per YouTube).
  const qTags = [...parsed.extraTags, ...(VIBE_TAGS[vibe ?? ''] ?? []).slice(0, 2)];
  const q = qTags.length ? `${[...new Set(qTags)].slice(0, 3).join(' ')} hits`
    : req.prompt?.trim() || req.vibe || 'top hits';

  // Pool di scoperta: ricerca a tema + correlati upNext dei seed (o dei
  // preferiti se non ci sono seed — il pool resta vicino ai gusti).
  const seedTracks: SuggestedTrack[] = [];
  await Promise.all(seeds.map(async (a) => {
    const found = await searchPool(a);
    for (const t of found.filter((x) => artistNameContained(a, x.artist ?? '')).slice(0, 6)) {
      seedTracks.push({
        ...t, score: 2, reason: `dal seed "${a}"`, sources: ['seed'],
      });
    }
  }));
  const likes = likedTracks(lib, likesCache);
  const upSeeds = seedTracks.length ? seedTracks.slice(0, 2).map((t) => ({ ...t })) : shuffle(likes).slice(0, 2);
  const poolRaw = dedupe([
    ...seedTracks.map((t) => ({ ...t })),
    ...(await searchPool(q)),
    ...(await upNextPool(upSeeds, Math.min(2, upSeeds.length))),
  ]);
  const neg = localSkipKeys();
  const snap = tasteSnapshot();
  const poolOk = (await orderPool(poolRaw))
    .filter((t) => t.videoId && !isExcluded(t.artist ?? '') && !neg.has(trackBaseKey(t.artist ?? '', t.title))
      && !blockedLocal(snap, t.artist ?? ''));

  // Tilt per vibe: i coerenti in testa, gli altri in coda di riserva (mai
  // svuotare la tracklist — stessa regola del PC).
  const allArtists = [...new Set(poolOk.map((t) => t.artist ?? '').filter(Boolean))];
  const gmap = tags.length ? await vibeGenresFor(allArtists) : new Map<string, string | null>();
  const byVibe = (cands: SuggestedTrack[]): SuggestedTrack[] => {
    if (!tags.length) return cands;
    const match: SuggestedTrack[] = [];
    const rest: SuggestedTrack[] = [];
    for (const c of cands) (genreHitsVibe(gmap.get(normText(c.artist ?? '')), tags) ? match : rest).push(c);
    return [...match, ...rest];
  };

  const discovered: SuggestedTrack[] = byVibe(poolOk
    .filter((t) => !seedTracks.some((s) => s.videoId === t.videoId))
    .map((t) => ({ ...t, score: 1, reason: 'scoperta vicina ai tuoi gusti', sources: ['direct'] })));
  // I seed guidano: in testa e fuori dal filtro vibe, come sul PC.
  const seedOk = seedTracks.filter((t) => t.videoId && !isExcluded(t.artist ?? '') && !neg.has(trackBaseKey(t.artist ?? '', t.title)));

  // Preferiti che rispettano il vibe: un CD "chill" non pesca i tuoi metal.
  const ownedRows = lib.filter((t) => t.liked || t.playCount > 1);
  const famArtists = [...new Set(ownedRows.map((t) => t.artist ?? '').filter(Boolean))];
  const gmapFam = tags.length ? await vibeGenresFor(famArtists.filter((a) => !gmap.has(normText(a))), 10) : new Map<string, string | null>();
  const famGenre = (a: string) => gmap.get(normText(a)) ?? gmapFam.get(normText(a)) ?? spillGenreOf(normText(a));
  const familiarAll: SuggestedTrack[] = ownedRows
    .filter((t) => !isExcluded(t.artist ?? '') && !neg.has(trackBaseKey(t.artist ?? '', t.title)))
    .map((t) => ({
      videoId: t.videoId, title: t.title, artist: t.artist, durationS: t.durationS,
      thumbnail: t.thumbnail, source: 'library' as const, score: 1,
      reason: 'tra i tuoi preferiti', sources: ['libreria'],
    }));
  const familiar = tags.length
    ? [...familiarAll.filter((t) => genreHitsVibe(famGenre(t.artist ?? ''), tags)),
       ...familiarAll.filter((t) => !genreHitsVibe(famGenre(t.artist ?? ''), tags))]
    : familiarAll;

  // Miscelazione identica al PC: discoveryPct guida la quota scoperte,
  // cap 3 per artista, dedupe baseKey, tetto minuti, ricambi in alternates.
  const targetS = req.targetMinutes > 0 ? req.targetMinutes * 60 : Infinity;
  const discoveryRatio = vibe === 'scoperte' ? Math.max(0.7, req.discoveryPct / 100) : req.discoveryPct / 100;
  const discoveredAll = [...seedOk, ...discovered];
  const tracks: SuggestedTrack[] = [];
  const alternates: SuggestedTrack[] = [];
  let total = 0;
  const seen = new Set<string>();
  const artistCount = new Map<string, number>();
  const push = (t: SuggestedTrack): boolean => {
    const dur = t.durationS ?? 210;
    const k = trackBaseKey(t.artist ?? '', t.title);
    const a = normText(t.artist ?? '');
    if (seen.has(k)) return false;
    if ((artistCount.get(a) ?? 0) >= 3) { alternates.push(t); return false; }
    if (total + dur > targetS) { alternates.push(t); return false; }
    seen.add(k);
    artistCount.set(a, (artistCount.get(a) ?? 0) + 1);
    tracks.push(t); total += dur; return true;
  };
  const pick = (): void => {
    const wantNew = tracks.filter((t) => t.source !== 'library').length / Math.max(1, tracks.length) < discoveryRatio;
    const list = wantNew ? discoveredAll : familiar;
    for (const t of list) if (push(t)) return;
    for (const t of wantNew ? familiar : discoveredAll) if (push(t)) return;
  };
  for (let i = 0; i < 300 && (total < targetS - 60 || req.targetMinutes === 0) && (discoveredAll.length || familiar.length); i++) {
    const before = tracks.length;
    pick();
    if (tracks.length === before) break;
    if (req.targetMinutes === 0 && tracks.length >= 30) break;
  }
  for (const t of [...discoveredAll, ...familiar]) {
    if (alternates.length >= 25) break;
    const k = trackBaseKey(t.artist ?? '', t.title);
    if (!seen.has(k) && !alternates.some((x) => trackBaseKey(x.artist ?? '', x.title) === k)) alternates.push(t);
  }

  const fam = tracks.filter((t) => t.source === 'library').length;
  const parts = [`${tracks.length} brani (~${Math.round(total / 60)} min)`];
  parts.push(fam ? `${fam} preferiti + ${tracks.length - fam} scoperte` : `${tracks.length} scoperte`);
  if (tags.length && vibe !== 'scoperte') parts.push(`vibe: ${vibe}`);
  if (seeds.length) parts.push(`partendo da ${seeds.join(', ')}`);
  if (excluded.size) parts.push(`senza ${[...excluded].join(', ')}`);
  const where = isStandalone() ? 'sul telefono' : 'a PC spento';
  return {
    tracks, alternates: alternates.slice(0, 25), totalMinutes: Math.round(total / 60),
    explanation: `Ecco il tuo CD (${where}, gusti locali applicati): ${parts.join(' · ')}.`,
    parsed: { seeds, excluded: [...excluded], extraTags: parsed.extraTags },
  };
}

// ---- trends ----
export async function offlineTrends(): Promise<TrendItem[]> {
  return (await chartsPool()).slice(0, 40).map((t, i): TrendItem => ({
    title: t.title, artist: t.artist ?? '', rank: i + 1,
    sources: ['ytmusic'], niche: false, videoId: t.videoId, thumbnail: t.thumbnail,
  }));
}
