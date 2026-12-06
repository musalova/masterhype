import {
  decayedWeight, signalWeight, listenTasteWeight, listenClass, trackBaseKey,
  normText, AFFINITY_WEIGHT, AFFINITY_HALF_LIFE_DAYS, TAG_SPILL, annulPlaysForSkips,
  negCountStep, negCountAt, isPlaceholderArtist,
} from '../../shared/taste';
import { myUserId } from './remote';
import { spillGenreOf } from './spillGenres';

// MEMORIA COMPATTATA DI LUNGO PERIODO — il database dei gusti "senza PC".
//
// Problema: in modalità senza PC le code pendingSync NON si drenano mai —
// sono la storia d'ascolto dell'utente. Ma i cap (1500 eventi, 800 listen)
// bastano per 3-8 settimane di uso intenso: oltre, l'eviction buttava i
// segnali più vecchi nel nulla. Il telefono — device di riproduzione
// PRIMARIO — dimenticava mesi di gusti: pesi artista, brani da non
// riproporre, affinità, co-ascolti, abitudini orarie.
//
// Soluzione: ciò che l'eviction espelle dalle code non muore — viene
// COMPATTATO in questo aggregato. La matematica è esatta, non approssimata:
//
//  · gusti artista/genere: il fold dei segnali è una macchina a stati (w,t)
//    — decade-poi-somma, stessa semantica di bumpTaste. Compattare una fetta
//    e riprendere dopo dà il risultato IDENTICO del fold unico, perché lo
//    stato (peso, ancora) è tutto ciò che serve per continuare.
//  · affinità brano: somma di pesi decaduti a mezza-vita unica (40gg) —
//    anch'essa una macchina a stati (saldo, ancora), composizione esatta.
//  · negativi (skip vs play): conteggi DECADUTI (half-life 90gg, stessa
//    macchina a stati del gusto — shared/taste.negCountStep) — esatta come
//    il fold: la sepoltura si estingue nel tempo anche senza il PC, in
//    parità con la regola negativeTracks del server.
//  · contesto orario e co-ascolti: conteggi con decadimento continuo
//    (60gg/120gg) — approssimazione documentata della finestra mobile del
//    PC (120gg): il segnale è debole per natura, la direzione è quella giusta.
//
// Nessun doppio conteggio per costruzione: ogni evento sta in UN solo posto —
// la coda (draina al PC al reconnect), l'aggregato (espulso dalla coda: il PC
// non lo vedrà mai, resta memoria locale), o il PC (drenato: sparito da
// entrambi). L'aggregato migra `:u1 → :u<id>` col resto al primo pairing e
// continua a integrare la vista offline anche dopo: è storia che il PC non
// ha, senza sovrapposizioni.
//
// tasteReset: azzera TUTTO l'aggregato (wipe + resetAt) — i segnali più
// vecchi del reset non rientrano nemmeno dalle compattazioni successive,
// esattamente come la coda live li ignora (pendingEvents filtra per resetTs).

interface WT { w: number; t: number } // peso gusto w ancorato all'istante t
interface ST { s: number; t: number } // saldo affinità s ancorato a t
// Conteggi skip/play DECADUTI: sk/pl sono i pesi, skt/plt le loro ancore —
// macchina a stati negCountStep (half-life unica 90gg): piegare una fetta e
// riprendere dopo = fold unico. Legacy v1 (interi senza ancore): alla lettura
// si ancorano al momento della migrazione — sovrastima temporanea documentata,
// si auto-corregge in ~90gg di decadimento.
interface NT { sk: number; skt?: number; pl: number; plt?: number }
interface CT { n: number; t: number } // conteggio ancorato (ctx/cooc)

export interface LocalAgg {
  v: 1;
  resetAt: number; // ts dell'ultimo tasteReset — segnali ≤ questo sono morti
  artists: Record<string, WT>; // chiave trim-lowercase (come taste_profile)
  genres: Record<string, WT>;
  aff: Record<string, ST>;   // chiave trackBaseKey
  neg: Record<string, NT>;   // chiave trackBaseKey
  ctx: Record<string, CT>;   // "<artist norm>|<hour>|<we 0/1>"
  cooc: Record<string, CT>;  // "<a>|<b>" norm, ordinate alfabeticamente
}

const KEY = () => `mh-local-agg:u${myUserId()}`;

const empty = (): LocalAgg => ({ v: 1, resetAt: 0, artists: {}, genres: {}, aff: {}, neg: {}, ctx: {}, cooc: {} });

// Specchio in memoria: l'aggregato si legge a ogni computazione gusti
// (anche più volte per schermata) e si scrive solo alle compattazioni.
// Il cambio profilo ricarica la pagina → una cache per chiave è sufficiente.
let mem: { key: string; agg: LocalAgg } | null = null;

export function loadAgg(): LocalAgg {
  const k = KEY();
  if (mem?.key === k) return mem.agg;
  let agg = empty();
  try {
    const j = JSON.parse(localStorage.getItem(k) ?? 'null') as Partial<LocalAgg> | null;
    if (j?.v === 1) agg = { ...empty(), ...j, v: 1 };
  } catch { /* corrotto: si riparte da zero, la coda live supplisce */ }
  // Bonifica placeholder compattati prima del filtro (il telefono è il device
  // primario: mesi di standalone possono aver piegato 'sconosciuto' anche
  // grosso). Stessa migrazione del passo 3 lato PC — qui in lettura perché il
  // file non passa da MIGRATIONS. Le co-occorrenze col placeholder muoiono
  // con lui; il salvataggio è demandato alla prossima compattazione/prune.
  for (const key of Object.keys(agg.artists)) if (isPlaceholderArtist(key)) delete agg.artists[key];
  for (const key of Object.keys(agg.cooc)) {
    const [a, b] = key.split('|');
    if (isPlaceholderArtist(a) || isPlaceholderArtist(b)) delete agg.cooc[key];
  }
  mem = { key: k, agg };
  return agg;
}

function saveAgg(agg: LocalAgg): void {
  mem = { key: KEY(), agg };
  try { localStorage.setItem(KEY(), JSON.stringify(agg)); } catch { /* quota */ }
}

// "Dimentica tutto": l'aggregato muore col profilo gusti — esattamente come
// la coda live smette di contare i segnali pre-reset (resetTs). resetAt
// blinda le compattazioni future: un evento più vecchio del reset non torna.
export function clearLocalAgg(): void {
  const agg = empty();
  agg.resetAt = Date.now();
  saveAgg(agg);
}

// Solo per i test: invalida lo specchio in memoria (in produzione il cambio
// profilo ricarica la pagina, quindi la cache per chiave non si stale-a mai).
export function resetAggMemForTests(): void { mem = null; }

// ---- Passi di fold (macchine a stati) ----
// Gusto: decade il residuo fino al ts del segnale POI somma il delta —
// la composizione di bumpTaste, applicata incrementalmente. decayedWeight è
// l'UNICA formula condivisa (half-life 45/90gg per segno): niente duplicati.
const tasteStep = (e: WT, ts: number, delta: number): void => {
  e.w = decayedWeight(e.w, e.t, ts) + delta;
  e.t = Math.max(e.t, ts);
};
// Affinità: mezza-vita unica 40gg qualunque sia il segno — stessa tabella
// AFFINITY_WEIGHT del PC/telefono, stessa chiave titolo-base.
const affStep = (e: ST, ts: number, w: number): void => {
  const days = Math.max(0, (ts - e.t) / 86_400_000);
  e.s = e.s * Math.pow(0.5, days / AFFINITY_HALF_LIFE_DAYS) + w;
  e.t = Math.max(e.t, ts);
};
// Conteggi "morbidi" (ctx/cooc): decadimento continuo che approssima la
// finestra mobile — half-life per tipo, dichiarata nei commenti di lettura.
const countStep = (e: CT, ts: number, halfLifeDays: number): void => {
  const days = Math.max(0, (ts - e.t) / 86_400_000);
  e.n = e.n * Math.pow(0.5, days / halfLifeDays) + 1;
  e.t = Math.max(e.t, ts);
};

const CTX_HALF_LIFE_DAYS = 60;   // finestra PC: 120gg hard — qui ~soft
const COOC_HALF_LIFE_DAYS = 120; // le coppie invecchiano più lente (stabili)

// Potatura: i pesi decaduti sotto soglia non torneranno mai significativi
// (il decadimento è monotono) — l'aggregato resta piccolo per sempre.
function prune(agg: LocalAgg): void {
  const now = Date.now();
  const decayCount = (n: number, t: number, hl: number) =>
    n * Math.pow(0.5, Math.max(0, (now - t) / 86_400_000) / hl);
  for (const [k, e] of Object.entries(agg.artists)) if (Math.abs(decayedWeight(e.w, e.t, now)) < 0.05) delete agg.artists[k];
  for (const [k, e] of Object.entries(agg.genres)) if (Math.abs(decayedWeight(e.w, e.t, now)) < 0.05) delete agg.genres[k];
  for (const [k, e] of Object.entries(agg.aff)) {
    const s = e.s * Math.pow(0.5, Math.max(0, (now - e.t) / 86_400_000) / AFFINITY_HALF_LIFE_DAYS);
    if (Math.abs(s) < 0.05) delete agg.aff[k];
  }
  for (const [k, e] of Object.entries(agg.ctx)) if (decayCount(e.n, e.t, CTX_HALF_LIFE_DAYS) < 0.3) delete agg.ctx[k];
  for (const [k, e] of Object.entries(agg.cooc)) if (decayCount(e.n, e.t, COOC_HALF_LIFE_DAYS) < 0.3) delete agg.cooc[k];
  // Negativi: ora decadono come sul PC (half-life 90gg) — i conteggi spenti
  // si potano per soglia; il tetto di memoria resta come backstop e continua
  // a privilegiare chi ha skip (il segnale che serve) sui play-only.
  for (const [k, e] of Object.entries(agg.neg)) {
    const skw = negCountAt({ w: e.sk, t: e.skt ?? now }, now);
    const plw = negCountAt({ w: e.pl, t: e.plt ?? now }, now);
    if (Math.max(skw, plw) < 0.05) delete agg.neg[k];
  }
  const NEG_CAP = 4000;
  const entries = Object.entries(agg.neg);
  if (entries.length > NEG_CAP) {
    const withSkips = entries.filter(([, e]) => e.sk > 0);
    const playOnly = entries.filter(([, e]) => e.sk === 0).sort((a, b) => b[1].pl - a[1].pl);
    const keep = new Map<string, NT>();
    for (const [k, e] of withSkips.slice(0, NEG_CAP)) keep.set(k, e);
    for (const [k, e] of playOnly) {
      if (keep.size >= NEG_CAP) break;
      keep.set(k, e);
    }
    agg.neg = Object.fromEntries(keep);
  }
}

// Segnale gusto di un artista + spillover generi — specchio ESATTO di
// collectArtistSignals/collectGenreSignals in localData: chiavi artista
// trim-lowercase, spill TAG_SPILL su massimo 3 tag del genere noto.
function pushTaste(agg: LocalAgg, artist: string | undefined, ts: number, delta: number): void {
  const a = artist?.trim().toLowerCase();
  // Placeholder ('sconosciuto', 'importato'…): parità col PC — l'evento resta
  // storia, il gusto no. Un non-artista in cima al profilo non serve a nulla:
  // i suggerimenti lo escludono comunque come candidato.
  if (!a || a.startsWith('[object') || !delta || isPlaceholderArtist(artist)) return;
  if (ts <= agg.resetAt) return; // morto dal reset: non risorge
  const e = agg.artists[a] ?? { w: 0, t: 0 };
  tasteStep(e, ts, delta);
  agg.artists[a] = e;
  const g = spillGenreOf(normText(artist ?? ''));
  if (!g) return;
  for (const tag of g.split('|').slice(0, 3)) {
    const k = tag.trim().toLowerCase();
    if (!k) continue;
    const ge = agg.genres[k] ?? { w: 0, t: 0 };
    tasteStep(ge, ts, delta * TAG_SPILL);
    agg.genres[k] = ge;
  }
}

// Voce negativi con migrazione legacy: le compattazioni pre-decadimento
// (interi senza ancore, vissute pochi giorni) si ancorano al primo accesso —
// sovrastima di pochi giorni, auto-corretta dal decadimento stesso.
function negEntry(agg: LocalAgg, k: string): NT {
  const n = agg.neg[k] ?? { sk: 0, pl: 0 };
  if (n.skt == null) n.skt = n.sk ? Date.now() : 0;
  if (n.plt == null) n.plt = n.pl ? Date.now() : 0;
  return n;
}

function pushAffinity(agg: LocalAgg, artist: string | undefined, title: string | undefined, type: string, ts: number): void {
  if (!artist || !title || ts <= agg.resetAt) return;
  const w = AFFINITY_WEIGHT[type];
  if (!w) return;
  const k = trackBaseKey(artist, title);
  const e = agg.aff[k] ?? { s: 0, t: 0 };
  affStep(e, ts, w);
  agg.aff[k] = e;
}

export interface AggEv {
  artist?: string; title?: string; videoId?: string; trackId?: number | null;
  type?: string; ts?: number; playedS?: number; durationS?: number;
}

// Eventi play/skip/hide/download espulsi dalla coda: annullamento play→skip
// DENTRO la fetta prima del fold (stessa finestra adattiva del read-path).
// Errore di bordo documentato: un play nella fetta il cui skip è ancora in
// coda resta contato — finestra di pochi minuti su fette vecchie di settimane,
// trascurabile; e vale comunque meno del buco che si chiude.
export function compactEvents(items: AggEv[]): void {
  if (!items.length) return;
  const agg = loadAgg();
  const evs = annulPlaysForSkips(items.filter((e) => (e.ts ?? 0) > agg.resetAt))
    .sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  let prevPlay: { a: string; ts: number } | null = null;
  for (const e of evs) {
    const ts = e.ts ?? 0;
    pushTaste(agg, e.artist, ts, signalWeight(e.type ?? ''));
    pushAffinity(agg, e.artist, e.title, e.type ?? '', ts);
    if (e.artist && e.title) {
      const k = trackBaseKey(e.artist, e.title);
      if (e.type === 'skip' || e.type === 'hide') {
        const n = negEntry(agg, k);
        const c = { w: n.sk, t: n.skt ?? 0 };
        negCountStep(c, ts);
        n.sk = c.w; n.skt = c.t; agg.neg[k] = n;
      } else if (e.type === 'play') {
        const n = negEntry(agg, k);
        const c = { w: n.pl, t: n.plt ?? 0 };
        negCountStep(c, ts);
        n.pl = c.w; n.plt = c.t; agg.neg[k] = n;
      }
    }
    if (e.type === 'play' && e.artist) {
      // Contesto orario: stessa materia prima del PC/log live — ora e
      // feriale/festivo del gesto (il ts viaggia sempre col segnale).
      const d = new Date(ts);
      const we = d.getDay() === 0 || d.getDay() === 6 ? 1 : 0;
      const a = normText(e.artist);
      if (a) {
        const ck = `${a}|${d.getHours()}|${we}`;
        const ce = agg.ctx[ck] ?? { n: 0, t: 0 };
        countStep(ce, ts, CTX_HALF_LIFE_DAYS);
        agg.ctx[ck] = ce;
        // Co-ascolti: play consecutivi di artisti diversi entro 30 minuti —
        // la regola del PC sul log (qui dentro la fetta; i bordi perdono al
        // più una coppia per fetta, irrilevante su scala di mesi). Coppie col
        // placeholder: escluse come in engine.enrichEvent — la catena perde
        // la coppia ma non insegna legami verso un non-artista.
        if (prevPlay && prevPlay.a !== a && ts - prevPlay.ts <= 30 * 60_000
          && !isPlaceholderArtist(e.artist) && !isPlaceholderArtist(prevPlay.a)) {
          const pair = [prevPlay.a, a].sort().join('|');
          const pe = agg.cooc[pair] ?? { n: 0, t: 0 };
          countStep(pe, ts, COOC_HALF_LIFE_DAYS);
          agg.cooc[pair] = pe;
        }
        prevPlay = { a, ts };
      }
    }
  }
  prune(agg);
  saveAgg(agg);
}

// Completamenti di ascolto espulsi: gusto solo se "complete" (stessa regola
// listenTasteWeight del PC), affinità per classe, contesto sui completi.
export function compactListens(items: AggEv[]): void {
  if (!items.length) return;
  const agg = loadAgg();
  for (const e of items.sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))) {
    const ts = e.ts ?? 0;
    if (ts <= agg.resetAt) continue;
    pushTaste(agg, e.artist, ts, listenTasteWeight(e.playedS ?? 0, e.durationS));
    const cls = listenClass(e.playedS ?? 0, e.durationS);
    if (cls) pushAffinity(agg, e.artist, e.title, cls, ts);
    if (cls === 'complete' && e.artist) {
      const d = new Date(ts);
      const we = d.getDay() === 0 || d.getDay() === 6 ? 1 : 0;
      const a = normText(e.artist);
      if (!a) continue;
      const ck = `${a}|${d.getHours()}|${we}`;
      const ce = agg.ctx[ck] ?? { n: 0, t: 0 };
      countStep(ce, ts, CTX_HALF_LIFE_DAYS);
      agg.ctx[ck] = ce;
    }
  }
  prune(agg);
  saveAgg(agg);
}

// Like/unlike espulsi (cap dei distinti, raro): peso like/unlike sul gusto
// e sull'affinità brano — gli artist/title viaggiano nel metadato della
// coda proprio per questo (vedi queueLibLike).
export function compactLikes(items: { liked: boolean; ts?: number; artist?: string; title?: string }[]): void {
  if (!items.length) return;
  const agg = loadAgg();
  for (const l of items.sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))) {
    const ts = l.ts ?? 0;
    if (ts <= agg.resetAt) continue;
    const type = l.liked ? 'like' : 'unlike';
    pushTaste(agg, l.artist, ts, signalWeight(type));
    pushAffinity(agg, l.artist, l.title, type, ts);
  }
  prune(agg);
  saveAgg(agg);
}

// ---- Letture (già decadute a "ora", pronte da sommare alla coda live) ----

// Base (w,t) per il fold dei segnali live: la continuazione esatta della
// macchina a stati — foldTasteSignals(aggW, aggT, liveSigs, now).
export function aggTasteBase(kind: 'artist' | 'genre'): Map<string, WT> {
  const agg = loadAgg();
  return new Map(Object.entries(kind === 'artist' ? agg.artists : agg.genres));
}

// Saldi affinità decaduti a ora — da sommare ad affinityOf() dei segnali live.
export function aggAffinityRows(now = Date.now()): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, e] of Object.entries(loadAgg().aff)) {
    const s = e.s * Math.pow(0.5, Math.max(0, (now - e.t) / 86_400_000) / AFFINITY_HALF_LIFE_DAYS);
    if (s) out.set(k, s);
  }
  return out;
}

// Conteggi skip/play DECADUTI a ora — da sommare ai fold della coda live e
// valutare con negBuried (shared/taste): la stessa regola negativeTracks del
// PC, half-life 90gg — la sepoltura si estingue anche a PC spento per mesi.
export function aggNegCounts(now = Date.now()): Map<string, { sk: number; pl: number }> {
  const out = new Map<string, { sk: number; pl: number }>();
  for (const [k, e] of Object.entries(loadAgg().neg)) {
    // Legacy senza ancore: il peso vale "da ora" (stessa migrazione di negEntry).
    const sk = negCountAt({ w: e.sk, t: e.skt ?? now }, now);
    const pl = negCountAt({ w: e.pl, t: e.plt ?? now }, now);
    if (sk > 0.001 || pl > 0.001) out.set(k, { sk, pl });
  }
  return out;
}

// Righe contesto [artistNorm, hour, weekend, n-decaduto] — la stessa forma
// grezza della griglia del PC (mh-ctx-cache): il filtro ±2h/feriale-festivo
// si applica alla LETTURA in localContextBoosts, mai qui.
export function aggCtxRows(now = Date.now()): [string, number, number, number][] {
  const out: [string, number, number, number][] = [];
  for (const [k, e] of Object.entries(loadAgg().ctx)) {
    const [a, h, we] = k.split('|');
    const n = e.n * Math.pow(0.5, Math.max(0, (now - e.t) / 86_400_000) / CTX_HALF_LIFE_DAYS);
    if (n >= 0.05 && a) out.push([a, Number(h), Number(we), n]);
  }
  return out;
}

// Coppie co-ascolto [a, b, n-decaduto] — chiavi norm, da fondere con quelle
// del log live (somma a parità di coppia, come fa localCooc con la cache PC).
export function aggCoocRows(now = Date.now()): [string, string, number][] {
  const out: [string, string, number][] = [];
  for (const [k, e] of Object.entries(loadAgg().cooc)) {
    const [a, b] = k.split('|');
    const n = e.n * Math.pow(0.5, Math.max(0, (now - e.t) / 86_400_000) / COOC_HALF_LIFE_DAYS);
    if (n >= 0.05 && a && b) out.push([a, b, n]);
  }
  return out;
}
