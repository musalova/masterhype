import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// CD-RW: il contratto UX è un gesto solo — niente sequenza manuale
// cancella/attendi/masterizza. La fase erase resta separata e visibile.
describe('CD-RW cancella-e-masterizza one-click', () => {
  it('i bottoni di masterizzazione concatenano erase veloce e burn sul riscrivibile', () => {
    const src = readFileSync('src/renderer/src/screens/CdBuilder.tsx', 'utf8');
    expect(src).toContain('eraseThenBurn');
    expect(src).toContain("api().burn.erase(driveId, false)");
    expect(src).toContain('startBurn(kind, true)');
    expect(src).toContain('Cancella e masterizza Audio CD');
    expect(src).toContain('Cancella e masterizza CD MP3');
  });

  it('la UI distingue la fase erase e mostra percentuale/ETA dedicati', () => {
    const src = readFileSync('src/renderer/src/screens/CdBuilder.tsx', 'utf8');
    expect(src).toContain("burning.phase === 'erase'");
    expect(src).toContain('min rimanenti');
    expect(src).toContain('Cancellazione disco…');
  });
});
