import { describe, it, expect, beforeEach, vi } from 'vitest';
import { trackBaseKey } from '../src/shared/taste';

// Regressione: trackAffinity è indicizzata su trackBaseKey. "Le tue più
// ascoltate" e il dedup dei like non devono usare la chiave esatta, o i titoli
// con parentesi ("(Remastered)", "(feat. X)") perdono saldo/identità.

const FIX = vi.hoisted(() => ({
  aff: new Map<string, number>(),
  lib: [] as unknown[],
  remote: [] as unknown[],
  recent: [] as unknown[],
}));

vi.mock('../src/main/db', () => ({ getDb: () => ({ prepare: () => ({ get: () => undefined, all: () => [], run: () => ({}) }) }) }));
vi.mock('../src/main/settings', () => ({ getSettings: () => ({ country: 'IT', lastfmApiKey: '', spotifyClientId: '', spotifyClientSecret: '' }) }));
vi.mock('../src/main/services/library', () => ({
  tasteProfile: () => [],
  listTracks: () => FIX.lib,
  negativeTracks: () => [],
  remoteLikes: () => FIX.remote,
  recentlyPlayed: () => FIX.recent,
}));
vi.mock('../src/main/services/engine', () => ({
  contextBoosts: () => new Map(),
  cooccurring: () => [],
  trackAffinity: () => FIX.aff,
  artistRawNames: () => new Map(),
}));
vi.mock('../src/main/services/ytmusic', () => ({
  upNext: async () => [],
  charts: async () => [],
  searchSongs: async () => [],
}));
vi.mock('../src/main/services/sources', () => ({
  deezerChart: async () => [],
  deezerRelatedArtists: async () => [],
  deezerArtistTop: async () => [],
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

const { autoPlaylist } = await import('../src/main/services/recommend');

const localTrack = (extra: Record<string, unknown> = {}) => ({
  id: 1, videoId: 'vLocal', title: 'Song (Remastered)', artist: 'Artist',
  source: 'library', filePath: 'x.mp3', addedAt: 1, playCount: 0, liked: false,
  ...extra,
});

beforeEach(() => {
  FIX.aff = new Map();
  FIX.lib = [];
  FIX.remote = [];
  FIX.recent = [];
});

describe('autoPlaylist — chiavi base dei brani', () => {
  it("top: un titolo con parentesi eredita l'affinità del titolo base", async () => {
    FIX.lib = [localTrack()];
    FIX.aff = new Map([[trackBaseKey('Artist', 'Song'), 4]]);

    const out = await autoPlaylist(1, 'top');

    expect(out.some((t) => t.title === 'Song (Remastered)' && t.artist === 'Artist')).toBe(true);
  });

  it('liked: like locale e like remoto della stessa canzone non si duplicano', async () => {
    FIX.lib = [localTrack({ title: 'Song', liked: true })];
    FIX.remote = [{ videoId: 'vRemote', title: 'Song (feat. Guest)', artist: 'Artist', ts: 20 }];

    const out = await autoPlaylist(1, 'liked');

    expect(out.filter((t) => t.artist === 'Artist')).toHaveLength(1);
    expect(out[0]?.videoId).toBe('vLocal');
  });
});
