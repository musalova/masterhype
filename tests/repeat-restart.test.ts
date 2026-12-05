import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import type { TrackRef } from '../src/shared/types';

// Regressione: repeat 'all' con coda di UN solo brano. store.next() trova
// pickNextIndex() === queueIndex e non deve passare da play(): il videoId non
// cambierebbe, gli effect di PlayerBar non si ri-innescherebbero e l'audio
// resterebbe fermo in fondo allo stream. Il contratto è l'evento DOM
// 'mh-media-restart' (seek 0 + play gestito da PlayerBar).

const state = vi.hoisted(() => ({ events: [] as string[] }));

vi.mock('../src/renderer/src/api', () => ({
  api: () => ({
    yt: { searchPick: () => Promise.resolve() },
    diag: { track: () => Promise.resolve() },
  }),
  isRemote: () => false,
  mediaUrl: () => '',
}));

vi.mock('../src/renderer/src/remote', () => ({
  isOnline: () => true,
  myUserId: () => 1,
  setLocalUserId: () => {},
  resyncWhen: () => 'alla riconnessione',
  isStandalone: () => false,
  remoteBase: () => '',
  remoteToken: () => '',
  claimProfile: () => Promise.resolve(),
  watchClaimWindow: () => {},
  markPcFresh: () => {},
}));

vi.mock('../src/renderer/src/persist', () => ({
  savePref: () => {},
  saveDevice: () => {},
  migratePrefs: () => {},
  clearLocalPrefs: () => {},
  pushDirty: () => {},
  archiveDirtyValues: () => {},
}));

vi.mock('../src/renderer/src/storePersist', () => ({
  CD_KEY: 'mh-pref-cdqueue',
  VOL_KEY: 'mh-device-volume',
  persistCd: () => {},
  savedVolume: () => 0.8,
  XF_KEY: 'mh-pref-crossfade',
  savedXf: () => false,
  savedPrefs: () => ({ shuffle: false, repeat: 'off', radio: false }),
  savePrefs: () => {},
  PREF_KEY: 'mh-pref-player',
  QUEUE_KEY: 'mh-pref-queue',
  SCREEN_KEY: 'mh-pref-screen',
  SCREENS: ['home', 'stations', 'search', 'library', 'playlists', 'cd', 'trends', 'assistant', 'downloads', 'settings'],
  savedScreen: () => 'home',
  loadPendingCdSet: () => new Set<string>(),
}));

vi.mock('../src/renderer/src/trackFetch', () => ({
  audioDuration: () => Promise.resolve(0),
  fetchTrackBlob: () => Promise.reject(new Error('non usato nel test')),
}));

vi.mock('../src/renderer/src/pendingSync', () => ({
  queueRemoteLike: () => {},
  queueLibLike: () => {},
  queueEvent: () => {},
  queueSearchPick: () => {},
  queueListen: () => {},
  queueDownload: () => {},
  pendingLikesMap: () => new Map(),
  pendingLikeEntries: () => [],
}));

vi.mock('../src/renderer/src/skipGuard', () => ({ markStrongSignal: () => {} }));
vi.mock('../src/renderer/src/offlineRec', () => ({
  cachedAuto: () => null,
  cacheAuto: () => {},
  offlineStation: () => Promise.resolve([]),
  offlineRadio: () => Promise.resolve([]),
}));
vi.mock('../src/renderer/src/localData', () => ({ applyPendingLibOps: <T,>(x: T): T => x }));
vi.mock('../src/renderer/src/phoneLocal', () => ({
  phoneReconcile: () => Promise.resolve(),
  phoneIndex: () => ({}),
  phoneIndexPut: () => {},
  phoneIndexDel: () => {},
  phonePut: () => Promise.resolve(),
  phoneDel: () => Promise.resolve(),
  phoneInvalidate: () => {},
  phoneVidId: () => -1,
  phoneMigrateId: () => Promise.resolve(false),
  phoneEvictOldest: () => Promise.resolve([]),
  phoneFreeMB: () => Promise.resolve(0),
}));
vi.mock('../src/renderer/src/selftest', () => ({ runSelfTest: () => Promise.resolve([]) }));

vi.stubGlobal('window', {
  dispatchEvent: (e: { type: string }) => { state.events.push(e.type); return true; },
  addEventListener: () => {},
  removeEventListener: () => {},
});
vi.stubGlobal('CustomEvent', class {
  type: string;
  detail: unknown;
  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type;
    this.detail = init?.detail;
  }
});
vi.stubGlobal('localStorage', {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  clear: () => {},
});

const { useApp } = await import('../src/renderer/src/store');

const T = (id: string): TrackRef => ({ videoId: id, artist: 'A', title: `T-${id}`, source: 'ytmusic' });
const resetPlayer = () => useApp.setState({
  player: { playing: false, queue: [], queueIndex: -1, volume: 0.8, shuffle: false, repeat: 'off', radio: false, crossfade: false },
  searchCtx: null,
});

beforeEach(() => {
  state.events.length = 0;
  resetPlayer();
});

describe("repeat 'all' con un solo brano in coda", () => {
  it('next() emette mh-media-restart e non ricostruisce lo stato player', () => {
    const t = T('solo');
    useApp.getState().play(t, [t], 0);
    useApp.setState((s) => ({ player: { ...s.player, repeat: 'all' } }));
    const before = useApp.getState().player;

    useApp.getState().next();

    expect(state.events).toContain('mh-media-restart');
    expect(useApp.getState().player).toBe(before); // niente play() sullo stesso videoId
    expect(useApp.getState().player.queueIndex).toBe(0);
    expect(useApp.getState().player.current?.videoId).toBe('solo');
    expect(useApp.getState().player.playing).toBe(true);
  });

  it('anche da pausa lo skip sullo stesso brano resta un comando play: riparte da 0', () => {
    const t = T('solo');
    useApp.getState().play(t, [t], 0);
    useApp.setState((s) => ({ player: { ...s.player, repeat: 'all', playing: false } }));

    useApp.getState().next();

    expect(state.events).toContain('mh-media-restart');
    expect(useApp.getState().player.playing).toBe(true);
  });

  it('anche con shuffle attivo la coda di un brano riparte (non entra nel sacchetto)', () => {
    const t = T('solo');
    useApp.getState().play(t, [t], 0);
    useApp.setState((s) => ({ player: { ...s.player, repeat: 'all', shuffle: true } }));

    useApp.getState().next();

    expect(state.events).toContain('mh-media-restart');
    expect(useApp.getState().player.current?.videoId).toBe('solo');
  });

  it('con più brani repeat all avanza davvero: niente restart-event', () => {
    const a = T('a');
    const b = T('b');
    useApp.getState().play(a, [a, b], 0);
    useApp.setState((s) => ({ player: { ...s.player, repeat: 'all' } }));

    useApp.getState().next();

    expect(state.events).not.toContain('mh-media-restart');
    expect(useApp.getState().player.current?.videoId).toBe('b');
    expect(useApp.getState().player.queueIndex).toBe(1);
  });

  it("repeat off con un solo brano finisce la coda, senza restart", () => {
    const t = T('solo');
    useApp.getState().play(t, [t], 0);
    useApp.setState((s) => ({ player: { ...s.player, repeat: 'off', radio: false } }));

    useApp.getState().next();

    expect(state.events).not.toContain('mh-media-restart');
    expect(useApp.getState().player.playing).toBe(false);
  });
});

describe('contratto PlayerBar', () => {
  it("mh-media-restart è consumato come seek 0 + play sull'elemento attivo", () => {
    const src = readFileSync(new URL('../src/renderer/src/components/PlayerBar.tsx', import.meta.url), 'utf8');
    const hook = src.indexOf("window.addEventListener('mh-media-restart', f)");
    expect(hook).toBeGreaterThanOrEqual(0);
    const block = src.slice(Math.max(0, hook - 600), hook + 240);
    expect(block).toContain('a.currentTime = 0');
    expect(block).toContain('void a.play()');
    expect(block).toContain('setTime(0)');
  });
});
