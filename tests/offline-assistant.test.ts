import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { LibraryTrack } from '../src/shared/types';

// Assistente a PC spento (offlineAssistant): parità strutturale col motore PC
// verificata OFFLINE — fetch sempre rotto → il pool di scoperta è vuoto e il
// comportamento deterministico viene dai preferiti in cache + dai filtri dei
// segnali locali (negativi, esclusioni, cap per artista, tetto minuti).

vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('rete assente (test)'); }));

const data = new Map<string, string>();
const storage = new Proxy({
  getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
  setItem: (k: string, v: string) => { data.set(k, String(v)); },
  removeItem: (k: string) => { data.delete(k); },
  clear: () => data.clear(),
} as Record<string | symbol, unknown>, {
  ownKeys: (t) => [...Reflect.ownKeys(t), ...data.keys()],
  getOwnPropertyDescriptor: (t, k) => (data.has(k as string)
    ? { enumerable: true, configurable: true, value: data.get(k as string) }
    : Reflect.getOwnPropertyDescriptor(t, k)),
});
(globalThis as unknown as { localStorage: unknown }).localStorage = storage;

vi.mock('../src/renderer/src/remote', () => ({ myUserId: () => 1, isStandalone: () => false }));

const { offlineAssistant } = await import('../src/renderer/src/offlineRec');

const track = (id: number, over: Partial<LibraryTrack> = {}): LibraryTrack => ({
  id, videoId: `v${id}`, title: `T${id}`, artist: `A${id}`, filePath: `/f${id}.mp3`,
  addedAt: 0, playCount: 0, liked: true, source: 'library', durationS: 200, ...over,
});
const setLib = (rows: LibraryTrack[]) => data.set('mh-lib-cache:u1', JSON.stringify(rows));
const req = { vibe: '', targetMinutes: 0, discoveryPct: 50 } as const;

beforeEach(() => data.clear());

describe('assistente offline — interpretazione del prompt', () => {
  it('parsed riporta seed ed esclusioni come il PC', async () => {
    const r = await offlineAssistant({ ...req, prompt: 'rock anni 90 per un viaggio con Ligabue e Grignani, senza Jovanotti' });
    expect(r.parsed?.seeds.map((s) => s.toLowerCase())).toContain('ligabue');
    expect(r.parsed?.excluded.map((s) => s.toLowerCase())).toContain('jovanotti');
    expect(r.parsed?.extraTags).toContain('90s');
    expect(r.explanation).toContain('senza');
  });
  it('spiegazione sempre presente anche a pool vuoto', async () => {
    const r = await offlineAssistant(req);
    expect(typeof r.explanation).toBe('string');
    expect(r.explanation.length).toBeGreaterThan(10);
    expect(r.tracks).toEqual([]);
  });
});

describe('assistente offline — preferiti senza rete', () => {
  it('i brani amati in libreria entrano nella tracklist anche senza scoperte', async () => {
    setLib([track(1), track(2), track(3)]);
    const r = await offlineAssistant(req);
    expect(r.tracks.length).toBeGreaterThan(0);
    expect(r.tracks.every((t) => t.source === 'library')).toBe(true);
  });
  it('artista escluso dal prompt non entra MAI (neppure se amato)', async () => {
    setLib([track(1, { artist: 'Jovanotti', title: 'Bella' }), track(2, { artist: 'Ligabue', title: 'Certe Notti' })]);
    const r = await offlineAssistant({ ...req, prompt: 'senza Jovanotti' });
    expect(r.tracks.some((t) => /jovanotti/i.test(t.artist ?? ''))).toBe(false);
    expect(r.tracks.some((t) => /ligabue/i.test(t.artist ?? ''))).toBe(true);
  });
  it('i brani negativi (skip >= 2 e più dei play) non entrano anche se piaciuti', async () => {
    setLib([track(1, { artist: 'A1', title: 'Odioso' }), track(2, { artist: 'A2', title: 'Amato' })]);
    const now = Date.now();
    const evs = [
      { artist: 'A1', title: 'Odioso', videoId: 'v1', type: 'skip', ts: now - 1000 },
      { artist: 'A1', title: 'Odioso', videoId: 'v1', type: 'skip', ts: now - 500 },
    ];
    data.set('mh-pending-events:u1', JSON.stringify(evs));
    const r = await offlineAssistant(req);
    expect(r.tracks.some((t) => t.title === 'Odioso')).toBe(false);
    expect(r.tracks.some((t) => t.title === 'Amato')).toBe(true);
  });
  it('cap 3 per artista: il quarto brano dello stesso artista va nei ricambi', async () => {
    setLib(Array.from({ length: 5 }, (_, i) => track(i + 1, { artist: 'Vasco', title: `Song ${i + 1}` })));
    const r = await offlineAssistant(req);
    const inTracks = r.tracks.filter((t) => t.artist === 'Vasco').length;
    expect(inTracks).toBeLessThanOrEqual(3);
    expect(inTracks).toBeGreaterThan(0);
  });
  it('il tetto minuti non viene sforato', async () => {
    setLib(Array.from({ length: 20 }, (_, i) => track(i + 1, { artist: `Art${i}`, durationS: 240 })));
    const r = await offlineAssistant({ ...req, targetMinutes: 10 });
    expect(r.totalMinutes).toBeLessThanOrEqual(10);
    expect(r.tracks.length).toBeLessThanOrEqual(2); // 240s × 3 = 12min > 10 → max 2
  });
  it('dedupe sul titolo base: "Song" e "Song (Live)" non entrano entrambe', async () => {
    setLib([
      track(1, { artist: 'A', title: 'Song' }),
      track(2, { artist: 'A', title: 'Song (Live)' }),
    ]);
    const r = await offlineAssistant(req);
    const songs = r.tracks.filter((t) => t.title.startsWith('Song'));
    expect(songs.length).toBe(1);
  });
});

describe('stazione per-te offline (C3) — filtri dei gusti senza rete', () => {
  it('i brani negativi escono dalla scaletta, i preferiti restano', async () => {
    const { offlineStation } = await import('../src/renderer/src/offlineRec');
    const libRows = [
      track(1, { artist: 'A1', title: 'Saltato' }),
      track(2, { artist: 'A2', title: 'Amato' }),
    ];
    const now = Date.now();
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'A1', title: 'Saltato', videoId: 'v1', type: 'skip', ts: now - 1000 },
      { artist: 'A1', title: 'Saltato', videoId: 'v1', type: 'skip', ts: now - 500 },
    ]));
    const out = await offlineStation('per-te', libRows, []);
    expect(out.some((t) => t.title === 'Saltato')).toBe(false);
    expect(out.some((t) => t.title === 'Amato')).toBe(true);
  });
});

describe('spillover generi offline (A5) — parità TAG_SPILL del PC', () => {
  it('un segnale su un artista gocciola al 35% sul suo genere noto', async () => {
    const { localTaste } = await import('../src/renderer/src/localData');
    const { gcSet } = await import('../src/renderer/src/spillGenres');
    const now = Date.now();
    // Genere noto via il vero percorso di scrittura della cache condivisa
    gcSet('vasco', 'rock');
    // Like fresco: peso 3 → il genere rock riceve 3 × 0.35 ≈ 1.05
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'Vasco', title: 'Sally', videoId: 'x', type: 'play', ts: now - 60_000 },
    ]));
    const genres = localTaste('genre', true); // solo segnali, niente quota catalogo
    const rock = genres.find((g) => g.value === 'rock');
    expect(rock).toBeDefined();
    // play = 1 × TAG_SPILL 0.35, decadimento trascurabile su 1 minuto
    expect(rock!.weight).toBeGreaterThan(0.3);
    expect(rock!.weight).toBeLessThan(0.4);
  });
  it('artista senza genere noto non produce righe genere', async () => {
    const { localTaste } = await import('../src/renderer/src/localData');
    const now = Date.now();
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'Sconosciutissimo', title: 'X', videoId: 'x', type: 'play', ts: now - 60_000 },
    ]));
    expect(localTaste('genre', true)).toEqual([]);
  });
});

describe('decadimento temporale nei segnali locali (A3)', () => {
  it('un like di 90 giorni fa pesa circa un quarto di uno fresco (half-life 45gg)', async () => {
    const { localTaste } = await import('../src/renderer/src/localData');
    const now = Date.now();
    data.set('mh-pending-likes:u1', JSON.stringify([
      { videoId: 'old', liked: true, t: { artist: 'Vecchio', title: 'O', videoId: 'old' }, ts: now - 90 * 86_400_000 },
      { videoId: 'new', liked: true, t: { artist: 'Fresco', title: 'N', videoId: 'new' }, ts: now - 60_000 },
    ]));
    const rows = localTaste('artist', true);
    const vecchio = rows.find((r) => r.value === 'vecchio')!.weight;
    const fresco = rows.find((r) => r.value === 'fresco')!.weight;
    expect(vecchio / fresco).toBeGreaterThan(0.2);
    expect(vecchio / fresco).toBeLessThan(0.3); // 2 half-life = 0.25
  });
  it('i pesi negativi sopravvivono più a lungo (half-life 90gg)', async () => {
    const { localTaste } = await import('../src/renderer/src/localData');
    const now = Date.now();
    // Skip event come evento hide — delta negativo — 90gg fa: dimezzato una
    // volta sola (−1 × 0.5), mentre un positivo sarebbe a 0.25.
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'Detestato', title: 'X', videoId: 'x', type: 'hide', ts: now - 90 * 86_400_000 },
    ]));
    const rows = localTaste('artist', true);
    const w = rows.find((r) => r.value === 'detestato')!.weight;
    expect(w).toBeLessThan(0);
    expect(Math.abs(w)).toBeGreaterThan(0.9); // hide = −2 (signalWeight) → dopo 90gg ≈ −1
    expect(Math.abs(w)).toBeLessThan(1.15);
  });
});
