import type { LibraryTrack, TrackRef } from '../../shared/types';
import { normText, trackBaseKey } from '../../shared/taste';

// Ricerca dentro la libreria nota (cache PC + copie phone-only). Spotify mette
// i propri brani in testa alla ricerca globale: qui il match è per parole,
// non solo prefisso, così "vasco albachiara" e "albachiara vasco" equivalgono.
export function localLibraryMatches(library: LibraryTrack[], query: string, limit = 8): LibraryTrack[] {
  const nq = normText(query);
  if (!nq) return [];
  const tokens = nq.split(/\s+/).filter((x) => x.length > 1);
  if (!tokens.length) return [];
  const scored: { t: LibraryTrack; s: number }[] = [];
  for (const t of library) {
    const title = normText(t.title ?? '');
    const artist = normText(t.artist ?? '');
    const album = normText(t.album ?? '');
    const hay = `${artist} ${title} ${album}`;
    const hit = tokens.filter((x) => hay.includes(x)).length;
    if (!hit) continue;
    // Almeno metà delle parole devono esserci; query di una/due parole restano permissive.
    if (hit < Math.ceil(tokens.length / 2)) continue;
    let s = hit * 20;
    if (title === nq) s += 90;
    else if (title.startsWith(nq)) s += 55;
    else if (title.includes(nq)) s += 35;
    if (artist === nq) s += 80;
    else if (artist.startsWith(nq)) s += 45;
    else if (artist.includes(nq)) s += 25;
    if (`${artist} ${title}`.includes(nq) || `${title} ${artist}`.includes(nq)) s += 40;
    if (t.liked) s += 8;
    s += Math.min(8, t.playCount ?? 0);
    scored.push({ t, s });
  }
  const best = new Map<string, { t: LibraryTrack; s: number }>();
  for (const x of scored.sort((a, b) => b.s - a.s)) {
    const k = trackBaseKey(x.t.artist, x.t.title) || x.t.videoId;
    if (!best.has(k)) best.set(k, x);
  }
  return [...best.values()].slice(0, limit).map((x) => x.t);
}

// Brani propri in testa, senza duplicare la stessa incisione già presente nei
// risultati YouTube: dedup prima per videoId, poi per titolo-base fuzzy.
export function mergeLibraryFirst(local: LibraryTrack[], songs: TrackRef[]): (TrackRef | LibraryTrack)[] {
  const vids = new Set(local.map((t) => t.videoId).filter(Boolean));
  const keys = new Set(local.map((t) => trackBaseKey(t.artist, t.title)).filter(Boolean));
  const rest = songs.filter((t) => !vids.has(t.videoId) && !keys.has(trackBaseKey(t.artist, t.title)));
  return [...local, ...rest];
}
