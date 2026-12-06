import type { AppStats, LibraryTrack, Playlist, TrackRef } from '../../shared/types';
import {
  signalWeight, listenTasteWeight, listenClass, trackBaseKey, SEED_WEIGHT,
  decayedWeight, foldTasteSignals, annulPlaysForSkips, normText,
  AFFINITY_WEIGHT, AFFINITY_HALF_LIFE_DAYS, affinityOf, TAG_SPILL,
  negUnitWeight, negBuried, isPlaceholderArtist,
} from '../../shared/taste';
import type { TasteSignal } from '../../shared/taste';
import { myUserId } from './remote';
import { phoneIndex, phoneVidId } from './phoneLocal';
import { spillGenreOf, harvestLibGenres, primeSpillGenre } from './spillGenres';
import { aggTasteBase, aggAffinityRows, aggNegCounts, aggCtxRows, aggCoocRows } from './localAgg';
import type { PendingPlOp } from './pendingSync';

// Dati "locali" del telefono quando il PC non c'è (spento o modalità senza PC):
// playlist materializzate da cache + coda operazioni, profilo gusti, ascoltati
// di recente e statistiche ricostruiti dai segnali accodati. Stessa UI e
// stesse funzioni del desktop — la verità torna al PC al primo drain.

const PL_KEY = () => `mh-pending-pl:u${myUserId()}`;
const readJson = <T,>(k: string, fb: T): T => {
  try { const s = localStorage.getItem(k); return s ? (JSON.parse(s) as T) : fb; } catch { return fb; }
};

// Soft-delete fatti a PC spento ('libRemove'/'libRestore' in coda): valgono
// subito sulla vista come le op playlist — un brano eliminato offline non
// deve ricomparire al riavvio solo perché la riga è ancora nella cache del
// PC. Per lo stesso id vale l'ULTIMA op (Annulla accoda libRestore), la
// stessa convergenza del server al drain.
export function applyPendingLibOps(lib: LibraryTrack[]): LibraryTrack[] {
  const last = new Map<number, string>();
  for (const o of readJson<PendingPlOp[]>(PL_KEY(), [])) {
    if (o.op !== 'libRemove' && o.op !== 'libRestore') continue;
    const id = Number(o.args[0]);
    if (id > 0) last.set(id, o.op);
  }
  if (!last.size) return lib;
  return lib.filter((t) => last.get(t.id) !== 'libRemove');
}

// Libreria nota al telefono: ultima copia del PC + righe "solo telefono",
// meno i soft-delete ancora in coda.
export function knownLibrary(): LibraryTrack[] {
  const raw = readJson<LibraryTrack[]>(`mh-lib-cache:u${myUserId()}`, []);
  const lib = Array.isArray(raw) ? raw : [];
  const have = new Set(lib.map((t) => t.id));
  const ix = phoneIndex();
  for (const [k, m] of Object.entries(ix)) {
    const id = Number(k);
    if (!have.has(id) && m) lib.push({ ...m, id, phoneOnly: id <= 0 || undefined });
  }
  return applyPendingLibOps(lib);
}

// TrackRef qualsiasi → riga di playlist (LibraryTrack): se è in libreria si
// usa quella, altrimenti id sintetico del videoId (stesso id dei download sul
// telefono → se il brano è stato scaricato suona offline dalla riga).
export function refToRow(t: TrackRef, lib: LibraryTrack[] = knownLibrary()): LibraryTrack {
  const hit = (t.id != null ? lib.find((x) => x.id === t.id) : undefined) ?? lib.find((x) => x.videoId === t.videoId);
  if (hit) return hit;
  return {
    ...t, id: t.id ?? phoneVidId(t.videoId), filePath: t.filePath ?? '', addedAt: Date.now(),
    playCount: 0, liked: false, phoneOnly: true,
  } as LibraryTrack;
}

// ---- Compattazione della coda playlist ----
// In modalità senza PC la coda è il "database" delle playlist: senza
// compattazione crescerebbe a ogni gesto. Regole (tutte senza perdita):
//  · rimuovere una playlist creata offline cancella lei e tutte le sue op
//  · rename di una playlist creata offline → nome direttamente nella create
//  · removeTrack che annulla un add/addRef precedente sulla stessa coppia → via entrambi
//  · rename ripetuti sulla stessa playlist → vale l'ultimo
export function compactPlOps(ops: PendingPlOp[]): PendingPlOp[] {
  const out: PendingPlOp[] = [];
  const trackKey = (o: PendingPlOp): string | null => {
    if (o.op === 'add' || o.op === 'removeTrack') return `${o.args[0]}|${o.args[1]}`;
    if (o.op === 'addRef') { const r = o.args[1] as TrackRef | undefined; return r ? `${o.args[0]}|${r.id ?? phoneVidId(r.videoId)}` : null; }
    return null;
  };
  for (const o of ops) {
    const pl = Number(o.args[0]);
    if (o.op === 'remove' && pl < 0) {
      // Temp id: args[2] per 'create', args[3] per 'createWith' (scala CD
      // salvata offline). Senza il secondo caso una createWith eliminata
      // offline restava in coda intera: drain inutile di create+add+delete.
      const isCreate = (x: PendingPlOp): boolean =>
        (x.op === 'create' && Number(x.args[2]) === pl) || (x.op === 'createWith' && Number(x.args[3]) === pl);
      if (out.some(isCreate)) {
        for (let i = out.length - 1; i >= 0; i--) {
          const x = out[i];
          if (isCreate(x) || (x.op !== 'create' && x.op !== 'createWith' && Number(x.args[0]) === pl)) out.splice(i, 1);
        }
        continue;
      }
    }
    if (o.op === 'rename') {
      const c = out.find((x) => x.op === 'create' && Number(x.args[2]) === pl);
      if (c) { c.args = [o.args[1], c.args[1], c.args[2]]; continue; }
      const cw = out.find((x) => x.op === 'createWith' && Number(x.args[3]) === pl);
      if (cw) { cw.args = [o.args[1], cw.args[1], cw.args[2], cw.args[3]]; continue; }
      const prev = out.findIndex((x) => x.op === 'rename' && Number(x.args[0]) === pl);
      if (prev >= 0) out.splice(prev, 1);
    }
    if (o.op === 'removeTrack') {
      const k = trackKey(o);
      const i = out.findIndex((x) => (x.op === 'add' || x.op === 'addRef') && trackKey(x) === k);
      if (i >= 0) { out.splice(i, 1); continue; }
    }
    out.push({ ...o, args: [...o.args] });
  }
  return out;
}

// ---- Playlist offline: cache del PC + coda operazioni applicata in ordine ----
export function overlayPlaylists(base: Playlist[] | null | undefined): Playlist[] {
  const lib = knownLibrary();
  const byId = (id: number) => lib.find((t) => t.id === id);
  const pls: Playlist[] = (Array.isArray(base) ? base : []).map((p) => ({ ...p, tracks: [...(p.tracks ?? [])] }));
  const find = (id: unknown) => pls.find((p) => p.id === Number(id));
  for (const o of readJson<PendingPlOp[]>(PL_KEY(), [])) {
    const a = o.args;
    switch (o.op) {
      case 'create':
        pls.unshift({ id: Number(a[2]) || -o.ts, name: String(a[0]), kind: (a[1] as Playlist['kind']) ?? 'lista', createdAt: o.ts, tracks: [] });
        break;
      case 'createWith':
        pls.unshift({
          id: Number(a[3]) || -o.ts, name: String(a[0]), kind: (a[1] as Playlist['kind']) ?? 'lista', createdAt: o.ts,
          tracks: ((a[2] as number[]) ?? []).map(byId).filter((t): t is LibraryTrack => !!t),
        });
        break;
      case 'remove': { const i = pls.findIndex((p) => p.id === Number(a[0])); if (i >= 0) pls.splice(i, 1); break; }
      case 'rename': { const p = find(a[0]); if (p) p.name = String(a[1]); break; }
      case 'add': {
        const p = find(a[0]); const t = byId(Number(a[1]));
        if (p && t && !p.tracks!.some((x) => x.id === t.id)) p.tracks!.push(t);
        break;
      }
      case 'addRef': {
        const p = find(a[0]); const r = a[1] as TrackRef | undefined;
        if (p && r?.videoId) {
          const row = refToRow(r, lib);
          if (!p.tracks!.some((x) => x.id === row.id || x.videoId === row.videoId)) p.tracks!.push(row);
        }
        break;
      }
      case 'removeTrack': { const p = find(a[0]); if (p) p.tracks = p.tracks!.filter((t) => t.id !== Number(a[1])); break; }
      case 'move': {
        const p = find(a[0]); if (!p) break;
        const i = p.tracks!.findIndex((t) => t.id === Number(a[1])); const j = i + Number(a[2]);
        if (i >= 0 && j >= 0 && j < p.tracks!.length) [p.tracks![i], p.tracks![j]] = [p.tracks![j], p.tracks![i]];
        break;
      }
      // Riordino convergente accodato dal drain (op 'reorder'): l'ordine citato
      // vince, le righe non citate restano in coda — stessa semantica del server.
      case 'reorder': {
        const p = find(a[0]); if (!p) break;
        const rank = new Map((a[1] as number[]).map((id, i) => [Number(id), i]));
        const cited = p.tracks!.filter((t) => rank.has(t.id)).sort((x, y) => rank.get(x.id)! - rank.get(y.id)!);
        p.tracks = [...cited, ...p.tracks!.filter((t) => !rank.has(t.id))];
        break;
      }
      default: break;
    }
  }
  return pls;
}

// ---- Segnali locali (coda eventi/ascolti/like) → gusti, recenti, stats ----
// Pesi e chiavi: shared/taste.ts — la stessa tabella di recordEvent (PC).
interface Ev { artist?: string; title?: string; videoId?: string; thumbnail?: string; type?: string; ts?: number; trackId?: number; playedS?: number; durationS?: number }

type TasteRow = { kind: string; value: string; weight: number };

// Azzeramento gusti fatto offline (op 'tasteReset' in coda): i segnali
// precedenti non contano più, come sul PC dopo il drain.
export function pendingTasteResetTs(): number {
  let ts = 0;
  for (const o of readJson<PendingPlOp[]>(PL_KEY(), [])) if (o.op === 'tasteReset' && o.ts > ts) ts = o.ts;
  return ts;
}

// Eventi pendenti con gli stessi aggiustamenti del PC: i play annullati dagli
// skip/hide accoppiati escono (annulPlaysForSkips, stessa finestra del server)
// — il saldo netto di uno skip è −1 e i conteggi skip-vs-play sono reali.
function pendingEvents(u: number, resetTs: number): Ev[] {
  const evs = readJson<Ev[]>(`mh-pending-events:u${u}`, []).filter((e) => (e.ts ?? 0) > resetTs);
  return annulPlaysForSkips(evs);
}

// Segnali pesati per artista (chiave trim-lowercase, come taste_profile sul
// PC) con il timestamp REALE del gesto: il fold li replaya con la stessa
// semantica di bumpTaste — decadimento incluso. Fonti: eventi (annullati),
// completamenti ≥85%, like/unlike remoti E su libreria (prima invisibili!),
// seed di onboarding. `libSynthesis`: in modalità senza PC anche i like già
// presenti nella libreria nota (ancorati ad addedAt, deduplicati dalle op in
// coda — mai doppi). NESSUNA sintesi da playCount: il PC non usa mai il
// conteggio grezzo nei gusti (era una formula inventata, e doppio-contava
// gli stessi ascolti già presenti come eventi).
function collectArtistSignals(u: number, libSynthesis: boolean): Map<string, TasteSignal[]> {
  const resetTs = pendingTasteResetTs();
  const out = new Map<string, TasteSignal[]>();
  const push = (artist: string | undefined, ts: number | undefined, delta: number) => {
    const a = artist?.trim().toLowerCase();
    // Placeholder esclusi come sul PC (applyArtistSignal): un non-artista non
    // deve pesare nel profilo — parità in shared/taste.isPlaceholderArtist.
    if (!a || a.startsWith('[object') || !delta || isPlaceholderArtist(artist)) return;
    const l = out.get(a) ?? [];
    l.push({ ts: ts ?? Date.now(), delta });
    out.set(a, l);
  };
  const after = (x: { ts?: number }) => (x.ts ?? 0) > resetTs;
  for (const e of pendingEvents(u, resetTs)) push(e.artist, e.ts, signalWeight(e.type ?? ''));
  // Completamenti: stessa regola del PC — +1.2 solo se ≥85% (o ≥4 min a durata ignota), i
  // parziali contano come evento ma non muovono i gusti.
  for (const e of readJson<Ev[]>(`mh-pending-listen:u${u}`, []).filter(after))
    push(e.artist, e.ts, listenTasteWeight(e.playedS ?? 0, e.durationS));
  for (const l of readJson<{ liked: boolean; t?: TrackRef; ts?: number }[]>(`mh-pending-likes:u${u}`, []).filter(after))
    push(l.t?.artist, l.ts, signalWeight(l.liked ? 'like' : 'unlike'));
  for (const l of readJson<{ id: number; liked: boolean; ts?: number; artist?: string }[]>(`mh-pending-liblikes:u${u}`, []).filter(after))
    push(l.artist, l.ts, signalWeight(l.liked ? 'like' : 'unlike'));
  // Seed di onboarding accodati (op 'tasteSeed', args [nomi]): sul PC ogni
  // artista vale SEED_WEIGHT (engine.seedTaste) — qui lo stesso peso.
  for (const o of readJson<PendingPlOp[]>(PL_KEY(), []).filter(after))
    if (o.op === 'tasteSeed') for (const n of (o.args[0] as string[]) ?? []) push(n, o.ts, SEED_WEIGHT);
  if (libSynthesis && !resetTs) {
    // Like già presenti in libreria: coprono il pre-storia delle code (cache
    // PC senza cache gusti). Dedup: una traccia con op di like in coda è già
    // contata dal segnale — mai due volte.
    const pendIds = new Set(readJson<{ id: number }[]>(`mh-pending-liblikes:u${u}`, []).map((x) => x.id));
    const pendVids = new Set(readJson<{ videoId: string }[]>(`mh-pending-likes:u${u}`, []).map((x) => x.videoId));
    for (const t of knownLibrary()) {
      if (!t.liked || pendIds.has(t.id) || (t.videoId && pendVids.has(t.videoId))) continue;
      push(t.artist, t.addedAt || undefined, signalWeight('like'));
    }
  }
  return out;
}

// Spillover generi: TAG_SPILL del segnale artista gocciola sul genere noto
// (ID3 libreria → iTunes → MusicBrainz), come la cascata Last.fm/ID3 del PC.
function collectGenreSignals(artistSigs: Map<string, TasteSignal[]>): Map<string, TasteSignal[]> {
  const out = new Map<string, TasteSignal[]>();
  for (const [artist, sigs] of artistSigs) {
    const g = spillGenreOf(normText(artist));
    if (!g) { if (sigs.length) primeSpillGenre(artist); continue; }
    for (const tag of g.split('|').slice(0, 3)) {
      const k = tag.trim().toLowerCase();
      if (!k) continue;
      const l = out.get(k) ?? [];
      for (const s of sigs) l.push({ ts: s.ts, delta: s.delta * TAG_SPILL });
      out.set(k, l);
    }
  }
  return out;
}

// signalsOnly: solo i segnali accodati (da sommare ai gusti già calcolati dal
// PC); altrimenti anche like della libreria nota (modalità senza PC).
// I pesi escono DECADUTI a ora — stessa lettura di tasteProfile sul PC.
export function localTaste(kind?: string, signalsOnly = false): TasteRow[] {
  const u = myUserId();
  const artistSigs = collectArtistSignals(u, !signalsOnly);
  const now = Date.now();
  // L'aggregato compattato (localAgg) è la continuazione esatta della storia
  // espulsa dalle code: il fold riparte dal suo stato (w,t) invece che da
  // zero — mesi di standalone non si dimenticano al cap.
  const aggA = aggTasteBase('artist');
  const aKeys = new Set([...artistSigs.keys(), ...aggA.keys()]);
  const artists: TasteRow[] = [...aKeys]
    .map((value) => {
      const base = aggA.get(value);
      return { kind: 'artist', value, weight: foldTasteSignals(base?.w ?? 0, base?.t ?? 0, artistSigs.get(value) ?? [], now) };
    })
    .filter((r) => r.weight !== 0);
  const genreSigs = collectGenreSignals(artistSigs);
  const aggG = aggTasteBase('genre');
  const gKeys = new Set([...genreSigs.keys(), ...aggG.keys()]);
  const genres: TasteRow[] = [...gKeys]
    .map((value) => {
      const base = aggG.get(value);
      return { kind: 'genre', value, weight: foldTasteSignals(base?.w ?? 0, base?.t ?? 0, genreSigs.get(value) ?? [], now) };
    });
  // In modalità senza PC i generi ID3 della libreria nota fanno da contesto
  // minimo anche senza segnali (pari merito col fallback ID3 del PC): quota
  // piccola, fresca solo se la libreria è recente.
  if (!signalsOnly) {
    harvestLibGenres(knownLibrary());
    for (const t of knownLibrary()) {
      const g = (t.genre ?? '').trim().toLowerCase();
      if (!g) continue;
      const cur = genres.find((x) => x.value === g);
      const d = decayedWeight((t.liked ? 1 : 0.3), t.addedAt || now, now);
      if (cur) cur.weight += d;
      else if (d > 0.01) genres.push({ kind: 'genre', value: g, weight: d });
    }
  }
  const all = [...artists, ...genres].sort((a, b) => b.weight - a.weight);
  return kind ? all.filter((x) => x.kind === kind) : all;
}

// Riga di cache gusti del PC con l'ancora temporale dello snapshot.
export type CachedTasteRow = TasteRow & { at?: number };

// Gusti del PC (ultima copia) + segnali raccolti offline dopo quella copia.
// NON una somma grezza: ogni riga parte dal suo peso allo snapshot e i
// segnali si replayano in ordine con la semantica esatta di bumpTaste
// (decade-poi-somma) — i gusti sul telefono invecchiano come sul PC, i
// blocchi si estinguono in ~90gg anche a PC spento per mesi.
export function mergeTaste(base: (TasteRow & { at?: number })[] | null | undefined, kind?: string): TasteRow[] {
  const reset = pendingTasteResetTs() > 0;
  const now = Date.now();
  const u = myUserId();
  const artistSigs = collectArtistSignals(u, false);
  const genreSigs = collectGenreSignals(artistSigs);
  // L'aggregato compattato copre i segnali espulsi dalle code SENZA mai
  // raggiungere il PC: nessuna sovrapposizione con le righe base (drainati)
  // né con la coda live (non ancora espulsi). Su chiave presente nel base PC
  // il contributo si somma decaduto a ora — approssimazione del fold unico,
  // corretta in segno e ordine di grandezza (caso raro: stessa chiave in
  // entrambe le storie). Su chiave nuova è la continuazione ESATTA.
  const aggA = aggTasteBase('artist');
  const aggG = aggTasteBase('genre');
  const aggContrib = (kind2: string, value: string): number => {
    const e = (kind2 === 'artist' ? aggA : aggG).get(value);
    return e ? decayedWeight(e.w, e.t, now) : 0;
  };
  const m = new Map<string, TasteRow>();
  for (const r of reset ? [] : base ?? []) {
    const anchor = r.at && r.at > 0 ? r.at : now;
    // Righe artista/genere: fold dei segnali pendenti sopra lo snapshot.
    // Tag: nessun segnale locale — solo decadimento dall'ancora a ora.
    const sigs = r.kind === 'artist' ? artistSigs.get(r.value) ?? []
      : r.kind === 'genre' ? genreSigs.get(r.value) ?? []
      : [];
    let w = foldTasteSignals(r.weight, anchor, sigs, now);
    if (r.kind === 'artist' || r.kind === 'genre') w += aggContrib(r.kind, r.value);
    if (w !== 0 || sigs.length === 0) m.set(`${r.kind}|${r.value}`, { kind: r.kind, value: r.value, weight: w });
  }
  // Chiavi nuove, mai viste dal PC: fold dalla base compattata (esatto).
  for (const [value, sigs] of artistSigs) {
    const k = `artist|${value}`;
    if (!m.has(k)) {
      const b = aggA.get(value);
      const w = foldTasteSignals(b?.w ?? 0, b?.t ?? 0, sigs, now);
      if (w !== 0) m.set(k, { kind: 'artist', value, weight: w });
    }
  }
  for (const [value, sigs] of genreSigs) {
    const k = `genre|${value}`;
    if (!m.has(k)) {
      const b = aggG.get(value);
      const w = foldTasteSignals(b?.w ?? 0, b?.t ?? 0, sigs, now);
      if (w !== 0) m.set(k, { kind: 'genre', value, weight: w });
    }
  }
  // Chiavi SOLO nell'aggregato: storia compattata senza segnali live né
  // copia PC — il peso decaduto a ora basta da solo.
  for (const [value, e] of aggA) {
    const k = `artist|${value}`;
    if (!m.has(k)) {
      const w = decayedWeight(e.w, e.t, now);
      if (w !== 0) m.set(k, { kind: 'artist', value, weight: w });
    }
  }
  for (const [value, e] of aggG) {
    const k = `genre|${value}`;
    if (!m.has(k)) {
      const w = decayedWeight(e.w, e.t, now);
      if (w !== 0) m.set(k, { kind: 'genre', value, weight: w });
    }
  }
  const all = [...m.values()].sort((a, b) => b.weight - a.weight);
  return kind ? all.filter((x) => x.kind === kind) : all;
}

// ---- Affinità per brano, contesto orario, co-ascolti: le stesse viste del
// PC (engine.ts) ricostruite sul log pendente. In modalità senza PC il log è
// TUTTA la storia → parità piena; a PC spento copre il periodo offline, e la
// cache affinità del PC (mh-aff-cache) porta il resto. ----

// Eventi rilevanti per l'affinità brano, con la classe dei completamenti.
function affinityEvents(u: number): { key: string; type: string; ts: number }[] {
  const resetTs = pendingTasteResetTs();
  const out: { key: string; type: string; ts: number }[] = [];
  const push = (artist: string | undefined, title: string | undefined, type: string, ts: number | undefined) => {
    if (!artist || !title || !AFFINITY_WEIGHT[type]) return;
    out.push({ key: trackBaseKey(artist, title), type, ts: ts ?? 0 });
  };
  for (const e of pendingEvents(u, resetTs)) push(e.artist, e.title, e.type ?? '', e.ts);
  for (const e of readJson<Ev[]>(`mh-pending-listen:u${u}`, []).filter((x) => (x.ts ?? 0) > resetTs)) {
    const cls = listenClass(e.playedS ?? 0, e.durationS);
    if (cls) push(e.artist, e.title, cls, e.ts);
  }
  for (const l of readJson<{ liked: boolean; t?: TrackRef; ts?: number }[]>(`mh-pending-likes:u${u}`, []))
    if ((l.ts ?? 0) > resetTs && l.t) push(l.t.artist, l.t.title, l.liked ? 'like' : 'unlike', l.ts);
  for (const l of readJson<{ liked: boolean; ts?: number; artist?: string; title?: string }[]>(`mh-pending-liblikes:u${u}`, []))
    if ((l.ts ?? 0) > resetTs && l.artist && l.title) push(l.artist, l.title, l.liked ? 'like' : 'unlike', l.ts);
  return out;
}

// Saldo brano decaduto (stessa tabella AFFINITY_WEIGHT del PC). La copia del
// PC (scaricata quando era online) copre la storia pre-offline; i segnali
// pendenti la aggiornano; l'aggregato compattato copre ciò che la coda ha
// espulso. Chiave base: un remaster eredita il saldo.
export function localAffinity(): Map<string, number> {
  const u = myUserId();
  const out = new Map<string, number>();
  const cached = readJson<{ at?: number; rows?: [string, number][] }>(`mh-aff-cache:u${u}`, {});
  const resetTs = pendingTasteResetTs();
  const now = Date.now();
  // I saldi della cache sono ancorati allo snapshot (`at`): come i pesi
  // gusti decadono nel tempo — half-life unica 40gg della tabella. Prima
  // restavano congelati: un saldo di mesi fa pesava come fosse di ieri.
  const cacheAgeDays = cached.at ? Math.max(0, (now - cached.at) / 86_400_000) : 0;
  const cacheDecay = Math.pow(0.5, cacheAgeDays / AFFINITY_HALF_LIFE_DAYS);
  if (!resetTs) for (const [k, v] of cached.rows ?? []) out.set(k, v * cacheDecay);
  // Memoria compattata dei segnali espulsi: già decaduta a ora dal modulo.
  for (const [k, v] of aggAffinityRows(now)) out.set(k, (out.get(k) ?? 0) + v);
  const groups = new Map<string, { type: string; ts: number }[]>();
  for (const e of affinityEvents(u)) {
    const l = groups.get(e.key) ?? [];
    l.push({ type: e.type, ts: e.ts });
    groups.set(e.key, l);
  }
  for (const [k, evs] of groups) out.set(k, (out.get(k) ?? 0) + affinityOf(evs, now));
  return out;
}

// Boost contestuale 0..1 per la fascia oraria corrente — la stessa query del
// PC (±2h, feriale/festivo, ultimi 120gg) sul log pendente: gli ascolti del
// telefono portano il ts reale, quindi ora e giorno sono quelli veri.
export function localContextBoosts(now = new Date()): Map<string, number> {
  const out = new Map<string, number>();
  const u = myUserId();
  const h = now.getHours();
  const weekend = now.getDay() === 0 || now.getDay() === 6;
  const counts = new Map<string, number>();
  const cutoff = Date.now() - 120 * 86_400_000;
  const dh2 = (hh: number) => Math.min((hh - h + 24) % 24, (h - hh + 24) % 24) <= 2;
  // Base: la griglia storica del PC (mh-ctx-cache) — gli ascolti di mesi
  // contano anche a PC spento. Il filtro ±2h/feriale-festivo si applica ORA,
  // alla lettura: la griglia è grezza apposta (l'ora della cache non conta).
  const cached = readJson<{ rows?: [string, number, number, number][] }>(`mh-ctx-cache:u${u}`, {});
  if (!pendingTasteResetTs()) {
    for (const [artist, hour, we, n] of cached.rows ?? []) {
      if ((we === 1) !== weekend || !dh2(hour)) continue;
      counts.set(artist, (counts.get(artist) ?? 0) + n);
    }
  }
  // Memoria compattata (segnali espulsi): stessa forma grezza della griglia
  // PC, già decaduta — il filtro ±2h/feriale-festivo vale anche per lei.
  for (const [artist, hour, we, n] of aggCtxRows()) {
    if ((we === 1) !== weekend || !dh2(hour)) continue;
    counts.set(artist, (counts.get(artist) ?? 0) + n);
  }
  const consider = (artist: string | undefined, ts: number | undefined) => {
    if (!artist || !ts || ts < cutoff) return;
    const d = new Date(ts);
    if (!dh2(d.getHours())) return;
    if ((d.getDay() === 0 || d.getDay() === 6) !== weekend) return;
    const a = normText(artist);
    if (a) counts.set(a, (counts.get(a) ?? 0) + 1);
  };
  const resetTs = pendingTasteResetTs();
  for (const e of pendingEvents(u, resetTs)) if (e.type === 'play') consider(e.artist, e.ts);
  for (const e of readJson<Ev[]>(`mh-pending-listen:u${u}`, []).filter((x) => (x.ts ?? 0) > resetTs))
    if (listenClass(e.playedS ?? 0, e.durationS) === 'complete') consider(e.artist, e.ts);
  const max = Math.max(0, ...counts.values());
  if (max < 2) return out; // troppo pochi dati: nessun bias (come il PC)
  for (const [a, n] of counts) out.set(a, n / max);
  return out;
}

// Co-ascolti: due play entro 30 minuti = stessa sessione (regola del PC sul
// log pendente — annullati inclusi: uno skippato non è un ascolto insieme).
export function localCooc(artist: string, limit = 6): string[] {
  const a0 = normText(artist);
  if (!a0) return [];
  const u = myUserId();
  const resetTs = pendingTasteResetTs();
  const pairs = new Map<string, number>();
  // Base: le coppie storiche del PC (mh-cooc-cache) — la storia pre-offline
  // espande la stazione anche a PC spento da settimane. Le chiavi sono norm
  // su entrambi i lati (artist_cooc memorizza la forma normalizzata).
  if (!resetTs) {
    const cached = readJson<{ rows?: [string, string, number][] }>(`mh-cooc-cache:u${u}`, {});
    for (const [a, b, n] of cached.rows ?? []) {
      if (a === a0 && b !== a0) pairs.set(b, (pairs.get(b) ?? 0) + n);
      else if (b === a0 && a !== a0) pairs.set(a, (pairs.get(a) ?? 0) + n);
    }
  }
  // Coppie compattate dei play espulsi dalla coda: la storia lunga dei
  // co-ascolti sopravvive al cap — decisiva in standalone puro, dove la
  // cache PC non esiste affatto.
  for (const [a, b, n] of aggCoocRows()) {
    if (a === a0 && b !== a0) pairs.set(b, (pairs.get(b) ?? 0) + n);
    else if (b === a0 && a !== a0) pairs.set(a, (pairs.get(a) ?? 0) + n);
  }
  // Le coppie del log pendente si SOMMANO: se un evento è ancora in coda non
  // è nella storia del PC — e anche dopo il drain contare di più ciò che è
  // recente è la direzione giusta (la cache si ri-allinea al prossimo sync).
  const plays = pendingEvents(u, resetTs)
    .filter((e) => e.type === 'play' && e.artist)
    .sort((x, y) => (x.ts ?? 0) - (y.ts ?? 0));
  let prev: { a: string; ts: number } | null = null;
  for (const p of plays) {
    const a = normText(p.artist ?? '');
    const ts = p.ts ?? 0;
    if (prev && a && prev.a && a !== prev.a && ts - prev.ts <= 30 * 60_000) {
      if (prev.a === a0) pairs.set(a, (pairs.get(a) ?? 0) + 1);
      else if (a === a0) pairs.set(prev.a, (pairs.get(prev.a) ?? 0) + 1);
    }
    if (a) prev = { a, ts };
  }
  return [...pairs.entries()].sort((x, y) => y[1] - x[1]).slice(0, limit).map(([k]) => k);
}

// Chiavi "artista|titolo-base" dei brani con segnale negativo offline
// (skip/hide/unlike): le stazioni locali li escludono come fa il PC col
// filtro cinico — uno skip "Song" copre anche "Song (Remastered)".
// La chiave è shared/taste.trackBaseKey — identica al server.
export { trackBaseKey };

// Chiavi "artista|titolo-base" dei brani da non riproporre — LA STESSA REGOLA
// del PC (negativeTracks): almeno 2 skip/hide E più che i play, conteggiati
// sul log pendente DOPO l'annullamento dei play accoppiati. Prima bastava UN
// solo skip (magari una distrazione) per sotterrare il brano offline mentre
// il PC lo serviva ancora — divergenza, non approssimazione. Gli unlike non
// entrano: come sul PC pesano sull'artista (−3, spesso bloccante), non sul
// brano specifico.
export function localSkipKeys(): Set<string> {
  const u = myUserId();
  const resetTs = pendingTasteResetTs();
  const out = new Set<string>();
  // Copia cachata dei "da non riproporre" del PC (remoteApi.library.negatives):
  // deriva dagli eventi storici, che un tasteReset NON cancella — per questo
  // la cache resta valida anche dopo un reset accodato (parità col server).
  const neg = readJson<{ at?: number; keys?: string[] }>(`mh-neg-cache:u${u}`, {});
  for (const k of neg.keys ?? []) out.add(k);
  // Conteggi DECADUTI (half-life 90gg, negUnitWeight/negBuried — la regola
  // ESATTA del PC): la sepoltura si estingue nel tempo anche in standalone
  // puro, e i play contano come contro-prova. Compattati (già decaduti a ora
  // dal modulo) + coda live (pesata per ts del gesto).
  const now = Date.now();
  const counts = new Map<string, { sk: number; pl: number }>();
  for (const [k, e] of aggNegCounts(now)) {
    counts.set(k, { sk: e.sk, pl: e.pl });
  }
  for (const e of pendingEvents(u, resetTs)) {
    if (!e.artist || !e.title) continue;
    if (e.type !== 'skip' && e.type !== 'hide' && e.type !== 'play') continue;
    const k = trackBaseKey(e.artist, e.title);
    const w = negUnitWeight(e.ts ?? now, now);
    const c = counts.get(k) ?? { sk: 0, pl: 0 };
    if (e.type === 'play') c.pl += w;
    else c.sk += w;
    counts.set(k, c);
  }
  for (const [k, c] of counts) if (negBuried(c.sk, c.pl)) out.add(k);
  return out;
}

export function localRecent(limit = 10): TrackRef[] {
  const out: TrackRef[] = [];
  const seen = new Set<string>();
  const evs = readJson<Ev[]>(`mh-pending-events:u${myUserId()}`, []).filter((e) => e.type === 'play' && e.videoId);
  for (const e of evs.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0))) {
    if (seen.has(e.videoId!)) continue;
    seen.add(e.videoId!);
    out.push({ videoId: e.videoId!, title: e.title ?? '', artist: e.artist ?? '', thumbnail: e.thumbnail, source: 'ytmusic' });
    if (out.length >= limit) break;
  }
  return out;
}

export function localStats(base?: AppStats | null): AppStats {
  const lib = knownLibrary();
  const taste = localTaste();
  const pls = overlayPlaylists(readJson<Playlist[]>(`mh-pl-cache:u${myUserId()}`, []));
  return {
    trackCount: base?.trackCount ?? lib.length,
    totalMinutes: base?.totalMinutes ?? Math.round(lib.reduce((s, t) => s + (t.durationS ?? 0), 0) / 60),
    playlistCount: pls.length,
    burnedCount: base?.burnedCount ?? 0,
    topArtists: base?.topArtists?.length ? base.topArtists : taste.filter((t) => t.kind === 'artist' && t.weight > 0).slice(0, 8).map((t) => ({ artist: t.value, weight: t.weight })),
    topGenres: base?.topGenres?.length ? base.topGenres : taste.filter((t) => t.kind === 'genre').slice(0, 8).map((t) => ({ genre: t.value, weight: t.weight })),
  };
}

// ---- Backup del dispositivo (modalità senza PC / trasloco su un telefono nuovo) ----
// Tutto lo stato locale mh-* tranne il pairing (token del PC), le cache
// rigenerabili pesanti e lo stato per-dispositivo (mh-device-*: volume e muto
// sono dell'apparecchio — importarli porterebbe un muto su un telefono nuovo).
// I brani scaricati (IndexedDB) non entrano: pesano GB —
// l'indice sì, e le righe senza file vengono ripulite al primo reconcile.
const SKIP_KEYS = /^(mh-remote-conf|mh-was-online|mh-update-|mh-home-cache|mh-trends-cache|mh-auto-cache|mh-device-)/;
export interface DeviceBackup { app: 'masterhype-device'; version: 1; exportedAt: number; user: number; keys: Record<string, string> }
export function exportDeviceBackup(): DeviceBackup {
  const keys: Record<string, string> = {};
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith('mh-') || SKIP_KEYS.test(k)) continue;
    const v = localStorage.getItem(k);
    if (v != null) keys[k] = v;
  }
  return { app: 'masterhype-device', version: 1, exportedAt: Date.now(), user: myUserId(), keys };
}
// Merge conservativo: le chiavi già presenti sul dispositivo vincono, tranne le
// code pending che vengono UNITE (sono segnali, non stato: duplicarle è innocuo
// grazie al dedup del drain, perderle no).
export function importDeviceBackup(raw: unknown): number {
  const b = raw as Partial<DeviceBackup>;
  if (b?.app !== 'masterhype-device' || !b.keys || typeof b.keys !== 'object') throw new Error('backup del telefono non valido');
  let n = 0;
  for (const [k, v] of Object.entries(b.keys)) {
    if (!k.startsWith('mh-') || SKIP_KEYS.test(k) || typeof v !== 'string') continue;
    const cur = localStorage.getItem(k);
    if (cur == null) { localStorage.setItem(k, v); n++; continue; }
    if (k.startsWith('mh-pending-')) {
      try {
        const a = JSON.parse(cur) as unknown[]; const bb = JSON.parse(v) as unknown[];
        if (Array.isArray(a) && Array.isArray(bb)) {
          const seen = new Set(a.map((x) => JSON.stringify(x)));
          const merged = [...bb.filter((x) => !seen.has(JSON.stringify(x))), ...a];
          localStorage.setItem(k, JSON.stringify(merged)); n++;
        }
      } catch { /* chiave corrotta: si tiene quella del dispositivo */ }
    }
  }
  return n;
}
