// Parità statistiche offline: l'aggregazione del log locale del telefono
// deve dare gli stessi numeri della versione PC sullo stesso gesto.
import { describe, it, expect } from 'vitest';
import { aggregateStatsLog, mergeStats, type StatsLogEntry } from '../src/renderer/src/localStatsLog';

const NOW = Date.now();
const H = 3_600_000;
const DAY = 86_400_000;

const listen = (a: string, t: string, ps: number, ds: number | undefined, ts: number, vid?: string): StatsLogEntry =>
  ({ k: 'l', a, t, ps, ds, ts, vid });

describe('aggregateStatsLog — parità col PC', () => {
  it('complete vale 1, partial 0.5, null non conta; minuti dai secondi suonati', () => {
    const st = aggregateStatsLog([
      listen('A', 'Song', 200, 200, NOW - H),          // complete (ratio 1)
      listen('A', 'Song', 100, 200, NOW - 2 * H),      // partial (ratio .5)
      listen('A', 'Skip10s', 10, 200, NOW - H),        // null — sparisce
    ], 7);
    expect(st.plays).toBe(2);
    expect(st.completes).toBe(1);
    expect(st.topTracks[0].count).toBe(1.5);           // 1 + 0.5 sullo stesso brano
    expect(st.minutes).toBe(5);                        // (200+100)/60
  });

  it('finestra: esclude ciò che è fuori periodo; da sempre include tutto', () => {
    const evs = [listen('A', 'X', 180, 180, NOW - 40 * DAY)];
    expect(aggregateStatsLog(evs, 30).plays).toBe(0);
    expect(aggregateStatsLog(evs, 0).plays).toBe(1);
  });

  it('titoli base fusi: "Song" e "Song (Live)" sono lo stesso brano', () => {
    const st = aggregateStatsLog([
      listen('A', 'Song', 200, 200, NOW - H, 'v1'),
      listen('A', 'Song (Live)', 200, 200, NOW - 2 * H, 'v2'),
    ], 7);
    expect(st.topTracks).toHaveLength(1);
    expect(st.topTracks[0].count).toBe(2);
    expect(st.topTracks[0].videoId).toBe('v1');
  });

  it('skip e like conteggiati; istogramma orario pesato sui minuti', () => {
    const at9 = new Date(NOW - DAY); at9.setHours(9, 0, 0, 0); // ieri: mai nel futuro, sempre in finestra
    const st = aggregateStatsLog([
      { k: 's', a: 'B', t: 'Y', ts: NOW - H },
      { k: 'i', a: 'A', t: 'Song', ts: NOW - H },
      listen('A', 'Song', 600, 600, at9.getTime()),
    ], 7);
    expect(st.skips).toBe(1);
    expect(st.likes).toBe(1);
    expect(st.hourHist[9]).toBe(10); // 600s = 10 minuti nello slot delle 9
  });

  it('genere dal resolver della libreria; sinceTs = voce più vecchia', () => {
    const old = NOW - 20 * DAY;
    const st = aggregateStatsLog(
      [listen('A', 'Song', 200, 200, old), listen('C', 'Z', 200, 200, NOW - H)],
      30,
      (bk) => (bk.includes('|song') ? 'rock' : undefined),
    );
    expect(st.topGenres[0]).toEqual({ genre: 'rock', count: 1 });
    expect(st.sinceTs).toBe(old);
    expect(st.partial).toBe(true);
  });
});

describe('mergeStats — fusione snapshot PC + log telefono', () => {
  const base = aggregateStatsLog([listen('A', 'Song', 300, 300, NOW - 5 * H)], 30);
  base.partial = false;
  base.minutes = 100; // come una storia lunga dal PC
  it('somma i totali, fonde i brani per chiave base, perde il confronto', () => {
    const extra = aggregateStatsLog([listen('A', 'Song (Remix)', 300, 300, NOW - H), listen('D', 'New', 120, 120, NOW - H)], 30);
    const m = mergeStats(base, extra);
    expect(m.plays).toBe(base.plays + extra.plays);
    const song = m.topTracks.find((t) => t.title.startsWith('Song'));
    expect(song?.count).toBe(2); // stessa chiave base su base+extra
    expect(m.topTracks.some((t) => t.title === 'New')).toBe(true);
    expect(m.prevMinutes).toBeUndefined();
    expect(m.partial).toBe(true);
  });

  it('sinceTs è il più vecchio dei due; hourHist si somma slot per slot', () => {
    const b = { ...base, sinceTs: 1000 };
    const e = { ...aggregateStatsLog([], 30), sinceTs: 500 };
    expect(mergeStats(b, e).sinceTs).toBe(500);
    expect(mergeStats(b, { ...e, sinceTs: null }).sinceTs).toBe(1000);
  });
});
