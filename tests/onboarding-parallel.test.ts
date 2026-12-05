import { describe, it, expect, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

// Regressione: il primo avvio non deve pagare i lookup iTunes in serie.
// Il mock misura la concorrenza massima: prima era sempre 1.

const state = vi.hoisted(() => ({ active: 0, maxActive: 0 }));
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, track_id INTEGER, artist TEXT, type TEXT, title TEXT, video_id TEXT, thumbnail TEXT, ts INTEGER, user_id INTEGER, played_s INTEGER, duration_s INTEGER, hour INTEGER, dow INTEGER, eid TEXT);
CREATE TABLE taste_profile (kind TEXT, value TEXT, weight REAL, updated_at INTEGER, user_id INTEGER, PRIMARY KEY(kind,value,user_id));
CREATE TABLE artist_cooc (user_id INTEGER, a TEXT, b TEXT, n INTEGER, ts INTEGER, PRIMARY KEY(user_id,a,b));
CREATE TABLE tracks (id INTEGER PRIMARY KEY, artist TEXT, genre TEXT, deleted_at INTEGER);`);

vi.mock('../src/main/db', () => ({ getDb: () => db }));
vi.mock('../src/main/settings', () => ({ getSettings: () => ({ country: 'IT' }) }));
vi.mock('../src/main/services/ytmusic', () => ({
  charts: async () => Array.from({ length: 6 }, (_, i) => ({ videoId: `v${i}`, title: `T${i}`, artist: `Chart ${i}` })),
}));
vi.mock('../src/main/services/sources', () => ({
  deezerChart: async () => Array.from({ length: 2 }, (_, i) => ({ title: `D${i}`, artist: `Deezer ${i}`, rank: i })),
  deezerArtistTop: async () => [],
  itunesArtistGenre: async () => {
    state.active++;
    state.maxActive = Math.max(state.maxActive, state.active);
    await new Promise((r) => setTimeout(r, 15));
    state.active--;
    return null;
  },
  artistGenreTags: async () => [],
}));

import { onboardArtists } from '../src/main/services/engine';

describe('onboardArtists — lookup iTunes parallelizzato', () => {
  it('usa un pool invece di attendere un artista alla volta', async () => {
    state.active = 0; state.maxActive = 0;
    const list = await onboardArtists();
    expect(list.length).toBeGreaterThan(0);
    expect(state.maxActive).toBeGreaterThan(1);
  });
});
