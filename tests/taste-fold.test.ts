import { describe, it, expect } from 'vitest';
import {
  decayedWeight, foldTasteSignals, annulPlaysForSkips, affinityOf, signalWeight,
  AFFINITY_WEIGHT, AFFINITY_HALF_LIFE_DAYS, SKIP_ANNUL_WINDOW_MS,
} from '../src/shared/taste';

// Golden dei primitivi temporali/affinità condivisi (shared/taste.ts): il
// decadimento, il replay dei segnali e l'annullamento skip→play devono essere
// IDENTICI su PC (recordEvent/bumpTaste) e telefono (localTaste/mergeTaste).
// Chi cambia una costante qui cambia il motore su entrambi i lati.

const DAY = 86_400_000;

describe('decayedWeight — half-life unica PC/telefono', () => {
  const now = 1_000_000_000_000;
  it('positivi dimezzano a 45gg, negativi a 90gg', () => {
    expect(decayedWeight(8, now - 45 * DAY, now)).toBeCloseTo(4, 6);
    expect(decayedWeight(-8, now - 90 * DAY, now)).toBeCloseTo(-4, 6);
    expect(decayedWeight(8, now, now)).toBe(8);
  });
  it('segnali futuri (orologi disallineati) non amplificano', () => {
    expect(decayedWeight(8, now + DAY, now)).toBe(8);
  });
});

describe('foldTasteSignals — replay ordinato con decadimento', () => {
  const now = 1_000_000_000_000;
  it('segnale fresco = peso pieno; segnale di 45gg fa = metà', () => {
    // Ancora 0 = prima di qualsiasi segnale: il replay standalone (telefono
    // senza cache PC) parte da zero e i segnali decadono fino a ora.
    expect(foldTasteSignals(0, 0, [{ ts: now, delta: 3 }], now)).toBe(3);
    expect(foldTasteSignals(0, 0, [{ ts: now - 45 * DAY, delta: 3 }], now)).toBeCloseTo(1.5, 6);
    // Ancora "ora" con segnali nel passato = contratto diverso (merge sullo
    // snapshot): il passato non ri-decade all'indietro, vale il clamp.
    expect(foldTasteSignals(0, now, [{ ts: now - 45 * DAY, delta: 3 }], now)).toBe(3);
  });
  it('la base dello snapshot decade fino al primo segnale, poi si somma e ri-ancora', () => {
    // snapshot 10 a t-90gg + like fresco: 10/4 + 3 = 5.5
    expect(foldTasteSignals(10, now - 90 * DAY, [{ ts: now, delta: 3 }], now)).toBeCloseTo(5.5, 6);
    // senza segnali nuovi: decadimento puro fino a ora
    expect(foldTasteSignals(10, now - 90 * DAY, [], now)).toBeCloseTo(2.5, 6);
  });
  it('i blocchi si estinguono in ~90gg anche senza segnali nuovi', () => {
    expect(foldTasteSignals(-4, now - 90 * DAY, [], now)).toBeCloseTo(-2, 6);
    expect(foldTasteSignals(-1.5, now - 90 * DAY, [], now)).toBeGreaterThan(-1);
  });
  it('la coppia di segnali dà lo stesso risultato a prescindere dall\u2019ordine in lista', () => {
    const sigs = [{ ts: now - 45 * DAY, delta: 3 }, { ts: now, delta: -1 }];
    const a = foldTasteSignals(0, 0, sigs, now);
    const b = foldTasteSignals(0, 0, [...sigs].reverse(), now);
    expect(a).toBeCloseTo(b, 6);
    expect(a).toBeCloseTo(1.5 - 1, 6);
  });
});

describe('annulPlaysForSkips — lo skip annulla il play che ha aperto l\u2019ascolto', () => {
  const T = 1_000_000;
  const ev = (type: string, ts: number, extra: Record<string, unknown> = {}) =>
    ({ type, ts, artist: 'A', title: 'T', videoId: 'v', ...extra });
  it('play seguito da skip entro la finestra → il play esce', () => {
    const out = annulPlaysForSkips([ev('play', T), ev('skip', T + 20_000)]);
    expect(out.map((e) => e.type)).toEqual(['skip']);
  });
  it('skip troppo tardi o traccia diversa → il play resta', () => {
    const late = annulPlaysForSkips([ev('play', T), ev('skip', T + SKIP_ANNUL_WINDOW_MS + 1)]);
    expect(late.map((e) => e.type)).toEqual(['play', 'skip']);
    // videoId diverso MA stesso brano (chiave base): annulla — è lo stesso
    // ascolto ricaricato, comportamento voluto e documentato.
    const sameSong = annulPlaysForSkips([ev('play', T), { ...ev('skip', T + 5_000), videoId: 'altro' }]);
    expect(sameSong.map((e) => e.type)).toEqual(['skip']);
    // brano davvero diverso: il play resta
    const other = annulPlaysForSkips([ev('play', T), { ...ev('skip', T + 5_000), videoId: 'altro', artist: 'B', title: 'U' }]);
    expect(other.map((e) => e.type)).toEqual(['play', 'skip']);
  });
  it('playedS estende la finestra per gli skip su brani lunghi', () => {
    // Play registrato ~1s dopo l'avvio, skip dopo 330s suonati: distanza
    // reale 329s — oltre i 300s fissi, dentro la finestra adattiva (360s).
    const out = annulPlaysForSkips([
      ev('play', T),
      { ...ev('skip', T + 329_000), playedS: 330 },
    ]);
    expect(out.map((e) => e.type)).toEqual(['skip']);
  });
  it('hide annulla come skip; ogni skip consuma UN solo play (il più recente)', () => {
    const out = annulPlaysForSkips([ev('play', T), ev('hide', T + 10_000)]);
    expect(out.map((e) => e.type)).toEqual(['hide']);
    const two = annulPlaysForSkips([ev('play', T), ev('skip', T + 5_000), ev('skip', T + 9_000)]);
    expect(two.filter((e) => e.type === 'play')).toHaveLength(0);
    const three = annulPlaysForSkips([ev('play', T), ev('play', T + 2_000), ev('skip', T + 5_000)]);
    expect(three.filter((e) => e.type === 'play')).toHaveLength(1);
  });
  it('il saldo gusto di uno skip manuale è -1 netto (era 0: il bug)', () => {
    const out = annulPlaysForSkips([ev('play', T), ev('skip', T + 15_000)]);
    const sum = out.reduce((acc, e) => acc + signalWeight(String(e.type)), 0);
    expect(sum).toBe(-1);
  });
});

describe('affinityOf — saldo brano decaduto (tabella unica PC/telefono)', () => {
  const now = 2_000_000_000_000;
  it('valori canonici', () => {
    expect(AFFINITY_WEIGHT.like).toBe(3);
    expect(AFFINITY_WEIGHT.complete).toBe(1.4);
    expect(AFFINITY_WEIGHT.skip).toBe(-1.5);
    expect(AFFINITY_WEIGHT.hide).toBe(-3);
    expect(AFFINITY_WEIGHT.play).toBe(0.6);
    expect(AFFINITY_HALF_LIFE_DAYS).toBe(40);
  });
  it('like fresco = 3; completo di 40gg fa = metà di 1.4', () => {
    expect(affinityOf([{ type: 'like', ts: now }], now)).toBe(3);
    expect(affinityOf([{ type: 'complete', ts: now - 40 * DAY }], now)).toBeCloseTo(0.7, 6);
  });
  it('amato e poi saltato resta positivo ma cala', () => {
    expect(affinityOf([{ type: 'like', ts: now }, { type: 'skip', ts: now }], now)).toBeCloseTo(1.5, 6);
  });
  it('segnali ignoti non contano; ts futuri non amplificano', () => {
    expect(affinityOf([{ type: 'xyz', ts: now }], now)).toBe(0);
    expect(affinityOf([{ type: 'like', ts: now + DAY }], now)).toBe(3);
  });
});
