import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { localLibraryMatches, mergeLibraryFirst } from '../src/renderer/src/searchLocal';
import type { LibraryTrack, TrackRef } from '../src/shared/types';

const track = (id: number, over: Partial<LibraryTrack> = {}): LibraryTrack => ({
  id, videoId: `v${id}`, title: `T${id}`, artist: `A${id}`, filePath: `/f${id}.mp3`,
  addedAt: 0, playCount: 0, liked: false, source: 'library', ...over,
});
const yt = (videoId: string, artist: string, title: string): TrackRef => ({ videoId, artist, title, source: 'ytmusic' });

describe('localLibraryMatches — la ricerca globale vede la propria libreria', () => {
  const lib = [
    track(1, { artist: 'Vasco Rossi', title: 'Albachiara', liked: true, playCount: 8 }),
    track(2, { artist: 'Vasco Rossi', title: 'Sally' }),
    track(3, { artist: 'Queen', title: 'Bohemian Rhapsody' }),
  ];

  it('trova per titolo, artista e parole in ordine diverso', () => {
    expect(localLibraryMatches(lib, 'albachiara')[0].id).toBe(1);
    expect(localLibraryMatches(lib, 'vasco rossi').map((x) => x.id)).toEqual([1, 2]);
    expect(localLibraryMatches(lib, 'rossi albachiara')[0].id).toBe(1);
  });

  it('deduplica versioni alternative dello stesso brano', () => {
    const dupes = [
      track(1, { artist: 'A', title: 'Song' }),
      track(2, { artist: 'A', title: 'Song (Live)' }),
    ];
    expect(localLibraryMatches(dupes, 'song')).toHaveLength(1);
  });

  it('query rumorosa senza match non inventa risultati', () => {
    expect(localLibraryMatches(lib, 'zzzz nessuno')).toEqual([]);
  });
});

describe('mergeLibraryFirst', () => {
  it('mette i brani propri in testa e deduplica quelli YouTube equivalenti', () => {
    const own = track(1, { videoId: 'ownvid', artist: 'Vasco Rossi', title: 'Albachiara' });
    const out = mergeLibraryFirst([own], [
      yt('ytvid', 'Vasco Rossi', 'Albachiara (Remastered)'),
      yt('othervid', 'Vasco Rossi', 'Sally'),
    ]);
    expect(out[0]).toBe(own);
    expect(out.map((x) => x.videoId)).toEqual(['ownvid', 'othervid']);
  });
});

describe('contratto UI della ricerca globale', () => {
  it('Search compone davvero libreria+YouTube e TrackRow mostra il badge esplicito', () => {
    const search = readFileSync('src/renderer/src/screens/Search.tsx', 'utf8');
    const row = readFileSync('src/renderer/src/components/TrackRow.tsx', 'utf8');
    expect(search).toContain('localLibraryMatches');
    expect(search).toContain('mergeLibraryFirst');
    expect(search).toContain('libraryBadge');
    expect(row).toContain('in libreria');
  });
});
