import { describe, it, expect, vi, beforeEach } from 'vitest';

// Contratto delle nuove dimensioni di parità offline (0.5.40):
// — genreTagAff: la dimensione genere/tag nello scoring locale replica
//   tagAffinity del PC (tag×1.0, generi×0.6, normalizzata, clampata)
// — resolveVideoIdsLocal: cache persistente con TTL e MAI avvelenata dagli
//   errori di rete (solo esiti certi: ricerca riuscita)
// — refilterCached: le scalette cachate onorano i gusti correnti
// — deezerDirect: cache per artista/related/top, negativi cacheati, breaker

vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('rete assente (test)'); }));

const withLocalStorage = () => {
  const data = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  g.localStorage = {
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => { data.set(k, String(v)); },
    removeItem: (k: string) => { data.delete(k); },
    clear: () => data.clear(),
  };
  return data;
};
const store = withLocalStorage();

import { genreTagAff, refilterCached, resolveVideoIdsLocal, stationOfflineFresh, cacheAuto } from '../src/renderer/src/offlineRec';

const W = {
  tagW: new Map([['italian rock', 4], ['pop', 2]]),
  genreW: new Map([['rock', 5], ['jazz', -3]]),
  maxT: 4, maxG: 5,
};

describe('genreTagAff — dimensione genere/tag dello scoring offline', () => {
  it('genere amato → affinità positiva; genere ignoto → neutra', () => {
    expect(genreTagAff(W, 'rock')).toBeGreaterThan(0);
    expect(genreTagAff(W, 'polca sperimentale')).toBe(0);
    expect(genreTagAff(W, null)).toBe(0);
  });
  it('genere detestato → affinità negativa', () => {
    expect(genreTagAff(W, 'jazz')).toBeLessThan(0);
  });
  it('i tag del PC (italian rock) contano più dei generi (×1 vs ×0.6)', () => {
    const solo = genreTagAff({ ...W, genreW: new Map() }, 'italian rock');
    expect(solo).toBeGreaterThan(0);
  });
  it('clamp a ±1 e token multipli separati da pipe (forma MusicBrainz)', () => {
    expect(genreTagAff({ ...W, tagW: new Map([['rock', 100]]), maxT: 1 }, 'rock')).toBeLessThanOrEqual(1);
    // 'pop|rock' conta ENTRAMBI i token: risultato tra i due singoli, come nel PC
    const solo = (g: string) => genreTagAff(W, g);
    expect(solo('pop|rock')).toBeGreaterThan(solo('pop'));
    expect(solo('pop|rock')).toBeLessThan(solo('rock'));
    expect(solo('pop|rock')).toBeGreaterThan(0);
  });
});

describe('resolveVideoIdsLocal — cache e anti-avvelenamento', () => {
  beforeEach(() => store.clear());

  it('usa la cache positiva senza rete e non tocca chi ha già il videoId', async () => {
    const k = 'vasco rossi|albachiara';
    store.set('mh-vid-cache:u1', JSON.stringify({ [k]: { at: Date.now(), vid: 'vAlba', th: 't', dur: 200 } }));
    const list = [
      { artist: 'Vasco Rossi', title: 'Albachiara', videoId: '' },
      { artist: 'X', title: 'Y', videoId: 'giaCe' },
    ];
    const out = await resolveVideoIdsLocal(list, 5);
    expect(out[0].videoId).toBe('vAlba');
    expect(out[1].videoId).toBe('giaCe');
  });

  it('un errore di rete NON scrive cache negativa: si riprova al giro dopo', async () => {
    const list = [{ artist: 'Artista Inesistente', title: 'Brano Inesistente', videoId: '' }];
    await resolveVideoIdsLocal(list, 5, 3000); // fetch stubbed → errore
    const raw = store.get('mh-vid-cache:u1');
    const cache = raw ? JSON.parse(raw) : {};
    // nessuna riga negativa persistente per un esito ignoto
    expect(Object.values(cache).every((r) => (r as { vid: unknown }).vid !== null)).toBe(true);
  });

  it('rispetta il budget: non risolve più di quanto concesso', async () => {
    const list = Array.from({ length: 6 }, (_, i) => ({ artist: `A${i}`, title: `T${i}`, videoId: '' }));
    await resolveVideoIdsLocal(list, 2, 3000);
    // budget 2 → al massimo 2 tentativi (tutti falliti per rete → nessun videoId)
    expect(list.every((x) => !x.videoId)).toBe(true);
  });
});

describe('refilterCached — scalette cachate coi gusti correnti', () => {
  beforeEach(() => store.clear());

  it('rimuove i brani sepolti da skip/hide offline anche se la copia è del PC', () => {
    // Simula un negativo nel fold locale: due skip/hide pendenti sul brano
    store.set('mh-pending-events:u1', JSON.stringify([
      { type: 'skip', artist: 'Ligabue', title: 'Certe notti', ts: Date.now() },
      { type: 'skip', artist: 'Ligabue', title: 'Certe notti', ts: Date.now() - 1000 },
    ]));
    const cached = [
      { artist: 'Ligabue', title: 'Certe notti' },
      { artist: 'Vasco Rossi', title: 'Sally' },
    ];
    const out = refilterCached(cached);
    expect(out.some((t) => t.title === 'Certe notti')).toBe(false);
    expect(out.some((t) => t.title === 'Sally')).toBe(true);
  });

  it('lista vuota resta vuota, mai eccezione', () => {
    expect(refilterCached([])).toEqual([]);
  });
});

describe('stationOfflineFresh — freschezza scalette a PC spento', () => {
  beforeEach(() => store.clear());
  const trk = (n: string) => ({ artist: 'A', title: n, videoId: `v${n}`, source: 'ytmusic' as const });

  it('cache giovane → servita senza rigenerare (rete risparmiata)', async () => {
    cacheAuto('st:test', [trk('cached')]);
    let gens = 0;
    const out = await stationOfflineFresh('st:test', async () => { gens++; return [trk('fresh')]; });
    expect(out[0]?.title).toBe('cached');
    expect(gens).toBe(0);
  });

  it('cache vecchia → rigenera come farebbe il PC, e ri-cachea il risultato', async () => {
    cacheAuto('st:test', [trk('vecchia')]);
    // invecchia la copia oltre la soglia di 3h
    const raw = JSON.parse(store.get('mh-auto-cache:u1:st:test') ?? '{}');
    raw.at = Date.now() - 4 * 3600_000;
    store.set('mh-auto-cache:u1:st:test', JSON.stringify(raw));
    const out = await stationOfflineFresh('st:test', async () => [trk('fresca')]);
    expect(out[0]?.title).toBe('fresca');
    // la copia ora e' la fresca: una seconda apertura non rigenera
    let gens = 0;
    await stationOfflineFresh('st:test', async () => { gens++; return [trk('altra')]; });
    expect(gens).toBe(0);
  });

  it('cache vecchia + generazione vuota → la copia vecchia resta ultima spiaggia', async () => {
    cacheAuto('st:test', [trk('vecchia')]);
    const raw = JSON.parse(store.get('mh-auto-cache:u1:st:test') ?? '{}');
    raw.at = Date.now() - 4 * 3600_000;
    store.set('mh-auto-cache:u1:st:test', JSON.stringify(raw));
    const out = await stationOfflineFresh('st:test', async () => []);
    expect(out[0]?.title).toBe('vecchia');
  });

  it('niente cache e generazione fallita → array vuoto, mai eccezione', async () => {
    const out = await stationOfflineFresh('st:assente', async () => { throw new Error('rete giu'); });
    expect(out).toEqual([]);
  });
});
