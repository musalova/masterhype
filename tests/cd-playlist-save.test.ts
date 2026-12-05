import { describe, expect, it, vi } from 'vitest';
import type { LibraryTrack, Playlist } from '../src/shared/types';

vi.mock('../src/renderer/src/store', () => ({ useApp: vi.fn() }));
vi.mock('../src/renderer/src/api', () => ({ api: vi.fn(), isRemote: () => false }));
vi.mock('../src/renderer/src/remote', () => ({
  resyncWhen: () => '', pcGone: () => '', isStandalone: () => false, syncNote: () => '',
}));
vi.mock('../src/renderer/src/persist', () => ({ usePersistedState: (_k: string, v: unknown) => [v, vi.fn()] }));
vi.mock('../src/renderer/src/components/TrackRow', () => ({ default: () => null }));
vi.mock('../src/renderer/src/components/common', () => ({
  SectionTitle: () => null, Empty: () => null, ProgressBar: () => null, SkeletonRows: () => null,
}));

import { audioCdMinutes, resolveCdPlaylistTracks, saveCdPlaylist } from '../src/renderer/src/screens/CdBuilder';

const track = (id: number, over: Partial<LibraryTrack> = {}): LibraryTrack => ({
  id, videoId: `v${id}`, title: `T${id}`, artist: 'A', filePath: `/f${id}.mp3`,
  addedAt: 0, playCount: 0, liked: false, source: 'library', ...over,
});
const playlist = (): Playlist => ({ id: 7, name: 'CD', kind: 'cd-audio', createdAt: 0, tracks: [] });


describe('audioCdMinutes', () => {
  it('a tracklist vuota parte da zero: niente lead-in/out fantasma', () => {
    expect(audioCdMinutes([])).toBe(0);
  });

  it('con almeno un brano include gap e margini reali del disco', () => {
    expect(audioCdMinutes([track(1, { durationS: 180 })])).toBeGreaterThan(3 + 2.4);
  });
});

describe('resolveCdPlaylistTracks', () => {
  it('usa l’id reale quando la copia phone-only è stata sincronizzata sul PC', () => {
    const queued = track(-9, { videoId: 'yt1', phoneOnly: true });
    const synced = track(42, { videoId: 'yt1' });
    expect(resolveCdPlaylistTracks([queued], [synced])).toEqual([synced]);
  });

  it('riconosce come phone-only una riga il cui id positivo non esiste più sul PC', () => {
    const queued = track(12, { videoId: 'yt1' });
    const localCopy = track(-9, { videoId: 'yt1', phoneOnly: true });
    expect(resolveCdPlaylistTracks([queued], [localCopy])).toEqual([localCopy]);
  });
});

describe('saveCdPlaylist', () => {
  it('continua dopo un brano fallito e riporta il conteggio parziale', async () => {
    const calls: number[] = [];
    const out = await saveCdPlaylist({
      create: vi.fn(async () => playlist()),
      add: vi.fn(async (_pl: number, id: number) => {
        calls.push(id);
        if (id === 2) throw new Error('FK fallita');
      }),
    }, 'CD', [track(1), track(2), track(3)]);

    expect(calls).toEqual([1, 2, 3]);
    expect(out).toMatchObject({ added: 2, failed: 1, skipped: 0, total: 3 });
  });

  it('salta le righe phone-only o con id sintetico senza chiamare il PC', async () => {
    const calls: number[] = [];
    const out = await saveCdPlaylist({
      create: vi.fn(async () => playlist()),
      add: vi.fn(async (_pl: number, id: number) => { calls.push(id); }),
    }, 'CD', [track(5), track(-9), track(11, { phoneOnly: true })]);

    expect(calls).toEqual([5]);
    expect(out).toMatchObject({ added: 1, failed: 0, skipped: 2, total: 3 });
  });

  it('non crea una playlist vuota se nessun brano è sincronizzato sul PC', async () => {
    const create = vi.fn(async () => playlist());
    const out = await saveCdPlaylist({ create, add: vi.fn() }, 'CD', [track(-1), track(2, { phoneOnly: true })]);

    expect(create).not.toHaveBeenCalled();
    expect(out.pl).toBeNull();
    expect(out).toMatchObject({ added: 0, failed: 0, skipped: 2, total: 2 });
  });
});
