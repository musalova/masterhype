import { describe, it, expect, vi, beforeEach } from 'vitest';
import { foldTasteSignals, signalWeight, trackBaseKey, AFFINITY_WEIGHT, negUnitWeight, NEG_SKIP_FLOOR } from '../src/shared/taste';
import type { TasteSignal } from '../src/shared/taste';

// Memoria compattata di lungo periodo (localAgg): la prova che in modalità
// senza PC i segnali espulsi dalle code NON muoiono — gusti, affinità,
// negativi, contesto e co-ascolti sopravvivono al cap con matematica esatta.
// localStorage → stub in memoria, come gli altri test del renderer.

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

vi.mock('../src/renderer/src/remote', () => ({
  myUserId: () => 1,
  isOnline: () => false,
  callRemote: () => Promise.reject(new Error('offline')),
}));
vi.mock('../src/renderer/src/api', () => ({ api: () => ({}) }));

const { compactEvents, compactListens, compactLikes, clearLocalAgg, loadAgg, aggTasteBase, aggAffinityRows, aggNegCounts, aggCtxRows, aggCoocRows, resetAggMemForTests } = await import('../src/renderer/src/localAgg');
const { queueEvent, queuePlOp } = await import('../src/renderer/src/pendingSync');
const { localTaste, localSkipKeys, localAffinity } = await import('../src/renderer/src/localData');

const DAY = 86_400_000;
const now = Date.now();
const ev = (artist: string, title: string, type: string, ts: number, videoId = `v${ts}`) =>
  ({ artist, title, videoId, type: type as 'play' | 'skip' | 'hide' | 'download', ts });

beforeEach(() => { data.clear(); resetAggMemForTests(); });

describe('compattazione gusti — esattezza matematica', () => {
  it('il fold incrementale (fetta compattata + resto live) coincide col fold unico', () => {
    // 40 segnali sparsi in 100 giorni: metà compattati, metà "ancora in coda"
    const sigs: TasteSignal[] = [];
    for (let i = 0; i < 40; i++) sigs.push({ ts: now - (100 - i * 2.5) * DAY, delta: signalWeight(i % 5 === 4 ? 'skip' : 'play') });
    const half = Math.floor(sigs.length / 2);
    // Compattiamo la prima metà come eventi
    compactEvents(sigs.slice(0, half).map((s) => ev('Artista X', 'Song', s.delta < 0 ? 'skip' : 'play', s.ts)));
    const base = aggTasteBase('artist').get('artista x');
    expect(base).toBeDefined();
    const incremental = foldTasteSignals(base!.w, base!.t, sigs.slice(half), now);
    const oneShot = foldTasteSignals(0, 0, sigs, now);
    expect(incremental).toBeCloseTo(oneShot, 10);
  });

  it('due compattazioni successive compongono come il fold unico', () => {
    const mk = (offset: number, n: number) => Array.from({ length: n }, (_, i) =>
      ev('Artista Y', 'S', 'play', now - (200 - offset - i) * DAY));
    const b1 = mk(0, 30);   // giorni 200..171
    const b2 = mk(40, 30);  // giorni 160..131
    compactEvents(b1);
    compactEvents(b2);
    const base = aggTasteBase('artist').get('artista y');
    expect(base).toBeDefined();
    // Stessa serie, tutta in un colpo solo: la macchina a stati compone esatto.
    const all: TasteSignal[] = [...b1, ...b2].map((e) => ({ ts: e.ts, delta: signalWeight('play') }));
    const expected = foldTasteSignals(0, 0, all, now);
    expect(foldTasteSignals(base!.w, base!.t, [], now)).toBeCloseTo(expected, 10);
  });
});

describe('eviction della coda eventi — niente perdita', () => {
  it('1700+ eventi: il peso gusto sopravvive al cap grazie alla compattazione', () => {
    // CAP.events + SLACK = 1700 trigger → si compattano i play più vecchi
    const total = 1750;
    for (let i = 0; i < total; i++) {
      const ts = now - (total - i) * 30 * 60_000; // 30min l'uno, ~36 giorni
      vi.spyOn(Date, 'now').mockReturnValueOnce(ts);
      queueEvent({ artist: 'Loved', title: `T${i % 7}`, videoId: `vid${i}`, type: 'play' });
    }
    vi.restoreAllMocks();
    // La coda viva ha subito l'eviction: meno voci di quante ne ho spinte
    const queueLen = JSON.parse(data.get('mh-pending-events:u1') ?? '[]').length;
    expect(queueLen).toBeLessThan(total);
    expect(queueLen).toBeGreaterThanOrEqual(1500);
    // …ma il gusto NON si è dimenticato nulla: peso pienamente positivo e
    // la storia espulsa è nell'aggregato, non nel nulla
    const rows = localTaste('artist');
    const loved = rows.find((r) => r.value === 'loved');
    expect(loved).toBeDefined();
    expect(loved!.weight).toBeGreaterThan(1);
    expect(aggTasteBase('artist').has('loved')).toBe(true);
    // Prova forte: il peso letto (aggregato + coda live) è quello del fold
    // uno-a-uno di TUTTI i 1750 segnali — la compattazione è trasparente.
    // Tolleranza 2%: un solo ts può slittare di 30min per il consumo extra
    // di Date.now nella prune al momento del trigger.
    const allSigs: TasteSignal[] = Array.from({ length: total }, (_, i) => ({ ts: now - (total - i) * 30 * 60_000, delta: signalWeight('play') }));
    const expected = foldTasteSignals(0, 0, allSigs, now);
    expect(Math.abs(loved!.weight - expected) / expected).toBeLessThan(0.02);
  }, 15000);
});

describe('negativi e affinità compattati', () => {
  it('skip/hide contano nei negativi anche dopo la compattazione — con decadimento esatto', () => {
    // La macchina a stati compattata coincide col fold uno-a-uno: ogni skip
    // pesa 2^(-età/90gg). Tre skip freschi seppelliscono, tre skip vecchi
    // sbiadiscono sotto soglia — il perdono temporale sopravvive al cap.
    compactEvents([
      ev('A', 'Bad Song', 'skip', now - 150 * DAY),
      ev('A', 'Bad Song', 'skip', now - 140 * DAY),
      ev('A', 'Bad Song', 'skip', now - 130 * DAY),
    ]);
    const neg = aggNegCounts().get(trackBaseKey('A', 'Bad Song'));
    expect(neg).toBeDefined();
    const expected =
      negUnitWeight(now - 150 * DAY) + negUnitWeight(now - 140 * DAY) + negUnitWeight(now - 130 * DAY);
    expect(neg!.sk).toBeCloseTo(expected, 5);
    expect(neg!.sk).toBeLessThan(NEG_SKIP_FLOOR); // troppo vecchi: non seppelliscono più
    expect(neg!.pl).toBe(0);
    expect(localSkipKeys().has(trackBaseKey('A', 'Bad Song'))).toBe(false);
    // Skip freschi invece seppelliscono anche da compattati
    compactEvents([
      ev('A', 'Recent Bad', 'skip', now - 2 * DAY),
      ev('A', 'Recent Bad', 'skip', now - 1 * DAY),
    ]);
    expect(localSkipKeys().has(trackBaseKey('A', 'Recent Bad'))).toBe(true);
  });

  it('i play contano come contro-prova: il saldo decaduto decide', () => {
    // 2 skip + 6 play nello stesso periodo: sk >= 1.5 ma sk <= pl → NON sepolto.
    compactEvents([
      ev('A', 'Grower', 'skip', now - 10 * DAY),
      ev('A', 'Grower', 'skip', now - 9 * DAY),
      // Play a giorni diversi dagli skip: nessuno cade nella finestra di
      // annullamento (±5 min) — restano tutti come contro-prova.
      ...Array.from({ length: 6 }, (_, i) => ev('A', 'Grower', 'play', now - (6 - i) * DAY)),
    ]);
    const neg = aggNegCounts().get(trackBaseKey('A', 'Grower'));
    expect(neg!.sk).toBeGreaterThan(NEG_SKIP_FLOOR);
    expect(neg!.pl).toBeGreaterThan(neg!.sk);
    expect(localSkipKeys().has(trackBaseKey('A', 'Grower'))).toBe(false);
  });

  it('l\'annullamento play→skip vale anche dentro la compattazione', () => {
    const t0 = now - 50 * DAY;
    compactEvents([
      ev('A', 'Meh', 'play', t0),
      ev('A', 'Meh', 'skip', t0 + 60_000), // skip entro la finestra: il play si annulla
    ]);
    const neg = aggNegCounts().get(trackBaseKey('A', 'Meh'));
    expect(neg!.sk).toBeCloseTo(negUnitWeight(t0 + 60_000), 5);
    expect(neg!.pl).toBe(0); // il play accoppiato non conta
  });

  it('la finestra adattiva dei brani lunghi vale anche dentro la compattazione', () => {
    const t0 = now - 50 * DAY;
    compactEvents([
      ev('A', 'Long Meh', 'play', t0, 'long-meh'),
      { ...ev('A', 'Long Meh', 'skip', t0 + 329_000, 'long-meh'), playedS: 330 },
    ]);
    const neg = aggNegCounts().get(trackBaseKey('A', 'Long Meh'));
    expect(neg!.pl).toBe(0); // oltre i 300s fissi, dentro playedS+30s
  });

  it('affinità: like e complete compattati producono saldo positivo', () => {
    compactLikes([{ liked: true, ts: now - 30 * DAY, artist: 'B', title: 'Gem' }]);
    compactListens([{ artist: 'B', title: 'Gem', playedS: 200, durationS: 210, ts: now - 20 * DAY }]);
    const rows = aggAffinityRows();
    const k = trackBaseKey('B', 'Gem');
    expect(rows.get(k) ?? 0).toBeGreaterThan(1);
    // E si somma alla vista locale anche a coda vuota
    expect(localAffinity().get(k) ?? 0).toBeGreaterThan(1);
  });

  it('i pesi compattati decadono nel tempo (non restano congelati)', () => {
    compactLikes([{ liked: true, ts: now - 200 * DAY, artist: 'Old', title: 'G' }]);
    const fresh = aggAffinityRows(now).get(trackBaseKey('Old', 'G')) ?? 0;
    const later = aggAffinityRows(now + 40 * DAY).get(trackBaseKey('Old', 'G')) ?? 0;
    expect(later).toBeLessThan(fresh);
    expect(later / fresh).toBeCloseTo(0.5, 5); // half-life 40gg esatta
  });
});

describe('contesto e co-ascolti compattati', () => {
  it('i play a un\'ora precisa alimentano le righe di contesto', () => {
    const evening = new Date(now - 10 * DAY);
    evening.setHours(20, 0, 0, 0);
    compactEvents([
      ev('Serata', 'S1', 'play', evening.getTime()),
      ev('Serata', 'S2', 'play', evening.getTime() + 4 * 60_000),
    ]);
    const rows = aggCtxRows();
    expect(rows.some(([a, h]) => a === 'serata' && h === 20)).toBe(true);
  });

  it('play consecutivi di artisti diversi entro 30min → coppia co-ascolto', () => {
    const t0 = now - 5 * DAY;
    compactEvents([
      ev('Alpha', 'S1', 'play', t0),
      ev('Beta', 'S2', 'play', t0 + 10 * 60_000),
      ev('Alpha', 'S3', 'play', t0 + 90 * 60_000), // oltre la finestra: no coppia Beta→Alpha
    ]);
    const rows = aggCoocRows();
    expect(rows.some(([a, b]) => (a === 'alpha' && b === 'beta') || (a === 'beta' && b === 'alpha'))).toBe(true);
  });
});

describe('tasteReset — la memoria compattata muore col profilo', () => {
  it('queuePlOp tasteReset azzera l\'aggregato', () => {
    compactEvents([ev('Dead', 'S', 'play', now - 10 * DAY)]);
    expect(aggTasteBase('artist').has('dead')).toBe(true);
    queuePlOp('tasteReset', []);
    expect(aggTasteBase('artist').has('dead')).toBe(false);
    expect(aggNegCounts().size).toBe(0);
  });

  it('i segnali pre-reset non risorgono dalle compattazioni successive', () => {
    queuePlOp('tasteReset', []);
    const resetAt = loadAgg().resetAt;
    compactEvents([ev('Ghost', 'S', 'play', resetAt - 1000)]);
    expect(aggTasteBase('artist').has('ghost')).toBe(false);
    // …ma quelli post-reset entrano normalmente
    compactEvents([ev('Alive', 'S', 'play', resetAt + 1000)]);
    expect(aggTasteBase('artist').has('alive')).toBe(true);
    // AFFINITY_WEIGHT usato nel test per sanity della tabella importata
    expect(AFFINITY_WEIGHT.play).toBeGreaterThan(0);
  });
});

describe('robustezza', () => {
  it('clearLocalAgg + ricarica: l\'aggregato persiste su disco', () => {
    compactEvents([ev('Persisted', 'S', 'play', now - DAY)]);
    // lo specchio in memoria è lo stesso oggetto; la chiave disco esiste
    expect(data.has('mh-local-agg:u1')).toBe(true);
    clearLocalAgg();
    expect(JSON.parse(data.get('mh-local-agg:u1') ?? '{}').artists ?? {}).toEqual({});
  });

  it('json corrotto → aggregato vuoto, niente crash', () => {
    data.set('mh-local-agg:u1', '{rotto');
    // forza re-import della chiave: lo specchio va invalidato cambiando utente — qui basta che non esploda
    expect(() => compactEvents([ev('X', 'S', 'play', now)])).not.toThrow();
  });
});

describe('artisti placeholder — parità col PC anche senza PC', () => {
  it('pushTaste non piega mai un placeholder nella memoria compattata', () => {
    compactEvents([
      ev('Sconosciuto', 'Brano X', 'play', now - 1000),
      ev('Sconosciuto', 'Brano Y', 'play', now - 900),
      ev('Importato', 'Brano Z', 'play', now - 800),
    ]);
    const base = aggTasteBase('artist');
    expect(base.has('sconosciuto')).toBe(false);
    expect(base.has('importato')).toBe(false);
  });
  it('le coppie col placeholder non entrano nei co-ascolti', () => {
    compactEvents([
      ev('Sconosciuto', 'Brano X', 'play', now - 10 * 60_000),
      ev('Artista Vero', 'Brano Y', 'play', now - 9 * 60_000),
    ]);
    expect(aggCoocRows().length).toBe(0);
  });
  it('bonifica in lettura: pesi placeholder compattati prima del filtro spariscono', () => {
    // Simula un aggregato scritto PRIMA della correzione: 'sconosciuto' grosso.
    const agg = loadAgg();
    agg.artists['sconosciuto'] = { w: 50, t: now };
    agg.cooc['artista vero|sconosciuto'] = { n: 5, t: now };
    data.set('mh-local-agg:u1', JSON.stringify(agg));
    resetAggMemForTests();
    const reloaded = loadAgg();
    expect(reloaded.artists['sconosciuto']).toBeUndefined();
    expect(reloaded.cooc['artista vero|sconosciuto']).toBeUndefined();
  });
});
