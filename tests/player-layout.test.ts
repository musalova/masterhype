import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// Regressioni di layout dei fix UI: qui non renderizziamo React — blocchiamo
// i contratti di classe/struttura che hanno causato i bug osservati.
const rd = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('layout player e banner offline', () => {
  it('NowPlaying è un overlay pieno sopra il banner e la mini-bar si nasconde', () => {
    const bar = rd('../src/renderer/src/components/PlayerBar.tsx');
    const np = rd('../src/renderer/src/components/NowPlaying.tsx');
    expect(bar).toContain("npOpen ? 'hidden' : 'flex'");
    expect(bar).toContain('createPortal(');
    expect(np).toContain('fixed inset-0 z-[80]');
  });

  it('il video ha fallback anche quando la risoluzione resta appesa offline', () => {
    const np = rd('../src/renderer/src/components/NowPlaying.tsx');
    expect(np).toContain('video timeout');
    expect(np).toContain('else setVFail(true)');
  });

  it('il banner offline va a capo invece di troncare il messaggio', () => {
    const app = rd('../src/renderer/src/App.tsx');
    expect(app).toContain('min-w-0 leading-snug');
    expect(app).not.toMatch(/truncate[^>]*>\{msg\}/);
  });

  it('il chip stream a rischio non copre i file locali', () => {
    const bar = rd('../src/renderer/src/components/PlayerBar.tsx');
    expect(bar).toContain('streamWarn && !cur?.filePath');
  });

  it('su mobile la copertina non ha più un overlay play completamente opaco', () => {
    const row = rd('../src/renderer/src/components/TrackRow.tsx');
    expect(row).toContain('max-md:opacity-35');
    expect(row).toContain('max-md:group-active:opacity-100');
  });

  it('le card dei mix di genere non condividono tutte lo stesso gradiente', () => {
    const pl = rd('../src/renderer/src/screens/Playlists.tsx');
    const arr = pl.match(/grad:\s*\[([^\]]+)\]\[i % 4\]/)?.[1] ?? '';
    const grads = [...arr.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(grads.length).toBeGreaterThanOrEqual(4);
    expect(new Set(grads).size).toBe(grads.length);
  });

  it('Settings usa una griglia a due colonne su desktop wide', () => {
    const settings = rd('../src/renderer/src/screens/Settings.tsx');
    expect(settings).toContain('xl:grid-cols-2');
    expect(settings).toContain('xl:col-span-2');
  });
});
