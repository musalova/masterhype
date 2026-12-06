import { describe, it, expect } from 'vitest';
import { pickHeroIndex, heroThumbUrl, heroSlot, readHeroMemory, writeHeroMemory, HERO_SLOT_MS } from '../src/renderer/src/heroPick';

// Vetrina Home: rotazione a finestre, anti-ripetizione, skip dei già ascoltati,
// upgrade thumbnail dei due host — logica pura, niente rete.

const c = (videoId: string, thumb = 'x'): { videoId: string; thumbnail: string } => ({ videoId, thumbnail: thumb });
const SLOT = HERO_SLOT_MS;
const at = (slots: number) => slots * SLOT + 12345; // dentro la finestra N

describe('pickHeroIndex — rotazione a finestre temporali', () => {
  it('avanza di un candidato a ogni finestra e torna in testa dopo il giro', () => {
    const pool = [c('a'), c('b'), c('c'), c('d')];
    const seq = [0, 1, 2, 3, 4, 5, 6, 7].map((s) => pool[pickHeroIndex(pool, { now: at(s) })].videoId);
    expect(seq).toEqual(['a', 'b', 'c', 'd', 'a', 'b', 'c', 'd']);
  });
  it('stabile dentro la stessa finestra (niente flicker tra aperture)', () => {
    const pool = [c('a'), c('b'), c('c')];
    const start = 3 * SLOT; // primo ms della finestra 3
    const i1 = pickHeroIndex(pool, { now: start });
    const i2 = pickHeroIndex(pool, { now: start + SLOT - 1 }); // ultimo ms
    expect(i1).toBe(i2);
    // il ms dopo è la finestra successiva → avanza
    expect(pickHeroIndex(pool, { now: start + SLOT })).not.toBe(i1);
  });
  it('pool vuoto → -1, pool di uno → 0', () => {
    expect(pickHeroIndex([], {})).toBe(-1);
    expect(pickHeroIndex([c('a')], {})).toBe(0);
  });
});

describe('pickHeroIndex — guardrail', () => {
  it('salta i brani ascoltati di recente quando ci sono alternative', () => {
    const pool = [c('a'), c('b'), c('c')];
    // finestra 0 → partenza da 'a', ma 'a' è recente → passa a 'b'
    const i = pickHeroIndex(pool, { now: at(0), recentVids: new Set(['a']) });
    expect(pool[i].videoId).toBe('b');
  });
  it('se TUTTI sono recenti cede: la vetrina non resta vuota', () => {
    const pool = [c('a'), c('b')];
    const i = pickHeroIndex(pool, { now: at(0), recentVids: new Set(['a', 'b']) });
    expect(i).toBeGreaterThanOrEqual(0);
  });
  it('non ripete il brano della finestra precedente se la lista è ricambiata', () => {
    // Lista rigenerata: ordine diverso, stesso contenuto. Senza memoria la
    // finestra potrebbe riscegliere lo stesso videoId appena mostrato.
    const pool = [c('x'), c('a'), c('b')];
    const i = pickHeroIndex(pool, { now: at(0), lastVid: 'x' });
    expect(pool[i].videoId).not.toBe('x');
  });
  it('se resta solo la ripetizione possibile, la accetta (meglio ripetere che vuoto)', () => {
    const pool = [c('x'), c('x2')];
    pool[1].videoId = 'x'; // degenerato: entrambi 'x' — nessuna alternativa reale
    const i = pickHeroIndex([c('x')], { now: at(0), lastVid: 'x' });
    expect(i).toBe(0);
  });
  it('preferisce candidati con thumbnail quando il filtro lo consente', () => {
    const noThumb = { videoId: 'a', thumbnail: '' };
    const pool = [noThumb, c('b'), c('c')];
    const i = pickHeroIndex(pool, { now: at(0) });
    expect(pool[i].videoId).toBe('b'); // 'a' senza thumb scavalcato
  });
});

describe('heroThumbUrl — massima risoluzione per host', () => {
  it('lh3.googleusercontent: w/h riscritti a 1080 quadrata', () => {
    const { url } = heroThumbUrl('https://lh3.googleusercontent.com/abc=w120-h120-l90-rj');
    expect(url).toBe('https://lh3.googleusercontent.com/abc=w1080-h1080-l90-rj');
  });
  it('i.ytimg.com: sale a maxresdefault con fallback hqdefault', () => {
    const { url, fallback } = heroThumbUrl('https://i.ytimg.com/vi/ABC123/hqdefault.jpg');
    expect(url).toBe('https://i.ytimg.com/vi/ABC123/maxresdefault.jpg');
    expect(fallback).toBe('https://i.ytimg.com/vi/ABC123/hqdefault.jpg');
  });
  it('thumbnail assente o host ignoto: niente crash', () => {
    expect(heroThumbUrl(undefined).url).toBe('');
    expect(heroThumbUrl('https://altro.example/img.jpg').url).toBe('https://altro.example/img.jpg');
  });
});

describe('pickHeroIndex — stride giornaliero (utenti abitudinari)', () => {
  it('a parità di orario, il candidato avanza ogni giorno per qualunque dimensione di pool', () => {
    const DAY = 86_400_000;
    for (const len of [2, 3, 4, 5, 6]) {
      const pool = Array.from({ length: len }, (_, i) => c(`v${i}`));
      const seen = new Set<number>();
      // Stessa ora (9:00 di finestre consecutive a distanza di un giorno)
      for (let d = 0; d < len; d++) {
        const now = d * DAY + 9 * 3_600_000;
        seen.add(pickHeroIndex(pool, { now }));
      }
      expect(seen.size).toBe(len); // ciclo completo prima di ripetere
    }
  });
});

describe('memoria anti-ripetizione slot-aware — regressione ping-pong', () => {
  it('il brano in vetrina NON si auto-esclude dentro la stessa finestra', () => {
    // Scenario del bug: la Home salva il vid mostrato e lo rilegge a ogni
    // render. Con la memoria non slot-aware il pick escludeva il brano in
    // vetrina, rimbalzava sull'altro candidato, lo salvava, e rimbalzava
    // indietro — copertina che alterna due brani a ogni re-render.
    const pool = [c('a'), c('b'), c('c')];
    const now = at(10);
    const slot = heroSlot(now);
    // Primo pick: nessuna memoria
    const first = pool[pickHeroIndex(pool, { now })].videoId;
    // La Home salva e rilegge nella STESSA finestra (re-render)
    const mem = writeHeroMemory(first, slot);
    const lastVid = readHeroMemory(mem, slot);
    expect(lastVid).toBeUndefined(); // stesso slot: nessuna esclusione
    const second = pool[pickHeroIndex(pool, { now, lastVid })].videoId;
    expect(second).toBe(first); // stabile — niente ping-pong
    // E resta stabile anche iterando il ciclo scrivi→leggi→pick
    const mem2 = writeHeroMemory(second, slot);
    const third = pool[pickHeroIndex(pool, { now, lastVid: readHeroMemory(mem2, slot) })].videoId;
    expect(third).toBe(first);
  });
  it('l\'esclusione scatta nella finestra SUCCESSIVA (anti-ripetizione vera)', () => {
    const slot = heroSlot(at(10));
    const mem = writeHeroMemory('a', slot);
    // finestra dopo: il vid salvato conta come "ultimo mostrato"
    expect(readHeroMemory(mem, slot + 1)).toBe('a');
    // e il pick lo evita se c'è alternativa
    const pool = [c('a'), c('b')];
    const i = pickHeroIndex(pool, { now: at(11), lastVid: 'a' });
    expect(pool[i].videoId).toBe('b');
  });
  it('formato legacy (vid nudo) e corrotto: niente memoria, niente crash', () => {
    expect(readHeroMemory('abc123xyz99', 5)).toBeUndefined();
    expect(readHeroMemory('{non json', 5)).toBeUndefined();
    expect(readHeroMemory(null, 5)).toBeUndefined();
    // salvare nel formato nuovo rende la memoria di nuovo efficace
    const slot = heroSlot(at(2));
    expect(readHeroMemory(writeHeroMemory('v', slot), slot + 1)).toBe('v');
  });
});
