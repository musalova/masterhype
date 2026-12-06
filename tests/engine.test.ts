import { describe, it, expect, vi, beforeAll } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

// Motore gusti v2 su SQLite in-memory: schema minimo delle tabelle toccate.
// Le dipendenze Electron/rete sono mockate: qui si testa SOLO la logica.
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
vi.mock('../src/main/db', () => ({ getDb: () => db }));
vi.mock('../src/main/settings', () => ({ getSettings: () => ({ country: 'IT' }) }));
vi.mock('../src/main/services/ytmusic', () => ({ charts: async () => [
  { videoId: 'a', title: 'T', artist: 'Chart Artist', thumbnail: 'x' },
  { videoId: 'b', title: 'T2', artist: 'Baby Dance Act', thumbnail: 'x' },
  { videoId: 'c', title: 'T3', artist: 'Best Hits Uploader', thumbnail: 'x' },
] }));
vi.mock('../src/main/services/sources', () => ({
  deezerChart: async () => [{ title: 'D', artist: 'Deezer Artist', rank: 1 }],
  deezerArtistTop: async () => [],
  lastfmArtistTags: async () => ['rock'],
  artistGenreTags: async () => ['rock'],
  // iTunes non classifica nessuno tranne la baby-dance (genere "children")
  itunesArtistGenre: async (a: string) => (a === 'Baby Dance Act' ? "children's music" : null),
}));

let engine: typeof import('../src/main/services/engine');
let library: typeof import('../src/main/services/library');
beforeAll(async () => {
  engine = await import('../src/main/services/engine');
  library = await import('../src/main/services/library');
});

describe('completamento ascolto', () => {
  it('≥85% → complete e +1.2 sull artista', () => {
    engine.recordListen({ artist: 'Vasco Rossi', title: 'Albachiara', videoId: 'v1', playedS: 230, durationS: 250 }, 1);
    const ev = db.prepare("SELECT type, hour, dow FROM events WHERE video_id='v1'").get() as { type: string; hour: number; dow: number };
    expect(ev.type).toBe('complete');
    expect(ev.hour).toBeGreaterThanOrEqual(0);
    expect(ev.dow).toBeGreaterThanOrEqual(0);
    const w = db.prepare("SELECT weight FROM taste_profile WHERE kind='artist' AND value='vasco rossi'").get() as { weight: number };
    expect(w.weight).toBeCloseTo(1.2);
  });
  it('25-85% → partial senza peso; <30s → ignorato', () => {
    engine.recordListen({ artist: 'X', title: 'Y', videoId: 'v2', playedS: 100, durationS: 250 }, 1);
    engine.recordListen({ artist: 'Z', title: 'W', videoId: 'v3', playedS: 10, durationS: 250 }, 1);
    expect((db.prepare("SELECT type FROM events WHERE video_id='v2'").get() as { type: string }).type).toBe('partial');
    expect(db.prepare("SELECT 1 FROM events WHERE video_id='v3'").get()).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM taste_profile WHERE value='x'").get()).toBeUndefined();
  });
  it('brano lungo: 5 minuti su 12 restano partial (niente +1.2 contraddittorio)', () => {
    engine.recordListen({ artist: 'Long Partial', title: 'Suite', videoId: 'vlongpartial', playedS: 300, durationS: 720 }, 23);
    expect((db.prepare("SELECT type FROM events WHERE video_id='vlongpartial'").get() as { type: string }).type).toBe('partial');
    expect(db.prepare("SELECT 1 FROM taste_profile WHERE user_id=23 AND value='long partial'").get()).toBeUndefined();
  });
});

describe('co-occorrenza', () => {
  it('due play nella stessa sessione legano gli artisti (coppia ordinata)', async () => {
    library.recordEvent(null, 'Ligabue', 'play', { title: 'Certe notti', videoId: 'l1' }, 1);
    await new Promise((r) => setTimeout(r, 30)); // enrichEvent è async (import dinamico)
    library.recordEvent(null, 'Vasco Rossi', 'play', { title: 'Brava', videoId: 'l2' }, 1);
    await new Promise((r) => setTimeout(r, 60));
    const row = db.prepare("SELECT a, b, n FROM artist_cooc WHERE user_id=1").get() as { a: string; b: string; n: number };
    expect(row).toBeTruthy();
    expect([row.a, row.b]).toEqual(['ligabue', 'vasco rossi']);
    expect(engine.cooccurring(1, 'Vasco Rossi')).toContain('ligabue');
    expect(engine.cooccurring(1, 'Ligabue')).toContain('vasco rossi');
  });
  it('stesso artista di fila non conta', async () => {
    const before = (db.prepare('SELECT COUNT(*) c FROM artist_cooc').get() as { c: number }).c;
    library.recordEvent(null, 'Vasco Rossi', 'play', { title: 'Sally', videoId: 'l3' }, 1);
    await new Promise((r) => setTimeout(r, 60));
    expect((db.prepare('SELECT COUNT(*) c FROM artist_cooc').get() as { c: number }).c).toBe(before);
  });
});

describe('affinità per brano', () => {
  it('complete > play, skip/hide sottraggono', () => {
    library.recordEvent(null, 'A', 'skip', { title: 'Skippato', videoId: 's1' }, 2);
    library.recordEvent(null, 'A', 'skip', { title: 'Skippato', videoId: 's1' }, 2);
    engine.recordListen({ artist: 'A', title: 'Amato', videoId: 's2', playedS: 240, durationS: 250 }, 2);
    const aff = engine.trackAffinity(2);
    expect(aff.get('a|amato')!).toBeGreaterThan(1);
    expect(aff.get('a|skippato')!).toBeLessThan(0);
  });
  it('è isolata per utente', () => {
    expect(engine.trackAffinity(3).size).toBe(0);
  });
});

describe('contesto orario', () => {
  it('senza abbastanza dati non introduce bias', () => {
    expect(engine.contextBoosts(3).size).toBe(0);
  });
  it('con play ripetuti nella fascia → boost normalizzato 0..1', () => {
    const now = new Date();
    for (let i = 0; i < 3; i++)
      db.prepare("INSERT INTO events (artist,type,ts,user_id,title,hour,dow) VALUES ('Mattiniero','play',?,4,'t',?,?)")
        .run(Date.now() - i * 1000, now.getHours(), now.getDay());
    const b = engine.contextBoosts(4, now);
    expect(b.get('mattiniero')).toBe(1);
  });
});

describe('onboarding e uso funzioni', () => {
  it('propone artisti dedup con classici sempre presenti', async () => {
    const list = await engine.onboardArtists();
    const names = list.map((a) => a.name);
    expect(names).toContain('Chart Artist');
    expect(names).toContain('Deezer Artist');
    expect(names).toContain('Vasco Rossi');
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    // canali-uploader e baby-dance delle chart NON sono artisti da proporre
    expect(names).not.toContain('Baby Dance Act');
    expect(names).not.toContain('Best Hits Uploader');
  });
  it('seedTaste semina il profilo con peso 6 per artista', async () => {
    await engine.seedTaste(['Coldplay', 'Queen'], 5);
    const w = db.prepare("SELECT weight FROM taste_profile WHERE user_id=5 AND value='coldplay'").get() as { weight: number };
    expect(w.weight).toBe(6);
  });
  it('trackUsage conta e aggrega', () => {
    engine.trackUsage('screen:home', 1); engine.trackUsage('screen:home', 1); engine.trackUsage('screen:home', 2);
    expect(engine.usageStats().find((u) => u.name === 'screen:home')?.n).toBe(3);
    engine.trackUsage('x'.repeat(80), 1); // troppo lungo: ignorato
    expect(engine.usageStats().some((u) => u.name.length > 60)).toBe(false);
  });
});

describe('deduplica at-least-once (telefono device primario)', () => {
  it('stessa eid consegnata due volte = un solo evento, un solo peso', async () => {
    const library = await import('../src/main/services/library');
    const eid = 'test-eid-1';
    const ev = { trackId: undefined, artist: 'Dedup Art', title: 'X', videoId: 'dv1', type: 'play' as const, ts: Date.now() - 1000, eid };
    library.recordRemoteEvent(ev, 6);
    library.recordRemoteEvent(ev, 6); // riconsegna identica
    const n = db.prepare("SELECT COUNT(*) c FROM events WHERE user_id=6 AND video_id='dv1'").get() as { c: number };
    expect(n.c).toBe(1);
  });
  it('senza eid: stesso tipo+videoId+ts al millisecondo = riconsegna, ignorata', async () => {
    const library = await import('../src/main/services/library');
    const ts = Date.now() - 5000;
    const ev = { artist: 'Legacy Art', title: 'X', videoId: 'dl1', type: 'skip' as const, ts };
    library.recordRemoteEvent(ev, 7);
    library.recordRemoteEvent(ev, 7);
    const n = db.prepare("SELECT COUNT(*) c FROM events WHERE user_id=7 AND video_id='dl1'").get() as { c: number };
    expect(n.c).toBe(1);
    // ma due skip LEGITTIMI a ts diversi contano entrambi
    library.recordRemoteEvent({ ...ev, ts: ts - 60_000 }, 7);
    const n2 = db.prepare("SELECT COUNT(*) c FROM events WHERE user_id=7 AND video_id='dl1'").get() as { c: number };
    expect(n2.c).toBe(2);
  });
  it('listen: completamento riconsegnato con stessa eid non pesa due volte', async () => {
    const before = db.prepare("SELECT COUNT(*) c FROM events WHERE user_id=8 AND type='complete'").get() as { c: number };
    engine.recordListen({ artist: 'Lis Art', videoId: 'ls1', playedS: 200, durationS: 200, ts: Date.now(), eid: 'l-eid-1' }, 8);
    engine.recordListen({ artist: 'Lis Art', videoId: 'ls1', playedS: 200, durationS: 200, ts: Date.now(), eid: 'l-eid-1' }, 8);
    const after = db.prepare("SELECT COUNT(*) c FROM events WHERE user_id=8 AND type='complete'").get() as { c: number };
    expect(after.c - before.c).toBe(1);
  });
  it('play_count segue evento: la riconsegna non lo gonfia', async () => {
    const library = await import('../src/main/services/library');
    try { db.exec('ALTER TABLE tracks ADD COLUMN play_count INTEGER DEFAULT 0'); } catch { /* */ }
    db.exec('CREATE TABLE IF NOT EXISTS track_likes (track_id INTEGER, user_id INTEGER, ts INTEGER, PRIMARY KEY (track_id, user_id))');
    db.prepare('INSERT INTO tracks (video_id, title, artist) VALUES (?,?,?)')
      .run('pc1', 'T', 'PC Art');
    const id = (db.prepare("SELECT id FROM tracks WHERE video_id='pc1'").get() as { id: number }).id;
    // Clock finto a passi di 5ms: il dedup di fallback (senza eid) confronta
    // type+ts+videoId al millisecondo — tre chiamate nello stesso ms reale
    // colliderebbero. In produzione i gesti umani non collidono mai a quella
    // scala; qui il tempo va controllato per determinismo.
    let fakeT = 1_700_000_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (fakeT += 5));
    try {
      const eid = 'pc-eid-1';
      library.markPlayed(id, 9, eid);
      library.markPlayed(id, 9, eid); // riconsegna
      const pc = db.prepare('SELECT play_count FROM tracks WHERE id=?').get(id) as { play_count: number };
      expect(pc.play_count).toBe(1);
      library.markPlayed(id, 9); // ascolto nuovo senza eid: conta
      const pc2 = db.prepare('SELECT play_count FROM tracks WHERE id=?').get(id) as { play_count: number };
      expect(pc2.play_count).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('annullamento play→skip (PC)', () => {
  const U = 20;
  it('lo skip annulla il play accoppiato: saldo artista = solo lo skip', async () => {
    const now = Date.now();
    library.recordEvent(null, 'Ann Art', 'play', { title: 'S', videoId: 'an1', ts: now - 5000 }, U);
    const before = (db.prepare("SELECT weight FROM taste_profile WHERE kind='artist' AND value='ann art' AND user_id=?").get(U) as { weight: number } | undefined)?.weight ?? 0;
    expect(before).toBeCloseTo(1, 1);
    library.recordEvent(null, 'Ann Art', 'skip', { title: 'S', videoId: 'an1', ts: now - 1000 }, U);
    // Il play è sparito dalla tabella…
    expect((db.prepare("SELECT COUNT(*) c FROM events WHERE user_id=? AND type='play' AND video_id='an1'").get(U) as { c: number }).c).toBe(0);
    // …e il saldo del profilo è il peso dello skip (−1), non zero
    const w = (db.prepare("SELECT weight FROM taste_profile WHERE kind='artist' AND value='ann art' AND user_id=?").get(U) as { weight: number }).weight;
    expect(w).toBeCloseTo(-1, 1);
  });
  it('finestra adattiva: playedS copre i brani lunghi oltre i 300s fissi', () => {
    const now = Date.now();
    // Skip a metà di una traccia di 12 minuti: il play risale a 360s prima —
    // oltre la finestra fissa di 300s, dentro quella adattiva (360+30).
    library.recordEvent(null, 'Long Art', 'play', { title: 'Suite', videoId: 'lg1', ts: now - 361_000 }, U);
    library.recordEvent(null, 'Long Art', 'skip', { title: 'Suite', videoId: 'lg1', ts: now - 1000, playedS: 360 }, U);
    expect((db.prepare("SELECT COUNT(*) c FROM events WHERE user_id=? AND type='play' AND video_id='lg1'").get(U) as { c: number }).c).toBe(0);
    // Senza playedS la finestra resta quella fissa: lo stesso play NON si annulla
    library.recordEvent(null, 'Long Art', 'play', { title: 'Suite2', videoId: 'lg2', ts: now - 361_000 }, U);
    library.recordEvent(null, 'Long Art', 'skip', { title: 'Suite2', videoId: 'lg2', ts: now - 1000 }, U);
    expect((db.prepare("SELECT COUNT(*) c FROM events WHERE user_id=? AND type='play' AND video_id='lg2'").get(U) as { c: number }).c).toBe(1);
  });
  it('play_count torna indietro quando il play è annullato', async () => {
    try { db.exec('ALTER TABLE tracks ADD COLUMN play_count INTEGER DEFAULT 0'); } catch { /* */ }
    db.exec('CREATE TABLE IF NOT EXISTS track_likes (track_id INTEGER, user_id INTEGER, ts INTEGER, PRIMARY KEY (track_id, user_id))');
    db.prepare('INSERT INTO tracks (video_id, title, artist) VALUES (?,?,?)').run('anp1', 'T', 'Ann PC');
    const id = (db.prepare("SELECT id FROM tracks WHERE video_id='anp1'").get() as { id: number }).id;
    let fakeT = 1_800_000_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (fakeT += 5000));
    try {
      library.markPlayed(id, U);
      library.markPlayed(id, U);
      expect((db.prepare('SELECT play_count FROM tracks WHERE id=?').get(id) as { play_count: number }).play_count).toBe(2);
      // Skip entro la finestra: annulla il play più recente → count scende a 1
      library.markSkipped(id, U, undefined, 30);
      expect((db.prepare('SELECT play_count FROM tracks WHERE id=?').get(id) as { play_count: number }).play_count).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
  it('le co-occorrenze del play annullato vengono decrementate', async () => {
    const U2 = 21;
    const now = Date.now();
    // Timing coerente col gesto reale: CY suona per ~299s poi viene saltato —
    // il suo play sta a 299s dallo skip (finestra adattiva 329s lo copre).
    library.recordEvent(null, 'CX', 'play', { title: 'x', videoId: 'cx1', ts: now - 500_000 }, U2);
    await new Promise((r) => setTimeout(r, 40));
    library.recordEvent(null, 'CY', 'play', { title: 'y', videoId: 'cy1', ts: now - 300_000 }, U2);
    await new Promise((r) => setTimeout(r, 40));
    library.recordEvent(null, 'CZ', 'play', { title: 'z', videoId: 'cz1', ts: now - 200_000 }, U2);
    await new Promise((r) => setTimeout(r, 40));
    const cnt = () => (db.prepare('SELECT COUNT(*) c FROM artist_cooc WHERE user_id=?').get(U2) as { c: number }).c;
    expect(cnt()).toBe(2); // cx-cy e cy-cz
    // Skip di CY con playedS che copre il suo play (299s prima, finestra 329s)
    library.recordEvent(null, 'CY', 'skip', { title: 'y', videoId: 'cy1', ts: now - 1000, playedS: 299 }, U2);
    expect(cnt()).toBe(0); // entrambe le coppie erano mediate dal play annullato
  });
});

describe('negativeTracks decaduto (PC)', () => {
  const U = 22;
  const ins = (artist: string, title: string, type: string, ts: number) =>
    db.prepare('INSERT INTO events (artist,title,type,ts,user_id,video_id) VALUES (?,?,?,?,?,?)')
      .run(artist, title, type, ts, U, `v${ts}${type}${title}`);
  it('skip freschi seppelliscono; skip di anni fa no (perdono nel tempo)', () => {
    const now = Date.now();
    const DAY = 86_400_000;
    // Freschi: due skip netti in settimana → sepolto
    ins('Fresh', 'Bad', 'skip', now - 2 * DAY);
    ins('Fresh', 'Bad', 'skip', now - 1 * DAY);
    // Vecchi: tre skip di 4 anni fa → peso residuo irrisorio, NON sepolto
    ins('Old', 'Meh', 'skip', now - 1400 * DAY);
    ins('Old', 'Meh', 'skip', now - 1390 * DAY);
    ins('Old', 'Meh', 'hide', now - 1380 * DAY);
    const neg = library.negativeTracks(U);
    expect(neg.some((t) => t.artist === 'Fresh' && t.title === 'Bad')).toBe(true);
    expect(neg.some((t) => t.artist === 'Old' && t.title === 'Meh')).toBe(false);
  });
  it('i play controbilanciano: perdono per contro-prova', () => {
    const now = Date.now();
    const DAY = 86_400_000;
    ins('Mixed', 'Grower', 'skip', now - 5 * DAY);
    ins('Mixed', 'Grower', 'skip', now - 4 * DAY);
    for (let i = 0; i < 5; i++) ins('Mixed', 'Grower', 'play', now - i * DAY - 12 * 3600_000);
    const neg = library.negativeTracks(U);
    expect(neg.some((t) => t.artist === 'Mixed' && t.title === 'Grower')).toBe(false);
  });
  it('varianti del titolo base condividono il conteggio', () => {
    const now = Date.now();
    ins('Var', 'Song', 'skip', now - 1000);
    ins('Var', 'Song (Live)', 'skip', now - 500);
    const neg = library.negativeTracks(U);
    expect(neg.some((t) => t.artist === 'Var')).toBe(true);
  });
});

describe('artisti placeholder — mai nel profilo gusti', () => {
  it('recordListen completo su Sconosciuto: evento registrato, gusto zero', () => {
    engine.recordListen({ artist: 'Sconosciuto', title: 'Brano Senza Autore', videoId: 'ph1', playedS: 230, durationS: 250 }, 31);
    // l'evento resta — è storia d'ascolto vera
    expect((db.prepare("SELECT type FROM events WHERE video_id='ph1'").get() as { type: string }).type).toBe('complete');
    // ma il peso non si insegna
    expect(db.prepare("SELECT 1 FROM taste_profile WHERE user_id=31 AND value='sconosciuto'").get()).toBeUndefined();
  });
  it('recordEvent like/play su Importato e Unknown Artist: niente peso artista', async () => {
    library.recordEvent(null, 'Importato', 'like', { title: 'T', videoId: 'ph2' }, 32);
    library.recordEvent(null, 'Unknown Artist', 'play', { title: 'T', videoId: 'ph3' }, 32);
    await new Promise((r) => setTimeout(r, 30));
    expect(db.prepare("SELECT 1 FROM taste_profile WHERE user_id=32 AND kind='artist'").get()).toBeUndefined();
  });
  it('co-occorrenza: le coppie col placeholder non si insegnano', async () => {
    library.recordEvent(null, 'Sconosciuto', 'play', { title: 'X', videoId: 'ph4' }, 33);
    await new Promise((r) => setTimeout(r, 30));
    library.recordEvent(null, 'Artista Reale', 'play', { title: 'Y', videoId: 'ph5' }, 33);
    await new Promise((r) => setTimeout(r, 60));
    expect(db.prepare("SELECT 1 FROM artist_cooc WHERE user_id=33").get()).toBeUndefined();
    // e anche nell'altro verso (reale → placeholder)
    library.recordEvent(null, 'Sconosciuto', 'play', { title: 'X2', videoId: 'ph6' }, 33);
    await new Promise((r) => setTimeout(r, 60));
    const rows = db.prepare("SELECT a, b FROM artist_cooc WHERE user_id=33").all();
    expect(rows.length).toBe(0);
  });
});
