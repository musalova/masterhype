import { describe, it, expect, vi, beforeAll } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

// Aggregazione statistiche d'ascolto su SQLite in-memory: schema minimo,
// dipendenze Electron/rete mockate — si testa solo la logica di conteggio.
const db = new DatabaseSync(':memory:');
db.exec(`
  CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, track_id INTEGER, artist TEXT, genre TEXT, type TEXT NOT NULL,
    ts INTEGER NOT NULL, user_id INTEGER NOT NULL DEFAULT 1, title TEXT, video_id TEXT, thumbnail TEXT,
    hour INTEGER, dow INTEGER, played_s INTEGER, duration_s INTEGER, eid TEXT);
  CREATE TABLE tracks (id INTEGER PRIMARY KEY, video_id TEXT, title TEXT, artist TEXT, genre TEXT, deleted_at INTEGER);
  CREATE TABLE playlists (id INTEGER PRIMARY KEY, user_id INTEGER);
  CREATE TABLE burned_cds (id INTEGER PRIMARY KEY, user_id INTEGER);
  CREATE TABLE taste_profile (kind TEXT, value TEXT, weight REAL DEFAULT 0, updated_at INTEGER, user_id INTEGER DEFAULT 1, PRIMARY KEY (kind,value,user_id));
`);
vi.mock('../src/main/db', () => ({ getDb: () => db }));

const DAY = 86_400_000;
const now = Date.now();
const ins = db.prepare(
  'INSERT INTO events (track_id, artist, genre, type, ts, user_id, title, video_id, thumbnail, hour, played_s) VALUES (?,?,?,?,?,?,?,?,?,?,?)');

beforeAll(() => {
  db.prepare('INSERT INTO tracks (id, video_id, title, artist, genre) VALUES (1, ?, ?, ?, ?)').run('vidA', 'Canzone A', 'Artista Uno', 'rock');
  // Nel periodo (ultimi 30gg): Artista Uno dominante, Artista Due secondo
  ins.run(1, 'Artista Uno', null, 'complete', now - 2 * DAY, 1, 'Canzone A', 'vidA', 'thA', 20, 200);
  ins.run(1, 'Artista Uno', null, 'complete', now - 2 * DAY, 1, 'Canzone A', 'vidA', 'thA', 21, 210);
  ins.run(1, 'Artista Uno', null, 'partial', now - 3 * DAY, 1, 'Canzone A (Live)', 'vidA2', null, 22, 100);
  ins.run(null, 'Artista Due', 'pop', 'complete', now - 4 * DAY, 1, 'Canzone B', 'vidB', null, 9, 180);
  ins.run(null, 'Artista Due', 'pop', 'skip', now - 4 * DAY, 1, 'Canzone C', 'vidC', null, 9, 30);
  ins.run(null, 'Artista Due', 'pop', 'like', now - 5 * DAY, 1, 'Canzone B', 'vidB', null, 9, null);
  ins.run(null, 'Artista Uno', null, 'play', now - 2 * DAY, 1, 'Canzone A', 'vidA', null, 20, null); // avvio: non conta
  ins.run(null, 'Artista Prima', null, 'complete', now - 45 * DAY, 1, 'Canzone P', 'vidP', null, 12, 600);
  // Fuori periodo (60gg fa): non deve comparire nella finestra 30gg
  ins.run(null, 'Artista Vecchio', null, 'complete', now - 60 * DAY, 1, 'Canzone V', 'vidV', null, 12, 300);
  // Altro utente: mai contato
  ins.run(null, 'Artista Altro', null, 'complete', now - 1 * DAY, 2, 'Canzone X', 'vidX', null, 12, 300);
});

describe('listenStats — aggregazione per finestra', () => {
  it('conta solo complete/partial del periodo e del profilo', async () => {
    const { listenStats } = await import('../src/main/services/library');
    const s = listenStats(1, 30);
    // complete 3 + partial 1 = 4 plays; minutes = (200+210+100+180)/60 ≈ 11.5 → 12
    expect(s.plays).toBe(4);
    expect(s.completes).toBe(3);
    expect(s.minutes).toBe(12);
    expect(s.skips).toBe(1);
    expect(s.likes).toBe(1);
    // 'play' di avvio non conta: plays resta 4 (non 5)
    // fuori periodo e altro utente esclusi
    expect(s.topArtists.map((a) => a.artist)).not.toContain('Artista Vecchio');
    expect(s.topArtists.map((a) => a.artist)).not.toContain('Artista Altro');
  });

  it('top artisti ordinati per peso (complete 1, partial 0.5)', async () => {
    const { listenStats } = await import('../src/main/services/library');
    const s = listenStats(1, 30);
    expect(s.topArtists[0].artist).toBe('Artista Uno');
    expect(s.topArtists[0].count).toBe(2.5); // 2 complete + 1 partial
    expect(s.topArtists[1].artist).toBe('Artista Due');
    expect(s.topArtists[1].count).toBe(1);
  });

  it('titolo base: "Canzone A" e "Canzone A (Live)" si sommano', async () => {
    const { listenStats } = await import('../src/main/services/library');
    const s = listenStats(1, 30);
    const a = s.topTracks.find((t) => t.artist === 'Artista Uno');
    expect(a?.count).toBe(2.5);
  });

  it('genere dal file in libreria quando l\'evento non lo porta', async () => {
    const { listenStats } = await import('../src/main/services/library');
    const s = listenStats(1, 30);
    expect(s.topGenres.map((g) => g.genre)).toContain('rock'); // via track_id → tracks.genre
    expect(s.topGenres.map((g) => g.genre)).toContain('pop');  // via events.genre
  });

  it('istogramma orario e da-sempre', async () => {
    const { listenStats } = await import('../src/main/services/library');
    const s = listenStats(1, 30);
    expect(s.hourHist.reduce((a, b) => a + b, 0)).toBe(12); // stessi minuti del totale
    expect(s.hourHist[20]).toBeGreaterThan(0);
    expect(s.hourHist.length).toBe(24);
    const all = listenStats(1, 0);
    expect(all.topArtists.map((a) => a.artist)).toContain('Artista Vecchio');
    expect(all.sinceTs).toBeLessThanOrEqual(now - 60 * DAY + 1000);
  });

  it('confronto col periodo precedente', async () => {
    const { listenStatsCompared } = await import('../src/main/services/library');
    const s = listenStatsCompared(1, 30);
    // finestra precedente (30-60gg fa): solo "Artista Vecchio" a 60gg×esatto no —
    // è a esattamente 60gg: dentro la finestra prev (30..60gg) per 1ms di margine.
    expect(s.prevMinutes).toBeDefined();
    expect(s.prevPlays).toBe(1); // Canzone P a 45gg
    expect(s.prevMinutes).toBe(10); // 600s
    // da sempre: niente confronto
    const all = listenStatsCompared(1, 0);
    expect(all.prevMinutes).toBeUndefined();
    // la finestra corrente resta identica a listenStats
    const { listenStats } = await import('../src/main/services/library');
    expect(s.plays).toBe(listenStats(1, 30).plays);
    expect(s.minutes).toBe(listenStats(1, 30).minutes);
  });
});

describe('listenStats — fallback genere per artista (musica in streaming)', () => {
  it('un evento senza track_id né genre eredita il genere di maggioranza dell\'artista in libreria', async () => {
    // Artista Uno ha un brano in libreria con genre 'rock' (id=1). Un suo
    // ascolto in streaming — track_id NULL, genre NULL — prima spariva dai
    // generi: la sezione restava vuota per chi non scarica ma streamma.
    ins.run(null, 'Artista Uno', null, 'complete', now - 1 * DAY, 1, 'Canzone Stream', 'vidS', null, 15, 240);
    const { listenStats } = await import('../src/main/services/library');
    const s = listenStats(1, 30);
    const rock = s.topGenres.find((g) => g.genre === 'rock');
    expect(rock).toBeDefined();
    // 3 eventi rock dell'artista (2 complete + 0.5 partial + 1 streaming) ≥ 3
    expect(rock!.count).toBeGreaterThanOrEqual(3);
    // Un artista SENZA nulla in libreria non inventa generi
    ins.run(null, 'Artista Fantasma', null, 'complete', now - 1 * DAY, 1, 'Niente', 'vidN', null, 15, 240);
    const s2 = listenStats(1, 30);
    expect(s2.topGenres.some((g) => g.count <= 0)).toBe(false);
  });
});
