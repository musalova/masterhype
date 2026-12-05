import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// Regressione UX mobile: la mini-barra non può ospitare sei controlli, ma la
// coda deve restare raggiungibile subito e shuffle/repeat/radio/crossfade non
// devono sparire dietro la vista brano completa.
describe('gestione coda da mobile', () => {
  it('il bottone coda della mini-barra non è desktop-only', () => {
    const src = readFileSync('src/renderer/src/components/PlayerBar.tsx', 'utf8');
    const queueButton = src.match(/<button onClick=\{\(\) => setQueueOpen[\s\S]*?<\/button>/)?.[0] ?? '';
    expect(queueButton).toContain('aria-label="Apri la coda"');
    expect(queueButton).not.toContain('max-md:hidden');
    expect(queueButton).toContain('player.queue.length');
  });

  it('il pannello coda espone shuffle, repeat, radio e crossfade anche su telefono', () => {
    const src = readFileSync('src/renderer/src/components/QueuePanel.tsx', 'utf8');
    for (const action of ['toggleShuffle', 'cycleRepeat', 'toggleRadio', 'toggleCrossfade']) expect(src).toContain(action);
    expect(src).toContain('max-md:fixed');
    expect(src).toContain('useDragControls');
  });
});
