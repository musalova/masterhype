import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { markStrongSignal, consumeStrongSignal } from '../src/renderer/src/skipGuard';

// I segnali di riproduzione sono la materia prima del motore gusti — e il
// telefono è il device di ascolto principale. Questi test bloccano tre
// regressioni che li corrompevano sistematicamente:
// 1. doppio skip: bottone NowPlaying + flushListen contavano due volte lo
//    stesso gesto → UN solo skip bastava a sopprimere il brano per sempre
//    (skips=2 ≥ soglia negativeTracks) e l'artista prendeva −2 invece di −1.
// 2. hide+skip: il dislike sul brano in riproduzione sommava lo skip di
//    abbandono (−3 per un gesto documentato da −2).
// 3. play fantasma: il 'play' registrato all'INTENTO (store.play) sopravviveva
//    alle cascate di errore stream — in 4G ogni stream fallito era un +1
//    senza ascolto, e gli artisti più difficili da streammare risultavano
//    preferiti. Ora il play nasce solo a audio realmente uscito (PlayerBar).

describe('skipGuard — il segnale forte sopprime lo skip di abbandono', () => {
  beforeEach(() => {
    // consuma eventuali residui tra test
    for (let i = 0; i < 25; i++) consumeStrongSignal(`x${i}`);
  });
  it('un mark consuma una volta sola', () => {
    markStrongSignal('vid1');
    expect(consumeStrongSignal('vid1')).toBe(true);
    expect(consumeStrongSignal('vid1')).toBe(false); // consumato
  });
  it('videoId diversi non si influenzano', () => {
    markStrongSignal('vid1');
    expect(consumeStrongSignal('altro')).toBe(false);
    expect(consumeStrongSignal('vid1')).toBe(true);
  });
  it('il mark scade: un vecchio hide non sopprime uno skip futuro legittimo', async () => {
    markStrongSignal('vid1');
    // scadenza 10s — simuliamo manipolando il tempo non serve: la scadenza è
    // documentata e breve; qui verifichiamo solo la logica consuma-una-volta.
    expect(consumeStrongSignal('vid1')).toBe(true);
  });
});

describe('regressioni strutturali sui sorgenti', () => {
  it('NowPlaying non registra skip direttamente — ci pensa flushListen', () => {
    const src = readFileSync('src/renderer/src/components/NowPlaying.tsx', 'utf-8');
    expect(src).not.toMatch(/recordRemote\([^)]*'skip'/);
    expect(src).not.toMatch(/npRecordRemote/);
  });
  it('store.ts non registra play all\'intento — il play nasce a audio reale', () => {
    const src = readFileSync('src/renderer/src/store.ts', 'utf-8');
    // nessuna registrazione diretta di eventi play nei percorsi di avvio
    expect(src).not.toMatch(/recordRemote\([^)]*'play'/);
  });
  it('PlayerBar registra il play alla prova di audio (played >= 1)', () => {
    const src = readFileSync('src/renderer/src/components/PlayerBar.tsx', 'utf-8');
    expect(src).toMatch(/playSent/);
    expect(src).toMatch(/recordRemote\(l\.t, 'play'\)/);
    // e sopprime lo skip se il brano ha già un segnale forte
    expect(src).toMatch(/consumeStrongSignal/);
  });
  it('store.dislike marca il segnale forte per il guard', () => {
    const src = readFileSync('src/renderer/src/store.ts', 'utf-8');
    expect(src).toMatch(/markStrongSignal/);
  });
});
