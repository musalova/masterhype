import { normText } from '../../shared/taste';
import { myUserId } from './remote';

// Deezer diretto dal telefono — parità delle fonti di scoperta del PC
// (sources.deezerRelatedArtists/deezerArtistTop). L'API è pubblica senza
// chiave; sul telefono passa da mhFetch (CapacitorHttp: niente CORS), in
// browser da fetch semplice — degradata ma non fatale: l'assenza di ACAO
// la fa fallire in silenzio e il pool resta quello YouTube.
//
// I grafi di similarità cambiano lentamente: cache persistente aggressiva
// (artista→id 30gg, related 14gg, top 7gg) — una volta scaldata, una
// generazione costa zero richieste extra anche fuori casa per settimane.
// Breaker condiviso: una raffica di errori/429 sospende le chiamate per
// 10 minuti invece di martellare la rete mobile.

const KEY = () => `mh-deezer-cache:u${myUserId()}`;
const TTL_ARTIST = 30 * 86_400_000;
const TTL_RELATED = 14 * 86_400_000;
const TTL_TOP = 7 * 86_400_000;
const BREAKER_MS = 10 * 60_000;
const DZ = 'https://api.deezer.com';

interface DzCache {
  artist?: Record<string, { at: number; id: number; name: string } | null>;
  related?: Record<string, { at: number; rows: string[] }>;
  top?: Record<string, { at: number; rows: { title: string; artist: string }[] }>;
  blockedAt?: number;
}

let mem: DzCache | null = null;
let memKey = '';
function load(): DzCache {
  const k = KEY();
  // La chiave dipende dall'utente: senza questo controllo un cambio profilo
  // lasciava in memoria la cache dell'utente precedente — e le scoperte di
  // un profilo contaminavano l'altro anche in scrittura.
  if (mem && memKey === k) return mem;
  try { mem = JSON.parse(localStorage.getItem(k) ?? '{}') as DzCache; }
  catch { mem = {}; }
  memKey = k;
  return mem ?? {};
}
function save(): void {
  try {
    const c = load();
    // Cap anti-quota: i dizionari restano bounded anche con anni di scoperte
    for (const sec of ['artist', 'related', 'top'] as const) {
      const rows = Object.entries(c[sec] ?? {});
      if (rows.length > 400) {
        rows.sort((a, b) => ((b[1] as { at?: number })?.at ?? 0) - ((a[1] as { at?: number })?.at ?? 0));
        c[sec] = Object.fromEntries(rows.slice(0, 400)) as never;
      }
    }
    localStorage.setItem(KEY(), JSON.stringify(c));
  } catch { /* quota piena: la cache è un acceleratore, non un dato vitale */ }
}

const dzBlocked = (): boolean => Date.now() - (load().blockedAt ?? 0) < BREAKER_MS;

async function dzGet<T>(path: string): Promise<T | null> {
  if (dzBlocked()) return null;
  try {
    const { mhFetch } = await import('./direct');
    const r = await mhFetch(`${DZ}${path}`);
    if (!r.ok) {
      if (r.status === 403 || r.status === 429) { load().blockedAt = Date.now(); save(); }
      return null;
    }
    return (await r.json()) as T;
  } catch { return null; }
}

// Artista → id Deezer: il match esatto sul nome normalizzato vince sul primo
// risultato ("Queen" non deve diventare "Queensrÿche" — stessa regola iTunes).
export async function deezerArtistId(name: string): Promise<{ id: number; name: string } | null> {
  const a = normText(name);
  if (!a || dzBlocked()) return null;
  const c = load();
  const hit = c.artist?.[a];
  if (hit && Date.now() - hit.at < TTL_ARTIST) return hit.id ? { id: hit.id, name: hit.name } : null;
  const j = await dzGet<{ data?: { id?: number; name?: string }[] }>(`/search/artist?q=${encodeURIComponent(name)}&limit=4`);
  if (!j) return null;
  const res = j.data ?? [];
  const pick = res.find((x) => normText(x.name ?? '') === a) ?? res[0];
  const out = pick?.id ? { id: pick.id, name: String(pick.name ?? name) } : null;
  // Anche il non-trovato si cachea (id 0): un artista inesistente su Deezer
  // non deve ripagare una search a ogni generazione.
  c.artist = c.artist ?? {};
  c.artist[a] = { at: Date.now(), id: out?.id ?? 0, name: out?.name ?? '' };
  save();
  return out?.id ? out : null;
}

// Artisti simili (fino a 20) — stessa fonte del PC: /artist/{id}/related.
// I risultati portano già l'id Deezer: le top successive non ripagano la search.
export async function deezerRelated(name: string): Promise<{ id: number; name: string }[]> {
  const a = normText(name);
  if (!a) return [];
  const c = load();
  const hit = c.related?.[a];
  if (hit && Date.now() - hit.at < TTL_RELATED) {
    // La cache conserva solo i nomi (forma storica): gli id si rileggono gratis
    // dalla cache artist se presenti, altrimenti il chiamante usa il nome.
    return hit.rows.map((n) => ({ id: c.artist?.[normText(n)]?.id ?? 0, name: n }));
  }
  const seed = await deezerArtistId(name);
  if (!seed?.id) return [];
  const j = await dzGet<{ data?: { id?: number; name?: string }[] }>(`/artist/${seed.id}/related?limit=20`);
  if (!j) return [];
  const rows = (j.data ?? []).filter((x) => x?.name).map((x) => ({ id: x.id ?? 0, name: String(x.name) }));
  c.related = { ...(c.related ?? {}), [a]: { at: Date.now(), rows: rows.map((x) => x.name) } };
  c.artist = c.artist ?? {};
  for (const x of rows) if (x.id) c.artist[normText(x.name)] = { at: Date.now(), id: x.id, name: x.name };
  save();
  return rows;
}

// Top tracks di un artista (per nome o direttamente per id) — /artist/{id}/top.
export async function deezerTop(name: string, id?: number): Promise<{ title: string; artist: string }[]> {
  const a = normText(name);
  if (!a) return [];
  const c = load();
  const hit = c.top?.[a];
  if (hit && Date.now() - hit.at < TTL_TOP) return hit.rows;
  const aid = id ?? (await deezerArtistId(name))?.id;
  if (!aid) return [];
  const j = await dzGet<{ data?: { title?: string; artist?: { name?: string } }[] }>(`/artist/${aid}/top?limit=15`);
  if (!j) return [];
  const rows = (j.data ?? []).filter((t) => t?.title).map((t) => ({ title: String(t.title), artist: String(t.artist?.name ?? name) }));
  c.top = { ...(c.top ?? {}), [a]: { at: Date.now(), rows } };
  save();
  return rows;
}

// Espansione "artisti simili → le loro top" — la controparte esatta di
// candidatesFromArtist del PC: per ogni artista del profilo, i simili Deezer
// e di ciascuno i brani migliori. Pacing gentile (3 alla volta): la rete
// mobile non deve accorgersene, e le cache fanno il resto al giro dopo.
export async function deezerExpansion(artists: string[], perArtistTops = 4, similarN = 4): Promise<{ title: string; artist: string; from: string }[]> {
  const out: { title: string; artist: string; from: string }[] = [];
  for (const seed of artists) {
    const similar = (await deezerRelated(seed)).slice(0, similarN);
    for (let i = 0; i < similar.length; i += 3) {
      if (i) await new Promise((r) => setTimeout(r, 120));
      await Promise.all(similar.slice(i, i + 3).map(async (sim) => {
        for (const t of (await deezerTop(sim.name, sim.id || undefined)).slice(0, perArtistTops)) {
          out.push({ ...t, from: seed });
        }
      }));
    }
  }
  return out;
}

// Solo per i test/diagnostica: invalida la copia in memoria.
export function deezerCacheReset(): void { mem = null; }
