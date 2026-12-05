import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { trackKey } from '../src/shared/taste';
import type { TrackRef } from '../src/shared/types';

// Regressione: la cache negativa vid_cache vale solo per un esito davvero
// "non trovato". Timeout/errore di rete non devono seppellire il brano per 2 giorni.

const state = vi.hoisted(() => ({ mode: 'empty' as 'empty' | 'error' | 'hang' | 'wrong' | 'match' }));

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE vid_cache (
  k TEXT PRIMARY KEY,
  video_id TEXT NOT NULL,
  thumbnail TEXT,
  duration_s INTEGER,
  fetched_at INTEGER NOT NULL
);
CREATE TABLE tracks (artist TEXT, genre TEXT);`);

vi.mock('../src/main/db', () => ({ getDb: () => db }));
vi.mock('../src/main/settings', () => ({ getSettings: () => ({ country: 'IT' }) }));
vi.mock('../src/main/services/library', () => ({
  tasteProfile: () => [],
  listTracks: () => [],
  negativeTracks: () => [],
  remoteLikes: () => [],
  recentlyPlayed: () => [],
}));
vi.mock('../src/main/services/engine', () => ({
  contextBoosts: () => new Map(),
  cooccurring: () => [],
  trackAffinity: () => new Map(),
  artistRawNames: () => new Map(),
}));
vi.mock('../src/main/services/ytmusic', () => ({
  upNext: async () => [],
  charts: async () => [],
  searchSongs: async (q: string): Promise<TrackRef[]> => {
    if (q === 'Seed best songs') return []; // fallback di radioForArtist: immediato, non coperto dal test
    if (state.mode === 'hang') return new Promise<TrackRef[]>(() => {});
    if (state.mode === 'error') throw new Error('YT throttled');
    if (state.mode === 'wrong') return [{ videoId: 'vWrong', title: 'Canzone Vera', artist: 'Altro Artista', source: 'ytmusic' }];
    if (state.mode === 'match') return [{ videoId: 'vOk', title: 'Canzone Vera', artist: 'Alpha', source: 'ytmusic' }];
    return [];
  },
}));
vi.mock('../src/main/services/sources', () => ({
  deezerChart: async () => [{ title: 'Canzone Vera', artist: 'Alpha', rank: 1 }],
  deezerRelatedArtists: async () => [],
  deezerArtistTop: async (a: string) => (a === 'Seed' ? [{ title: 'Canzone Vera', artist: 'Alpha' }] : []),
  lastfmSimilarArtists: async () => [],
  lastfmSimilarTracks: async () => [],
  tagTopArtists: async () => [],
  tagTopTracks: async () => [],
  spotifyConnected: async () => false,
  spotifyNewReleases: async () => [],
  artistGenreTags: async () => [],
  mbArtistTags: async () => [],
  itunesArtistGenre: async () => null,
}));

const { radioForArtist } = await import('../src/main/services/recommend');
const k = trackKey('Alpha', 'Canzone Vera');
const row = () => db.prepare('SELECT video_id FROM vid_cache WHERE k=?').get(k) as { video_id: string } | undefined;

beforeEach(() => {
  db.prepare('DELETE FROM vid_cache').run();
  state.mode = 'empty';
});

describe('vid_cache — negativi solo se davvero non trovati', () => {
  it('ricerca completata senza risultati: scrive la cache negativa', async () => {
    state.mode = 'empty';
    await radioForArtist(1, 'Seed');
    expect(row()?.video_id).toBe('');
  });

  it('artista non corrispondente: è un non-trovato e scrive la cache negativa', async () => {
    state.mode = 'wrong';
    await radioForArtist(1, 'Seed');
    expect(row()?.video_id).toBe('');
  });

  it('errore di rete/search: NON scrive la cache negativa', async () => {
    state.mode = 'error';
    await radioForArtist(1, 'Seed');
    expect(row()).toBeUndefined();
  });

  it('timeout per-item: NON scrive la cache negativa', async () => {
    vi.useFakeTimers();
    try {
      state.mode = 'hang';
      const p = radioForArtist(1, 'Seed');
      await vi.advanceTimersByTimeAsync(18_000);
      await p;
      expect(row()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('risoluzione positiva: scrive il videoId in cache', async () => {
    state.mode = 'match';
    await radioForArtist(1, 'Seed');
    expect(row()?.video_id).toBe('vOk');
  });
});
