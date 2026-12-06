import { describe, it, expect } from 'vitest';

// Test LIVE del motore offline del telefono (gated: MH_LIVE — mai in CI).
// Rete vera verso YouTube/Deezer/iTunes, gusti seminati in localStorage:
// verifica che la modalità senza PC produca suggerimenti RILEVANTI e
// SUONABILI — la parità che l'utente deve percepire.

const LIVE = !!process.env.MH_LIVE;

const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => store.clear(),
};

import { offlineSuggest, offlineStation } from '../src/renderer/src/offlineRec';
import type { LibraryTrack } from '../src/shared/types';

// Profilo seminato: ama Vasco/Ligabue (rock italiano), genere rock positivo.
// Formato envelope {at, rows} come lo scrive la cache del PC.
const seedTaste = () => {
  store.set('mh-taste-cache:u1:artist', JSON.stringify({ at: Date.now(), rows: [
    { kind: 'artist', value: 'vasco rossi', weight: 4 },
    { kind: 'artist', value: 'ligabue', weight: 3 },
  ] }));
  store.set('mh-taste-cache:u1:genre', JSON.stringify({ at: Date.now(), rows: [
    { kind: 'genre', value: 'rock', weight: 3 },
    { kind: 'genre', value: 'pop', weight: 1.5 },
  ] }));
};

const libRow = (over: Partial<LibraryTrack>): LibraryTrack => ({
  id: 1, videoId: 'x', title: 'x', artist: 'x', filePath: '/x',
  addedAt: 0, playCount: 0, liked: false, source: 'ytmusic', ...over,
});

describe.skipIf(!LIVE)('motore offline LIVE — parità percepita', () => {
  it('offlineSuggest: suggerimenti suonabili e pertinenti ai gusti seminati', { timeout: 120_000 }, async () => {
    seedTaste();
    const library = [
      libRow({ id: 1, videoId: 'hmm', title: 'Albachiara', artist: 'Vasco Rossi', liked: true, playCount: 10 }),
    ];
    const s = await offlineSuggest(library, []);
    expect(s.length).toBeGreaterThan(3);
    // tutti suonabili: nessun candidato senza videoId sopravvive
    expect(s.every((t) => !!t.videoId)).toBe(true);
    // pertinenza: almeno un artista della costellazione rock italiana vicina
    // ai semi (grafo Deezer/upNext) — niente musica random o compilation
    const italianRock = /vasco|ligabue|luciano|nannini|grignani|negramaro|ramazzotti|zucchero|ferro|baglioni|venditti|carboni|dalla|finardi|berte|bertè|gianna|afterhours|subsonica|caparezza|maneskin|måneskin/i;
    const hits = s.filter((t) => italianRock.test(t.artist ?? '')).length;
    expect(hits).toBeGreaterThan(0);
    // niente junk da compilation
    expect(s.every((t) => !/various|gym beats|workout|karaoke/i.test(t.artist ?? ''))).toBe(true);
    console.log('suggest:', s.slice(0, 8).map((t) => `${t.artist} — ${t.title}`).join(' | '));
  });

  it('stazione per-te: scaletta piena, suonabile, mista familiari/scoperte', { timeout: 180_000 }, async () => {
    seedTaste();
    const library = [
      libRow({ id: 1, videoId: 'hmm', title: 'Albachiara', artist: 'Vasco Rossi', liked: true, playCount: 10 }),
      libRow({ id: 2, videoId: 'hmm2', title: 'Certe notti', artist: 'Ligabue', liked: true, playCount: 8 }),
    ];
    const tracks = await offlineStation('per-te', library, []);
    expect(tracks.length).toBeGreaterThan(10);
    expect(tracks.every((t) => !!t.videoId)).toBe(true);
    // varietà: almeno 4 artisti distinti nella scaletta
    const artists = new Set(tracks.map((t) => (t.artist ?? '').toLowerCase()));
    expect(artists.size).toBeGreaterThanOrEqual(4);
    console.log('per-te:', tracks.slice(0, 10).map((t) => `${t.artist} — ${t.title}`).join(' | '));
    console.log('artisti distinti:', artists.size, 'su', tracks.length);
  });
});
