import { describe, it, expect, vi, beforeEach } from 'vitest';

// Parità comportamentale del telefono: decadimento reale nei gusti locali,
// annullamento skip→play, like su libreria visibili, merge ancorato allo
// snapshot del PC, affinità/contesto/co-ascolti dal log pendente.
// Tutto su localStorage → stub in memoria, mai rete.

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

vi.mock('../src/renderer/src/remote', () => ({ myUserId: () => 1 }));

const { localTaste, mergeTaste, localAffinity, localContextBoosts, localCooc, trackBaseKey } = await import('../src/renderer/src/localData');

beforeEach(() => data.clear());
const DAY = 86_400_000;

describe('gusti locali con decadimento reale', () => {
  it('un segnale vecchio vale meno di uno fresco', () => {
    const now = Date.now();
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'Vecchio', type: 'like', ts: now - 90 * DAY },
      { artist: 'Fresco', type: 'like', ts: now },
    ]));
    const t = localTaste('artist');
    expect(t.find((x) => x.value === 'fresco')!.weight).toBeCloseTo(3, 3);
    // 90gg = due half-life positive → 3/4
    expect(t.find((x) => x.value === 'vecchio')!.weight).toBeCloseTo(0.75, 3);
  });
  it('uno skip manuale pesa -1 netto (il play di apertura è annullato)', () => {
    const now = Date.now();
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'X', title: 'T', videoId: 'v', type: 'play', ts: now - 60_000 },
      { artist: 'X', title: 'T', videoId: 'v', type: 'skip', ts: now - 45_000 },
    ]));
    expect(localTaste('artist').find((x) => x.value === 'x')!.weight).toBeCloseTo(-1, 3);
  });
  it('like su tracce LIBRERIA accodati offline muovono i gusti', () => {
    data.set('mh-pending-liblikes:u1', JSON.stringify([{ id: 5, liked: true, ts: Date.now(), artist: 'Ligabue', title: 'Certe Notti' }]));
    expect(localTaste('artist').find((x) => x.value === 'ligabue')!.weight).toBeCloseTo(3, 3);
  });
});

describe('mergeTaste ancorato allo snapshot', () => {
  it('lo snapshot del PC decade dalla sua ancora temporale', () => {
    const now = Date.now();
    const rows = [{ kind: 'artist', value: 'vasco', weight: 10, at: now - 90 * DAY }];
    expect(mergeTaste(rows, 'artist').find((x) => x.value === 'vasco')!.weight).toBeCloseTo(2.5, 3);
  });
  it('i segnali offline si replayano sopra lo snapshot decaduto', () => {
    const now = Date.now();
    data.set('mh-pending-likes:u1', JSON.stringify([{ videoId: 'x', liked: true, t: { artist: 'Vasco', title: 'Sally' }, ts: now }]));
    const rows = [{ kind: 'artist', value: 'vasco', weight: 10, at: now - 90 * DAY }];
    expect(mergeTaste(rows, 'artist').find((x) => x.value === 'vasco')!.weight).toBeCloseTo(5.5, 3);
  });
  it('artista mai visto dal PC nasce dai soli segnali pendenti', () => {
    data.set('mh-pending-events:u1', JSON.stringify([{ artist: 'Nuovo', type: 'play', ts: Date.now() }]));
    const m = mergeTaste([{ kind: 'artist', value: 'vasco', weight: 5, at: Date.now() }], 'artist');
    expect(m.find((x) => x.value === 'nuovo')!.weight).toBeCloseTo(1, 3);
  });
  it('blocco estinto dal tempo anche a PC spento (half-life negativi 90gg)', () => {
    const rows = [{ kind: 'artist', value: 'odiato', weight: -1.5, at: Date.now() - 90 * DAY }];
    expect(mergeTaste(rows, 'artist').find((x) => x.value === 'odiato')!.weight).toBeGreaterThan(-1);
  });
});

describe('affinità / contesto / co-ascolti dal log pendente', () => {
  it('localAffinity: like+complete ordinano sopra i soli play; skip sottrae; cache PC si somma', () => {
    const now = Date.now();
    data.set('mh-pending-likes:u1', JSON.stringify([{ videoId: 'x', liked: true, t: { artist: 'A', title: 'Amata' }, ts: now }]));
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'B', title: 'Suonata', type: 'play', ts: now },
      { artist: 'C', title: 'Saltata', type: 'skip', ts: now },
    ]));
    data.set('mh-pending-listen:u1', JSON.stringify([{ artist: 'A', title: 'Amata', playedS: 200, durationS: 200, ts: now }]));
    const aff = localAffinity();
    expect(aff.get(trackBaseKey('a', 'amata'))!).toBeCloseTo(3 + 1.4, 5);
    expect(aff.get(trackBaseKey('b', 'suonata'))!).toBeCloseTo(0.6, 5);
    expect(aff.get(trackBaseKey('c', 'saltata'))!).toBeLessThan(0);
    data.set('mh-aff-cache:u1', JSON.stringify({ at: now, rows: [[trackBaseKey('d', 'storica'), 2.5]] }));
    expect(localAffinity().get(trackBaseKey('d', 'storica'))).toBeCloseTo(2.5, 5);
  });
  it('brano lungo abbandonato: parziale+skip restano un segnale negativo, mai complete+skip', () => {
    const now = Date.now();
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'Long Phone', title: 'Suite', videoId: 'lp1', type: 'play', ts: now - 299_000 },
      { artist: 'Long Phone', title: 'Suite', videoId: 'lp1', type: 'skip', ts: now, playedS: 300 },
    ]));
    data.set('mh-pending-listen:u1', JSON.stringify([
      { artist: 'Long Phone', title: 'Suite', videoId: 'lp1', playedS: 300, durationS: 720, ts: now },
    ]));
    expect(localTaste('artist').find((x) => x.value === 'long phone')!.weight).toBeCloseTo(-1, 3);
    expect(localAffinity().get(trackBaseKey('long phone', 'suite'))!).toBeCloseTo(-1.5 + 0.2, 5);
  });
  it('localContextBoosts: chi ascolti in questa fascia oraria boosta, altrove no', () => {
    const base = new Date();
    base.setHours(20, 0, 0, 0);
    // Multipli esatti di 7 giorni: stesso giorno della settimana della
    // query (il filtro feriale/festivo non dipende dalla data di oggi).
    const evening = base.getTime() - 7 * DAY;
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'Serale', type: 'play', ts: evening },
      { artist: 'Serale', type: 'play', ts: evening - 7 * DAY },
      { artist: 'Mattiniero', type: 'play', ts: evening - 12 * 3_600_000 },
    ]));
    const ctx = localContextBoosts(new Date(base.getTime()));
    expect(ctx.get('serale')!).toBeGreaterThan(0.5);
    expect(ctx.get('mattiniero') ?? 0).toBe(0);
  });
  it('localCooc: play vicini legano la coppia, lontani no', () => {
    const now = Date.now();
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'Alpha', type: 'play', ts: now - 100_000 },
      { artist: 'Beta', type: 'play', ts: now - 80_000 },
      { artist: 'Gamma', type: 'play', ts: now - 5 * 3_600_000 },
    ]));
    expect(localCooc('alpha')).toEqual(['beta']);
    expect(localCooc('beta')).toEqual(['alpha']);
  });
});

describe('storia del PC sincronizzata: cooc + contesto', () => {
  it('localCooc fonde le coppie storiche del PC con quelle del log pendente', () => {
    const now = Date.now();
    data.set('mh-cooc-cache:u1', JSON.stringify({ at: now, rows: [
      ['alpha', 'storico', 7],
      ['beta', 'gamma', 9], // non tocca alpha
    ] }));
    // la storia del PC espande anche senza alcun segnale pendente
    expect(localCooc('alpha')).toEqual(['storico']);
    // una coppia recente in coda si somma e può superare la storica
    data.set('mh-pending-events:u1', JSON.stringify([
      { artist: 'Alpha', type: 'play', ts: now - 100_000 },
      { artist: 'Recente', type: 'play', ts: now - 80_000 },
      { artist: 'Alpha', type: 'play', ts: now - 60_000 },
      { artist: 'Recente', type: 'play', ts: now - 40_000 },
    ]));
    const co = localCooc('alpha');
    expect(co).toContain('storico');
    expect(co).toContain('recente');
    // forza reale sommata: 7 co-ascolti storici restano sopra i 2 freschi,
    // ma la coppia fresca ESISTE (senza il log pendente non ci sarebbe).
    expect(co[0]).toBe('storico');
  });
  it('un tasteReset ignora la cache storica (ripartire da zero è ripartire)', () => {
    const now = Date.now();
    data.set('mh-cooc-cache:u1', JSON.stringify({ at: now, rows: [['alpha', 'storico', 7]] }));
    data.set('mh-pending-pl:u1', JSON.stringify([{ op: 'tasteReset', args: [], ts: now - 1000 }]));
    expect(localCooc('alpha')).toEqual([]);
  });
  it('localContextBoosts fonde la griglia storica del PC coi pendenti', () => {
    const base = new Date();
    base.setHours(20, 0, 0, 0);
    const we = (base.getDay() === 0 || base.getDay() === 6) ? 1 : 0;
    // griglia PC: 'serale-storico' ascoltato spesso alle 21 (±2h delle 20 → dentro),
    // 'mattina-storico' alle 8 (fuori fascia)
    data.set('mh-ctx-cache:u1', JSON.stringify({ at: base.getTime(), rows: [
      ['serale-storico', 21, we, 9],
      ['mattina-storico', 8, we, 9],
      ['serale-storico', 21, we === 1 ? 0 : 1, 9], // day-type opposto: escluso
    ] }));
    const ctx = localContextBoosts(new Date(base.getTime()));
    expect(ctx.get('serale-storico')!).toBeGreaterThan(0.5);
    expect(ctx.get('mattina-storico') ?? 0).toBe(0);
  });
  it('la griglia storica da sola supera la soglia max>=2 anche senza pendenti', () => {
    const base = new Date();
    base.setHours(20, 0, 0, 0);
    const we = (base.getDay() === 0 || base.getDay() === 6) ? 1 : 0;
    data.set('mh-ctx-cache:u1', JSON.stringify({ at: base.getTime(), rows: [
      ['abitudine', 19, we, 5],
    ] }));
    const ctx = localContextBoosts(new Date(base.getTime()));
    expect(ctx.get('abitudine')).toBe(1); // unico artista → normalizzato al massimo
  });
});
