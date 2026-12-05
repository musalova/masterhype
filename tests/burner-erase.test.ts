import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';

// Flusso erase CD-RW: la cancellazione completa dura 20-40 minuti — deve
// bloccare la sospensione come una masterizzazione, notificare a fine
// operazione e propagare il progresso (fase 'erase') alla UI.

const mocks = vi.hoisted(() => ({
  blocker: { start: vi.fn(() => 42), stop: vi.fn() },
  notifBodies: [] as string[],
}));
const { blocker, notifBodies } = mocks;
vi.mock('electron', () => ({
  powerSaveBlocker: mocks.blocker,
  Notification: class {
    static isSupported() { return true; }
    constructor(opts: { body: string }) { mocks.notifBodies.push(opts.body); }
    show() { /* noop */ }
  },
}));

// spawn finto: emette le righe JSON date e chiude col codice voluto
let procSpec: { lines: string[]; code: number } = { lines: [], code: 0 };
vi.mock('child_process', () => ({
  spawn: () => {
    const p = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
    p.stdout = new EventEmitter();
    p.stderr = new EventEmitter();
    setImmediate(() => {
      for (const l of procSpec.lines) p.stdout.emit('data', Buffer.from(l + '\n'));
      p.emit('close', procSpec.code);
    });
    return p;
  },
  execFile: (_f: string, _a: string[], _o: unknown, cb?: (e: null, so: string) => void) => {
    if (cb) cb(null, '{"drives":[]}');
  },
}));

vi.mock('../src/main/services/downloader', () => ({ binDir: () => '/tmp', ffmpegPath: () => '/tmp/ffmpeg' }));
vi.mock('../src/main/services/library', () => ({ recordBurn: () => {} }));
vi.mock('../src/main/services/telemetry', () => ({ report: () => {} }));
vi.mock('../src/main/settings', () => ({ getSettings: () => ({ burnSpeed: 0 }) }));

import { eraseDisc, setBurnNotifier, isBurning, dataCdImageBytes } from '../src/main/services/burner';


describe('dataCdImageBytes — stima pre-flight del data CD', () => {
  it('arrotonda ogni file al settore e include overhead filesystem', () => {
    const one = dataCdImageBytes([1]);
    expect(one).toBeGreaterThan(2048 + 4096 + 2 * 1024 * 1024 - 1);
    expect(dataCdImageBytes([2049])).toBe(dataCdImageBytes([2048]) + 2048);
  });
});

describe('eraseDisc — protezione sospensione + notifica + progress', () => {
  const events: { phase?: string; percent?: number; etaS?: number }[] = [];
  beforeEach(() => {
    events.length = 0;
    notifBodies.length = 0;
    blocker.start.mockClear();
    blocker.stop.mockClear();
    setBurnNotifier((_ch: string, payload: unknown) => { events.push(payload as never); });
  });

  it('blocca la sospensione per tutta la cancellazione e notifica il completamento', async () => {
    procSpec = { lines: ['{"phase":"erase","percent":40,"etaS":900}', '{"phase":"done","percent":100}'], code: 0 };
    await eraseDisc('drive-1', true);
    expect(blocker.start).toHaveBeenCalledWith('prevent-app-suspension');
    expect(blocker.stop).toHaveBeenCalledWith(42);
    // notifica specifica erase — MAI il testo "masterizzato" di burnEnd
    expect(notifBodies.some((b) => /cancellazione completa terminata|CD-RW cancellato/i.test(b))).toBe(true);
    expect(notifBodies.every((b) => !/masterizzat/i.test(b))).toBe(true);
    // progress propagato alla UI con fase erase + tempo residuo
    expect(events.some((e) => e.phase === 'erase' && e.percent === 40 && e.etaS === 900)).toBe(true);
  });

  it('sblocca e notifica il fallimento anche quando il helper muore', async () => {
    procSpec = { lines: ['{"phase":"error","message":"sense 02/04/08"}'], code: 2 };
    await expect(eraseDisc('drive-1', false)).rejects.toThrow('sense 02/04/08');
    expect(blocker.stop).toHaveBeenCalledWith(42);
    expect(notifBodies.some((b) => /fallita/i.test(b))).toBe(true);
    expect(isBurning()).toBe(false);
  });

  it('rifiuta una seconda operazione mentre una erase è in corso', async () => {
    procSpec = { lines: ['{"phase":"done","percent":100}'], code: 0 };
    const first = eraseDisc('drive-1', true);
    await expect(eraseDisc('drive-1', true)).rejects.toThrow(/già in corso/);
    await first;
  });
});
