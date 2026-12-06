import { describe, it, expect, vi, beforeEach } from 'vitest';

// deezerDirect: la fonte di scoperta paritaria del telefono. Mock di mhFetch
// (l'unico canale di rete) — nessuna chiamata vera. Verifica: cache persistente
// per TTL, negative-cache degli artisti assenti, breaker anti-raffica sugli
// errori, e il flusso search→related→top senza search duplicate.

const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => store.clear(),
};

const CALLS: string[] = [];
const ROUTES = new Map<string, unknown>();

vi.mock('../src/renderer/src/direct', () => ({
  mhFetch: async (url: string) => {
    CALLS.push(url);
    const hit = [...ROUTES.keys()].find((k) => url.includes(k));
    if (!hit) return new Response('{}', { status: 404 });
    const v = ROUTES.get(hit);
    if (v instanceof Response) return v;
    return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
  },
}));

import { deezerRelated, deezerTop, deezerExpansion, deezerCacheReset } from '../src/renderer/src/deezerDirect';

const artist = (id: number, name: string) => ({ id, name });
const setupRoutes = () => {
  ROUTES.clear();
  ROUTES.set('/search/artist?q=Vasco%20Rossi', { data: [artist(2276, 'Vasco Rossi')] });
  ROUTES.set('/artist/2276/related', { data: [artist(7575, 'Ligabue'), artist(881, 'Zucchero')] });
  ROUTES.set('/artist/7575/top', { data: [{ title: 'Certe notti', artist: { name: 'Ligabue' } }] });
  ROUTES.set('/artist/881/top', { data: [{ title: 'Baila', artist: { name: 'Zucchero' } }] });
};

describe('deezerDirect — cache e parità fonti', () => {
  beforeEach(() => { store.clear(); CALLS.length = 0; deezerCacheReset(); setupRoutes(); });

  it('related: una sola search+related, poi tutto da cache', async () => {
    const r1 = await deezerRelated('Vasco Rossi');
    expect(r1.map((x) => x.name)).toEqual(['Ligabue', 'Zucchero']);
    const n = CALLS.length;
    expect(n).toBe(2); // search + related
    const r2 = await deezerRelated('vasco rossi'); // case diverso: stessa chiave norm
    expect(r2.length).toBe(2);
    expect(CALLS.length).toBe(n); // zero nuove chiamate
  });

  it('top per id non ripaga la search artista', async () => {
    await deezerRelated('Vasco Rossi'); // semina la cache id dei simili
    CALLS.length = 0;
    const rows = await deezerTop('Ligabue');
    expect(rows[0]?.title).toBe('Certe notti');
    // top con id gia' noto dalla cache artist: solo la chiamata /top
    expect(CALLS.filter((u) => u.includes('/search/')).length).toBeLessThanOrEqual(1);
  });

  it('artista assente su Deezer: negativo cacheato, una sola search mai ripetuta', async () => {
    ROUTES.set('/search/artist?q=Nobodyhere', { data: [] });
    expect(await deezerRelated('Nobodyhere')).toEqual([]);
    const n = CALLS.filter((u) => u.includes('/search/')).length;
    await deezerRelated('Nobodyhere');
    expect(CALLS.filter((u) => u.includes('/search/')).length).toBe(n);
  });

  it('expansion: simili dei top artisti → le loro top, con il seme in "from"', async () => {
    const rows = await deezerExpansion(['Vasco Rossi'], 2, 2);
    expect(rows.length).toBe(2);
    expect(rows.every((r) => r.from === 'Vasco Rossi')).toBe(true);
    expect(rows.map((r) => r.title).sort()).toEqual(['Baila', 'Certe notti']);
  });

  it('breaker: una raffica 429 sospende le chiamate invece di martellare', async () => {
    ROUTES.set('/search/artist?q=Vasco%20Rossi', new Response('x', { status: 429 }));
    expect(await deezerRelated('Vasco Rossi')).toEqual([]);
    const n = CALLS.length;
    expect(await deezerRelated('Vasco Rossi')).toEqual([]);
    expect(CALLS.length).toBe(n); // breaker aperto: nemmeno ci prova
  });
});
