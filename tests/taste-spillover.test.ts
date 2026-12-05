import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

// Spillover generi del PC: un segnale su un artista deve gocciolare sui tag
// anche SENZA chiave Last.fm. Il telefono usa la cascata ID3 → iTunes →
// MusicBrainz; qui l'equivalente server è sources.artistGenreTags
// (Last.fm → iTunes → MusicBrainz). Se library.ts chiama lastfmArtistTags
// direttamente, questo test resta muto come il profilo degli utenti zero-config.

const db = new DatabaseSync(':memory:');
db.exec(`
  CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, track_id INTEGER, artist TEXT, genre TEXT, type TEXT NOT NULL,
    ts INTEGER NOT NULL, user_id INTEGER NOT NULL DEFAULT 1, title TEXT, video_id TEXT, thumbnail TEXT,
    hour INTEGER, dow INTEGER, played_s INTEGER, duration_s INTEGER, eid TEXT);
  CREATE TABLE taste_profile (kind TEXT, value TEXT, weight REAL DEFAULT 0, updated_at INTEGER, user_id INTEGER DEFAULT 1, PRIMARY KEY (kind,value,user_id));
  CREATE TABLE artist_cooc (user_id INTEGER, a TEXT, b TEXT, n INTEGER DEFAULT 1, ts INTEGER, PRIMARY KEY (user_id,a,b));
  CREATE TABLE usage (user_id INTEGER, name TEXT, n INTEGER DEFAULT 1, ts INTEGER, PRIMARY KEY (user_id,name));
  CREATE TABLE tracks (id INTEGER PRIMARY KEY, video_id TEXT, title TEXT, artist TEXT, genre TEXT, deleted_at INTEGER);
`);

const src = vi.hoisted(() => ({
  // Simula l'assenza di chiave: il detector diretto Last.fm non sa nulla.
  lastfmArtistTags: vi.fn(async () => [] as string[]),
  // …ma la cascata zero-config sa classificare l'artista.
  artistGenreTags: vi.fn(async () => ['rock', 'italian rock', 'indie rock', 'fourth-tag']),
}));

vi.mock('../src/main/db', () => ({ getDb: () => db }));
vi.mock('../src/main/settings', () => ({ getSettings: () => ({ country: 'IT' }) }));
vi.mock('../src/main/services/ytmusic', () => ({ charts: async () => [] }));
vi.mock('../src/main/services/sources', () => ({
  deezerChart: async () => [],
  deezerArtistTop: async () => [],
  itunesArtistGenre: async () => null,
  lastfmArtistTags: src.lastfmArtistTags,
  artistGenreTags: src.artistGenreTags,
}));

const library = await import('../src/main/services/library');
const flushAsync = () => new Promise((r) => setTimeout(r, 40));

beforeEach(() => {
  db.exec('DELETE FROM events; DELETE FROM taste_profile; DELETE FROM artist_cooc; DELETE FROM tracks');
  vi.clearAllMocks();
});

describe('spillover tag del motore gusti PC', () => {
  it('senza chiave Last.fm passa dalla cascata artistGenreTags', async () => {
    library.recordEvent(null, 'Vasco Rossi', 'play', { title: 'Sally', videoId: 'spill-v1' }, 9);
    await flushAsync();

    expect(src.artistGenreTags).toHaveBeenCalledWith('Vasco Rossi');
    expect(src.lastfmArtistTags).not.toHaveBeenCalled();
    const rows = db.prepare("SELECT value, weight FROM taste_profile WHERE kind='tag' AND user_id=9 ORDER BY value").all() as
      { value: string; weight: number }[];
    expect(rows.map((r) => r.value)).toEqual(['indie rock', 'italian rock', 'rock']); // solo i primi 3 tag
    for (const r of rows) expect(r.weight).toBeCloseTo(0.35, 5); // play 1 × TAG_SPILL
  });

  it('il genere ID3 del file resta attivo insieme alla cascata', async () => {
    db.prepare('INSERT INTO tracks (id,video_id,title,artist,genre) VALUES (41,?,?,?,?)')
      .run('spill-v2', 'Brano', 'Vasco Rossi', 'pop rock');
    library.recordEvent(41, 'Vasco Rossi', 'play', { title: 'Brano', videoId: 'spill-v2' }, 10);
    await flushAsync();

    const tag = db.prepare("SELECT weight FROM taste_profile WHERE kind='tag' AND value='rock' AND user_id=10").get() as { weight: number };
    const genre = db.prepare("SELECT weight FROM taste_profile WHERE kind='genre' AND value='pop rock' AND user_id=10").get() as { weight: number };
    expect(tag.weight).toBeCloseTo(0.35, 5);
    expect(genre.weight).toBeCloseTo(0.35, 5);
  });
});
