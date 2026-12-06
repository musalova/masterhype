import { getDb } from '../db';
import type { LibraryTrack, Playlist, AppStats, ListenStats, RemoteLike, TrackRef } from '../../shared/types';
import { signalWeight, TAG_SPILL, cleanTitle, decayedWeight, SKIP_ANNUL_WINDOW_MS, trackBaseKey, normText, negUnitWeight, negBuried, isPlaceholderArtist } from '../../shared/taste';

// Re-export di compatibilità: la formula vive in shared/taste.ts (unica fonte
// PC↔telefono) — backup.ts e gli altri consumatori main non cambiano import.
export { decayedWeight };
import { existsSync, copyFileSync, mkdirSync } from 'fs';
import { basename, extname, join } from 'path';
import { createHash } from 'crypto';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToTrack(r: any): LibraryTrack {
  return {
    id: r.id,
    videoId: r.video_id,
    // Titoli archiviati pre-cleanup (o da import file coi tag sporchi): la
    // ripulitura è di sola lettura — il DB conserva l'originale, chi legge
    // (UI, burn/CD-Text, staging MP3) vede quello pulito.
    title: cleanTitle(r.title, r.artist),
    artist: r.artist,
    album: r.album ?? undefined,
    genre: r.genre ?? undefined,
    year: r.year ?? undefined,
    durationS: r.duration_s ?? undefined,
    filePath: r.file_path,
    coverPath: r.cover_path ?? undefined,
    thumbnail: r.cover_path ? `media://cover/${r.id}` : undefined,
    source: 'library',
    addedAt: r.added_at,
    playCount: r.play_count,
    liked: !!r.liked,
  };
}

export function addTrack(t: {
  videoId: string; title: string; artist: string; album?: string;
  durationS?: number; filePath: string; coverPath?: string;
}): LibraryTrack {
  const db = getDb();
  const now = Date.now();
  // Like remoti sullo stesso videoId → like locali per OGNI utente che li aveva messi
  const convertRemoteLikes = (trackId: number) => {
    const likers = db.prepare('SELECT user_id FROM remote_likes WHERE video_id=?').all(t.videoId) as { user_id: number }[];
    for (const l of likers)
      db.prepare('INSERT OR IGNORE INTO track_likes (track_id,user_id,ts) VALUES (?,?,?)').run(trackId, l.user_id, now);
    if (likers.length) db.prepare('DELETE FROM remote_likes WHERE video_id=?').run(t.videoId);
  };
  const existing = db.prepare('SELECT id FROM tracks WHERE video_id = ?').get(t.videoId) as { id: number } | undefined;
  if (existing) {
    // Se era nel cestino (soft-delete), riscaricare il brano lo ripristina
    db.prepare('UPDATE tracks SET file_path=?, cover_path=COALESCE(?,cover_path), deleted_at=NULL WHERE id=?')
      .run(t.filePath, t.coverPath ?? null, existing.id);
    convertRemoteLikes(existing.id);
    return rowToTrack(db.prepare('SELECT * FROM tracks WHERE id=?').get(existing.id));
  }
  const res = db.prepare(
    'INSERT INTO tracks (video_id,title,artist,album,duration_s,file_path,cover_path,added_at) VALUES (?,?,?,?,?,?,?,?)'
  ).run(t.videoId, t.title, t.artist, t.album ?? null, t.durationS ?? null, t.filePath, t.coverPath ?? null, now);
  convertRemoteLikes(Number(res.lastInsertRowid));
  return rowToTrack(db.prepare('SELECT * FROM tracks WHERE id=?').get(res.lastInsertRowid));
}

// Il LIKE della lista è per-utente: subquery su track_likes col profilo richiedente.
export function listTracks(u: number): LibraryTrack[] {
  const rows = getDb().prepare(
    `SELECT t.*, EXISTS(SELECT 1 FROM track_likes tl WHERE tl.track_id=t.id AND tl.user_id=?) AS liked
     FROM tracks t WHERE deleted_at IS NULL ORDER BY added_at DESC`).all(u);
  return rows.map(rowToTrack);
}

// u serve solo per il flag liked; media/burn usano il default (non rilevante lì)
export function getTrack(id: number, u = 1): LibraryTrack | undefined {
  const r = getDb().prepare(
    `SELECT t.*, EXISTS(SELECT 1 FROM track_likes tl WHERE tl.track_id=t.id AND tl.user_id=?) AS liked
     FROM tracks t WHERE t.id=?`).get(u, id);
  return r ? rowToTrack(r) : undefined;
}

export function findByVideoId(videoId: string, u = 1): LibraryTrack | undefined {
  const r = getDb().prepare(
    `SELECT t.*, EXISTS(SELECT 1 FROM track_likes tl WHERE tl.track_id=t.id AND tl.user_id=?) AS liked
     FROM tracks t WHERE t.video_id=? AND t.deleted_at IS NULL`).get(u, videoId);
  return r ? rowToTrack(r) : undefined;
}

// Soft-delete: il brano va nel "cestino" fino al prossimo avvio → "Annulla" possibile
export function removeTrack(id: number): void {
  getDb().prepare('UPDATE tracks SET deleted_at=? WHERE id=?').run(Date.now(), id);
}

export function restoreTrack(id: number): void {
  getDb().prepare('UPDATE tracks SET deleted_at=NULL WHERE id=?').run(id);
}

export function setLiked(id: number, liked: boolean, u: number, ts?: number): void {
  const db = getDb();
  // L'evento (e il peso sui gusti) scatta solo sulla TRANSIZIONE di stato:
  // un unlike su traccia non amata o un like già presente non sono segnali —
  // code offline compattate e pulizie incrociate li manderebbero in doppio.
  const had = !!db.prepare('SELECT 1 FROM track_likes WHERE track_id=? AND user_id=?').get(id, u);
  if (liked) db.prepare('INSERT OR REPLACE INTO track_likes (track_id,user_id,ts) VALUES (?,?,?)').run(id, u, Date.now());
  else db.prepare('DELETE FROM track_likes WHERE track_id=? AND user_id=?').run(id, u);
  const t = getTrack(id, u);
  // ts = momento del toggle sul telefono (drain): il peso si ancora al gesto.
  if (t && had !== liked) recordEvent(id, t.artist, liked ? 'like' : 'unlike', { title: t.title, videoId: t.videoId, thumbnail: t.thumbnail, ts }, u);
}

// play_count resta globale (uso del file); l'evento di ascolto è per-utente
export function markPlayed(id: number, u: number, eid?: string): void {
  const t = getTrack(id, u);
  // play_count si incrementa solo se l'evento è davvero nuovo: una riconsegna
  // (drain ripetuto/risposta persa) non deve gonfiare né i gusti né il conteggio.
  if (t && recordEvent(id, t.artist, 'play', { title: t.title, videoId: t.videoId, thumbnail: t.thumbnail, eid }, u)) {
    getDb().prepare('UPDATE tracks SET play_count = play_count + 1 WHERE id=?').run(id);
  }
}

// Skip entro pochi secondi: segnale negativo nel profilo gusti.
// playedS = secondi suonati prima dell'abbandono: guida la finestra esatta
// dell'annullamento del play accoppiato (brani lunghi inclusi).
export function markSkipped(id: number, u: number, eid?: string, playedS?: number): void {
  const t = getTrack(id, u);
  if (t) recordEvent(id, t.artist, 'skip', { title: t.title, videoId: t.videoId, thumbnail: t.thumbnail, eid, playedS }, u);
}

// Ultimi brani riprodotti — locali E remoti (per "Ascoltati di recente" in Home).
// Le righe remote non hanno id/filePath: TrackRow le tratta come stream.
export function recentlyPlayed(limit = 10, u = 1): TrackRef[] {
  const db = getDb();
  const local = db.prepare(
    `SELECT t.*, EXISTS(SELECT 1 FROM track_likes tl WHERE tl.track_id=t.id AND tl.user_id=?) AS liked,
            MAX(e.ts) AS last_play FROM events e
     JOIN tracks t ON t.id = e.track_id
     WHERE e.type = 'play' AND e.track_id IS NOT NULL AND e.user_id=? AND t.deleted_at IS NULL
     GROUP BY t.id ORDER BY last_play DESC LIMIT ?`).all(u, u, limit) as Parameters<typeof rowToTrack>[0][];
  const remote = db.prepare(
    `SELECT video_id, title, artist, thumbnail, MAX(ts) AS last_play FROM events
     WHERE type='play' AND track_id IS NULL AND video_id IS NOT NULL AND user_id=?
     GROUP BY video_id ORDER BY last_play DESC LIMIT ?`).all(u, limit) as
    { video_id: string; title: string; artist: string; thumbnail: string | null; last_play: number }[];
  type WithTs = TrackRef & { _ts: number };
  const merged: WithTs[] = [
    ...local.map((r) => ({ ...rowToTrack(r), _ts: (r as { last_play: number }).last_play })),
    ...remote.map((r) => ({
      videoId: r.video_id, title: cleanTitle(r.title, r.artist), artist: r.artist,
      thumbnail: r.thumbnail ?? undefined, source: 'ytmusic' as const, _ts: r.last_play,
    })),
  ];
  return merged.sort((a, b) => b._ts - a._ts).slice(0, limit).map(({ _ts, ...t }) => t);
}

// Id stabile di un file importato: hash del path sorgente (stesso file
// trascinato due volte = stessa traccia).
export const localVideoId = (srcPath: string): string =>
  'local:' + createHash('sha1').update(srcPath.toLowerCase()).digest('hex').slice(0, 12);

// Registra in libreria un file audio locale (da drag&drop): copia nella cartella libreria
// e legge durata/tag con ffprobe. `probe`/`ffmpegDir` vengono passati dal chiamante (downloader)
// per evitare un import circolare.
export function importLocalFile(
  srcPath: string, libraryDir: string,
  probe: (p: string) => { durationS?: number; title?: string; artist?: string; album?: string },
): LibraryTrack | null {
  if (!existsSync(srcPath)) return null;
  // Già importato (anche se nel cestino) col file ancora al suo posto: niente
  // nuova copia. Prima ogni re-import copiava "Titolo (2).mp3", spostava la
  // riga sulla copia e lasciava l'originale orfano su disco — un file intero
  // sprecato a ogni drag&drop ripetuto.
  const prev = getDb().prepare('SELECT id, file_path FROM tracks WHERE video_id=?').get(localVideoId(srcPath)) as
    { id: number; file_path: string } | undefined;
  if (prev && existsSync(prev.file_path)) {
    getDb().prepare('UPDATE tracks SET deleted_at=NULL WHERE id=?').run(prev.id);
    return getTrack(prev.id) ?? null;
  }
  const meta = probe(srcPath);
  const base = basename(srcPath, extname(srcPath));
  // fallback: "Artista - Titolo.ext" dal nome file
  let artist = meta.artist ?? '';
  let title = meta.title ?? '';
  if (!artist || !title) {
    const m = /^(.+?)\s*-\s*(.+)$/.exec(base);
    if (m) { artist ||= m[1].trim(); title ||= m[2].trim(); }
    else { title ||= base; artist ||= 'Importato'; }
  }
  const videoId = localVideoId(srcPath);
  mkdirSync(libraryDir, { recursive: true });
  // eslint-disable-next-line no-control-regex -- i caratteri di controllo sono proprio ciò che va tolto dai nomi file
  const sanitize = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
  // "Dentro la libreria" vuol dire directory = libraryDir, non semplice
  // prefisso di stringa: 'C:\Music\MasterHypeExtra\x.mp3' inizia con
  // 'C:\Music\MasterHype' ma NON ci sta dentro (col prefisso nudo il file
  // veniva registrato senza copia, puntando fuori dalla libreria).
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const inLibrary = norm(srcPath).startsWith(norm(libraryDir) + '/');
  let outPath = inLibrary ? srcPath : join(libraryDir, `${sanitize(`${artist} - ${title}`)}${extname(srcPath)}`);
  if (!inLibrary) {
    let n = 1;
    while (existsSync(outPath)) {
      const p = join(libraryDir, `${sanitize(`${artist} - ${title}`)} (${++n})${extname(srcPath)}`);
      if (!existsSync(p)) { outPath = p; break; }
      outPath = p;
    }
  }
  if (outPath !== srcPath) copyFileSync(srcPath, outPath);
  return addTrack({ videoId, title, artist, album: meta.album, durationS: meta.durationS, filePath: outPath });
}

// ---- Like "remoti": cuoricino su brani non scaricati (stile Spotify) ----

export function likeRemote(t: { videoId: string; title: string; artist: string; thumbnail?: string; durationS?: number }, liked: boolean, u: number, ts?: number): void {
  const db = getDb();
  // Il like è sul BRANO: se è in libreria la verità è track_likes (un like
  // remoto accanto a una riga locale = stato doppio: cuore su entrambe le
  // liste e doppio segnale al toggle). La riga remota residua si rimuove.
  const tr = t.videoId
    ? db.prepare('SELECT id FROM tracks WHERE video_id=? AND deleted_at IS NULL').get(t.videoId) as { id: number } | undefined
    : undefined;
  if (tr) {
    setLiked(tr.id, liked, u, ts);
    db.prepare('DELETE FROM remote_likes WHERE video_id=? AND user_id=?').run(t.videoId, u);
    return;
  }
  // Come setLiked: il segnale scatta solo sulla transizione — la "pulizia"
  // di un like remoto inesistente non deve valere un unlike -3.
  const had = !!db.prepare('SELECT 1 FROM remote_likes WHERE video_id=? AND user_id=?').get(t.videoId, u);
  if (liked) {
    db.prepare('INSERT OR REPLACE INTO remote_likes (video_id,title,artist,thumbnail,duration_s,ts,user_id) VALUES (?,?,?,?,?,?,?)')
      .run(t.videoId, t.title, t.artist, t.thumbnail ?? null, t.durationS ?? null, Date.now(), u);
  } else {
    db.prepare('DELETE FROM remote_likes WHERE video_id=? AND user_id=?').run(t.videoId, u);
  }
  // title+videoId sono OBBLIGATORI qui: track_id è NULL, quindi il backfill
  // del boot non ha nulla da cui recuperarli — un like remoto senza titolo
  // resta invisibile a trackAffinity per sempre.
  if (had !== liked) recordEvent(null, t.artist, liked ? 'like' : 'unlike', { title: t.title, videoId: t.videoId, thumbnail: t.thumbnail, ts }, u);
}

export function remoteLikes(u: number): RemoteLike[] {
  const rows = getDb().prepare('SELECT * FROM remote_likes WHERE user_id=? ORDER BY ts DESC').all(u) as
    { video_id: string; title: string; artist: string; thumbnail: string | null; duration_s: number | null; ts: number }[];
  return rows.map((r) => ({
    videoId: r.video_id, title: cleanTitle(r.title, r.artist), artist: r.artist,
    thumbnail: r.thumbnail ?? undefined, durationS: r.duration_s ?? undefined, ts: r.ts,
  }));
}

// Evento di ascolto generico: locale (trackId) o remoto (videoId+title).
// 'hide' = dislike deliberato: pesa più di uno skip, meno di un unlike esplicito.
export function recordRemoteEvent(e: {
  trackId?: number; artist: string; title?: string; videoId?: string; thumbnail?: string;
  type: 'play' | 'skip' | 'hide' | 'download'; ts?: number; eid?: string; playedS?: number;
}, u: number): void {
  // Un play drenato dal telefono per una traccia di libreria conta anche nel
  // play_count del file (in live passa da markPlayed) — ma solo se l'evento
  // non è una riconsegna già processata: il conteggio segue l'insert, non la chiamata.
  const inserted = recordEvent(e.trackId ?? null, e.artist, e.type,
    { title: e.title, videoId: e.videoId, thumbnail: e.thumbnail, ts: e.ts, eid: e.eid, playedS: e.playedS }, u);
  if (inserted && e.type === 'play' && e.trackId != null && e.trackId > 0) {
    try { getDb().prepare('UPDATE tracks SET play_count = play_count + 1 WHERE id=?').run(e.trackId); } catch { /* */ }
  }
}

// ts dei segnali: gli eventi drenati dal telefono portano il timestamp
// ORIGINALE — il decadimento si ancora al momento del gesto, il contesto
// orario impara l'ora vera dell'ascolto e la finestra di co-occorrenza
// raggruppa solo ciò che è stato suonato nella stessa mezz'ora REALE (prima
// il drain riscriveva tutto a Date.now(): una sessione intera falsa per batch,
// coppie co-oc inventate tra ascolti a giorni di distanza). Clamp: niente
// futuro (clock skew del telefono) e non oltre 400 giorni fa.
const saneTs = (ts: number | undefined): number => {
  const now = Date.now();
  if (!ts || !Number.isFinite(ts) || ts <= 0) return now;
  return Math.min(now, Math.max(now - 400 * 86_400_000, Math.round(ts)));
};

// Il segnale di un artista sul profilo: peso diretto + spillover al 35% sui
// tag/genere noti dell'artista e sul genere ID3 del file (stessa cascata in
// positivo e — per la compensazione del play annullato — in negativo).
function applyArtistSignal(artist: string, weight: number, trackId: number | null, u: number): void {
  // Artista placeholder ('Sconosciuto', 'Importato'… — metadati mancanti, non
  // un'entità): l'evento resta storia d'ascolto ma il gusto non si insegna —
  // il peso accumulato non serve a niente (i suggerimenti lo escludono già)
  // e finisce solo in cima ad "Artisti che ami". Parità col telefono:
  // shared/taste.isPlaceholderArtist, stesso filtro in pushTaste/collectArtistSignals.
  if (isPlaceholderArtist(artist)) return;
  bumpTaste('artist', artist, weight, u);
  // Deduzione dei generi: cascata Last.fm → iTunes → MusicBrainz (la STESSA di
  // seedTaste e del gate di genere). Mai chiamare lastfmArtistTags diretto:
  // senza chiave il profilo resterebbe muto mentre telefono e gate imparano.
  const a = artist;
  const d = weight * TAG_SPILL;
  void import('./sources').then((s) => s.artistGenreTags(a))
    .then((tags) => { for (const t of tags.slice(0, 3)) bumpTaste('tag', t, d, u); })
    .catch(() => { /* tag opzionali */ });
  // Il genere ID3 del file resta un segnale proprio (gratuito e offline).
  if (trackId) {
    const g = getDb().prepare('SELECT genre FROM tracks WHERE id=?').get(trackId) as { genre: string | null } | undefined;
    if (g?.genre) bumpTaste('genre', g.genre, d, u);
  }
}

// Uno skip/hide annulla il play che lo ha generato: il renderer registra
// SEMPRE il play all'avvio del brano, quindi senza annullamento il saldo
// play+skip era ZERO (lo skip non era un segnale ma il nulla) e
// negativeTracks (skip > play) non poteva MAI scattare — ogni skip era
// inseparabile dal suo play. Qui si cancella il play accoppiato (stesso
// brano, entro SKIP_ANNUL_WINDOW_MS prima dello skip — stessa finestra del
// telefono, shared/taste.annulPlaysForSkips) e si compensa il peso +1 già
// applicato. Idempotente: un secondo skip non trova più il play → niente
// doppia compensazione.
// Decrementa una coppia di co-ascolto (chiavi norm, ordinate come in
// engine.enrichEvent): il play annullato non deve lasciare forza fantasma
// sulle coppie — altrimenti l'artista sistematicamente saltato continuerebbe
// a "legare" con ciò che gli stava intorno nella sessione.
function decrementCooc(u: number, artistX: string | null, artistY: string | null): void {
  if (!artistX || !artistY) return;
  const a = normText(artistX), b = normText(artistY);
  if (!a || !b || a === b) return;
  const [x, y] = a < b ? [a, b] : [b, a];
  try {
    getDb().prepare('UPDATE artist_cooc SET n = n - 1 WHERE user_id=? AND a=? AND b=?').run(u, x, y);
    getDb().prepare('DELETE FROM artist_cooc WHERE user_id=? AND a=? AND b=? AND n <= 0').run(u, x, y);
  } catch { /* tabella assente su DB vecchissimo */ }
}

function annulPairedPlay(
  trackId: number | null, artist: string | null,
  meta: { title?: string; videoId?: string; playedS?: number } | undefined, ts: number, u: number,
): void {
  try {
    const db = getDb();
    const conds: string[] = [];
    const args: (string | number)[] = [];
    if (meta?.videoId) { conds.push('video_id = ?'); args.push(meta.videoId); }
    if (trackId != null) { conds.push('track_id = ?'); args.push(trackId); }
    if (!conds.length && artist && meta?.title) { conds.push('artist = ? AND title = ?'); args.push(artist, meta.title); }
    if (!conds.length) return;
    // Finestra adattiva: il play è stato registrato alla prova di audio reale
    // (~1s dall'avvio) e lo skip dopo playedS secondi — il play cercato sta a
    // playedS+pochi secondi di distanza, non oltre. La finestra fissa di 300s
    // non copriva i brani lunghi (skip a metà di una traccia >10 min = play
    // fuori finestra → saldo di nuovo zero); il margine di 30s copre jitter
    // di registrazione e l'assenza di playedS (hide da menu, item pre-update).
    const windowMs = meta?.playedS && meta.playedS > 0
      ? Math.max(SKIP_ANNUL_WINDOW_MS, (meta.playedS + 30) * 1000)
      : SKIP_ANNUL_WINDOW_MS;
    const row = db.prepare(
      `SELECT id, track_id, artist, ts FROM events WHERE user_id=? AND type='play'
       AND ts BETWEEN ? AND ? AND (${conds.join(' OR ')})
       ORDER BY ts DESC LIMIT 1`)
      .get(u, ts - windowMs, ts, ...args) as { id: number; track_id: number | null; artist: string | null; ts: number } | undefined;
    if (!row) return;
    db.prepare('DELETE FROM events WHERE id=?').run(row.id);
    // Compensa il play con la STESSA entità con cui era entrato: il delta
    // applicato era decaduto al ts del gesto (decayedWeight), quindi la
    // compensazione piena −1 avrebbe scontato ~10% in più su play di una
    // settimana — il saldo della coppia deve restare esattamente lo skip.
    if (row.artist) applyArtistSignal(row.artist, -decayedWeight(signalWeight('play'), row.ts), row.track_id, u);
    // Anche il conteggio file torna indietro: il play annullato non è mai
    // esistito per nessuna vista ("Le tue più ascoltate" contava gli skip).
    if (row.track_id != null && row.track_id > 0) {
      try { db.prepare('UPDATE tracks SET play_count = MAX(0, play_count - 1) WHERE id=?').run(row.track_id); } catch { /* */ }
    }
    // Co-occorrenze generate dal play cancellato: la coppia col play
    // precedente nella sessione (stessa ricerca speculare di enrichEvent) e
    // quella col play successivo di cui era il precedente più recente.
    const SESSION_MS = 30 * 60_000;
    const prev = db.prepare(
      `SELECT artist FROM events WHERE user_id=? AND type='play' AND id<>? AND ts BETWEEN ? AND ? AND artist IS NOT NULL
       ORDER BY ts DESC LIMIT 1`).get(u, row.id, row.ts - SESSION_MS, row.ts) as { artist: string } | undefined;
    if (prev) decrementCooc(u, prev.artist, row.artist);
    const next = db.prepare(
      `SELECT artist FROM events WHERE user_id=? AND type='play' AND id<>? AND ts BETWEEN ? AND ? AND artist IS NOT NULL
       ORDER BY ts ASC LIMIT 1`).get(u, row.id, row.ts + 1, row.ts + SESSION_MS) as { artist: string } | undefined;
    if (next) decrementCooc(u, row.artist, next.artist);
  } catch { /* l'annullamento è accessorio: mai rompere la registrazione */ }
}

// Deduplica at-least-once: il telefono spedisce segnali in regime "almeno una
// volta" (crash a metà drain, risposta persa dopo il processing su rete mobile).
// Con `eid` (uuid generato dal client ALL'INTENTO e viaggiando identico su live
// e coda) il doppio è riconosciuto sempre. Senza eid (item accodati pre-update)
// vale la firma esatta (tipo+videoId+ts al millisecondo): due gesti umani
// identici non capitano nello stesso millisecondo — un match è una riconsegna.
// Ritorna true se l'evento è stato inserito davvero: i conteggi accessori
// (play_count) si agganciano a questo, mai alla chiamata.
export function eventDuplicate(
  type: string, ts: number, u: number,
  eid?: string, videoId?: string, trackId?: number | null,
): boolean {
  const db = getDb();
  if (eid) {
    if (db.prepare('SELECT 1 FROM events WHERE user_id=? AND eid=? LIMIT 1').get(u, eid)) return true;
  }
  const keyId = videoId ?? (trackId != null && trackId > 0 ? `#${trackId}` : null);
  if (keyId != null) {
    return !!db.prepare(
      `SELECT 1 FROM events WHERE user_id=? AND type=? AND ts=? AND COALESCE(video_id, '#' || track_id) = ? LIMIT 1`)
      .get(u, type, ts, keyId);
  }
  return false;
}

export function recordEvent(
  trackId: number | null, artist: string | null, type: string,
  meta?: { title?: string; videoId?: string; thumbnail?: string; ts?: number; eid?: string; playedS?: number },
  u = 1,
): boolean {
  // Cintura: title/video_id alimentano trackAffinity, negativeTracks e i
  // "recenti" — un meta dimenticato su un evento legato a una traccia lo
  // rendeva invisibile ai gusti fino al backfill del boot successivo (mai
  // per i remoti: track_id NULL). Si colma qui, alla scrittura.
  if (trackId != null && (meta?.title == null || meta?.videoId == null)) {
    const t = getDb().prepare('SELECT title, video_id FROM tracks WHERE id=?').get(trackId) as
      { title: string | null; video_id: string | null } | undefined;
    // Spread obbligatorio: ricostruire l'oggetto da zero perdeva ts/eid/playedS —
    // proprio gli eventi col meta da colmare perdevano dedup e timestamp reale.
    meta = {
      ...meta,
      title: meta?.title ?? t?.title ?? undefined,
      videoId: meta?.videoId ?? t?.video_id ?? undefined,
    };
  }
  const ts = saneTs(meta?.ts);
  if (eventDuplicate(type, ts, u, meta?.eid, meta?.videoId, trackId)) return false;
  if (type === 'skip' || type === 'hide') annulPairedPlay(trackId, artist, meta, ts, u);
  const res = getDb().prepare('INSERT INTO events (track_id, artist, type, title, video_id, thumbnail, ts, user_id, eid) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(trackId, artist, type, meta?.title ?? null, meta?.videoId ?? null, meta?.thumbnail ?? null, ts, u, meta?.eid ?? null);
  // Contesto (ora/giorno) + co-occorrenza artisti nella stessa sessione —
  // calcolati sul timestamp REALE dell'evento, non su quello del drain.
  void import('./engine').then((e) => e.enrichEvent(res.lastInsertRowid, type, artist, u)).catch(() => {});
  const weight = signalWeight(type);
  // Il delta decade dal momento del GESTO: un like drenato dopo un mese entra
  // col valore che avrebbe oggi se fosse arrivato subito — non ringiovanito.
  // Eventi live: ts=now → fattore 1, invariato.
  if (artist && weight !== 0) applyArtistSignal(artist, decayedWeight(weight, ts), trackId, u);
  return true;
}

// Decadimento temporale dei gusti — la formula è in shared/taste.ts
// (decayedWeight, re-esportata sopra): half-life 45gg positivi, 90gg negativi.
// Regola fondamentale: il peso memorizzato è sempre "a updated_at". Prima di
// sommare un nuovo segnale va decaduto FINO A ORA — sommare il delta al peso
// grezzo e poi azzerare updated_at resuscita al 100% tutto il peso storico
// non decaduto (un play su un artista sentito mesi fa lo riportava in cima).
export function bumpTaste(kind: 'artist' | 'genre' | 'tag', value: string, delta: number, u: number): void {
  const db = getDb();
  // I pesi possono scendere sotto zero: un artista "disliked" viene penalizzato nei suggerimenti.
  const v = value.trim().toLowerCase();
  const now = Date.now();
  const prev = db.prepare('SELECT weight, updated_at FROM taste_profile WHERE kind=? AND value=? AND user_id=?')
    .get(kind, v, u) as { weight: number; updated_at: number } | undefined;
  const w = (prev ? decayedWeight(prev.weight, prev.updated_at, now) : 0) + delta;
  db.prepare(`INSERT INTO taste_profile (kind,value,weight,updated_at,user_id) VALUES (?,?,?,?,?)
    ON CONFLICT(kind,value,user_id) DO UPDATE SET weight = excluded.weight, updated_at = excluded.updated_at`)
    .run(kind, v, w, now, u);
}

// Brani da non riproporre: più skip/hide che play = l'utente li salta di proposito.
// Conteggio sul TITOLO BASE (trackBaseKey): gli skip di "Song" e "Song (Live)"
// si sommano — una versione alternativa non azzerava il contatore (il GROUP BY
// esatto SQL divideva il segnale tra varianti e la soglia non scattava mai).
// I play annullati dagli skip accoppiati non ci sono più nella tabella (li
// cancella recordEvent) — il rapporto skips/plays riflette la realtà.
// Conteggio DECADUTO (shared/taste: negUnitWeight/negBuried — stessa regola
// del telefono): ogni skip/hide/play pesa 1 alla nascita, half-life 90gg.
// Il brano sepolto torna proponibile quando il rifiuto è vecchio (perdono
// nel tempo) o quando i play lo controbilanciano (perdono per contro-prova).
// Prima: conteggi interi all-time — due skip di un anno fa seppellivano per
// sempre, e i gusti che cambiano non riabilitavano mai il brano.
export function negativeTracks(u: number): { artist: string; title: string }[] {
  // Bound temporale in SQL: skip/hide non vengono mai potati (= memoria gusti),
  // quindi la scansione crescerebbe per anni. Ma oltre ~598 giorni (half-life
  // 90gg) il peso unitario scende sotto 0.01 e il fold qui sotto li scarta
  // comunque — il bound a 600gg è semanticamente IDENTICO, solo più corto.
  const rows = getDb().prepare(
    `SELECT artist, title, type, ts FROM events
     WHERE title IS NOT NULL AND type IN ('skip','play','hide') AND user_id=? AND ts > ?`)
    .all(u, Date.now() - 600 * 86_400_000) as
    { artist: string; title: string; type: string; ts: number }[];
  const now = Date.now();
  const counts = new Map<string, { sk: number; pl: number; artist: string; title: string }>();
  for (const r of rows) {
    const k = trackBaseKey(r.artist, r.title);
    if (!k || k === '|') continue;
    const w = negUnitWeight(r.ts, now);
    if (w < 0.01) continue; // oltre ~1.7 anni il contributo è trascurabile
    const c = counts.get(k) ?? { sk: 0, pl: 0, artist: r.artist, title: r.title };
    if (r.type === 'play') c.pl += w;
    else c.sk += w;
    counts.set(k, c);
  }
  return [...counts.values()]
    .filter((c) => negBuried(c.sk, c.pl))
    .map((c) => ({ artist: c.artist, title: c.title }));
}

export function tasteProfile(u: number, kind?: string): { kind: string; value: string; weight: number }[] {
  const db = getDb();
  const rows = (kind
    ? db.prepare('SELECT * FROM taste_profile WHERE kind=? AND user_id=?').all(kind, u)
    : db.prepare('SELECT * FROM taste_profile WHERE user_id=?').all(u)) as { kind: string; value: string; weight: number; updated_at: number }[];
  // Decadimento in lettura: il peso memorizzato è ancorato a updated_at —
  // decayedWeight porta a "ora" il residuo non ancora decaduto in scrittura.
  const now = Date.now();
  return rows
    .map((r) => ({ kind: r.kind, value: r.value, weight: decayedWeight(r.weight, r.updated_at, now) }))
    .sort((a, b) => b.weight - a.weight);
}

// "Dimentica tutto": azzera i pesi gusti DEL PROFILO (gli eventi storici restano).
export function resetTaste(u: number): void {
  getDb().prepare('DELETE FROM taste_profile WHERE user_id=?').run(u);
}

// ---- Playlist ----

export function listPlaylists(u: number): Playlist[] {
  const db = getDb();
  const pls = db.prepare('SELECT * FROM playlists WHERE user_id=? ORDER BY created_at DESC').all(u) as {
    id: number; name: string; kind: Playlist['kind']; created_at: number;
  }[];
  return pls.map((p) => ({
    id: p.id, name: p.name, kind: p.kind, createdAt: p.created_at,
    tracks: playlistTracks(p.id, u),
  }));
}

export function playlistTracks(playlistId: number, u = 1): LibraryTrack[] {
  const rows = getDb().prepare(
    `SELECT t.*, EXISTS(SELECT 1 FROM track_likes tl WHERE tl.track_id=t.id AND tl.user_id=?) AS liked
     FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
     WHERE pt.playlist_id=? AND t.deleted_at IS NULL ORDER BY pt.position`
  ).all(u, playlistId);
  return rows.map(rowToTrack);
}

// Ownership: le operazioni su playlist verificano che appartenga all'utente —
// così un client non può toccare le playlist di un altro profilo.
function ownPlaylist(playlistId: number, u: number): void {
  const p = getDb().prepare('SELECT user_id FROM playlists WHERE id=?').get(playlistId) as { user_id: number } | undefined;
  if (!p || p.user_id !== u) throw new Error('Playlist non trovata');
}

export function createPlaylist(name: string, kind: Playlist['kind'], u: number): Playlist {
  const res = getDb().prepare('INSERT INTO playlists (name,kind,created_at,user_id) VALUES (?,?,?,?)')
    .run(name, kind, Date.now(), u);
  return { id: Number(res.lastInsertRowid), name, kind, createdAt: Date.now(), tracks: [] };
}

export function deletePlaylist(id: number, u: number): void {
  const db = getDb();
  ownPlaylist(id, u);
  db.prepare('DELETE FROM playlist_tracks WHERE playlist_id=?').run(id);
  db.prepare('DELETE FROM playlists WHERE id=?').run(id);
}

export function renamePlaylist(id: number, name: string, u: number): void {
  ownPlaylist(id, u);
  getDb().prepare('UPDATE playlists SET name=? WHERE id=?').run(name, id);
}

export function addToPlaylist(playlistId: number, trackId: number, u: number): void {
  const db = getDb();
  ownPlaylist(playlistId, u);
  const max = db.prepare('SELECT COALESCE(MAX(position),-1) m FROM playlist_tracks WHERE playlist_id=?')
    .get(playlistId) as { m: number };
  db.prepare('INSERT OR IGNORE INTO playlist_tracks (playlist_id,track_id,position) VALUES (?,?,?)')
    .run(playlistId, trackId, max.m + 1);
}

export function removeFromPlaylist(playlistId: number, trackId: number, u: number): void {
  const db = getDb();
  ownPlaylist(playlistId, u);
  db.prepare('DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?').run(playlistId, trackId);
  // ricompatta posizioni
  const rows = db.prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id=? ORDER BY position').all(playlistId) as { track_id: number }[];
  rows.forEach((r, i) =>
    db.prepare('UPDATE playlist_tracks SET position=? WHERE playlist_id=? AND track_id=?').run(i, playlistId, r.track_id));
}

export function moveInPlaylist(playlistId: number, trackId: number, dir: -1 | 1, u: number): void {
  const db = getDb();
  ownPlaylist(playlistId, u);
  const rows = db.prepare('SELECT track_id, position FROM playlist_tracks WHERE playlist_id=? ORDER BY position').all(playlistId) as { track_id: number; position: number }[];
  const i = rows.findIndex((r) => r.track_id === trackId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= rows.length) return;
  db.prepare('UPDATE playlist_tracks SET position=? WHERE playlist_id=? AND track_id=?').run(rows[j].position, playlistId, rows[i].track_id);
  db.prepare('UPDATE playlist_tracks SET position=? WHERE playlist_id=? AND track_id=?').run(rows[i].position, playlistId, rows[j].track_id);
}

// Riordino convergente (drain offline): l'ordine citato vince — è la vista del
// dispositivo che ha drenato per ultimo. Le righe non citate (es. aggiunte da
// un altro device mentre questo era offline) restano in coda preservando
// l'ordine relativo. Deterministico: due device convergono allo stesso stato.
export function reorderPlaylist(playlistId: number, trackIds: number[], u: number): void {
  const db = getDb();
  ownPlaylist(playlistId, u);
  const rows = db.prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id=? ORDER BY position').all(playlistId) as { track_id: number }[];
  const rank = new Map(trackIds.map((id, i) => [id, i]));
  const cited = rows.map((r) => r.track_id).filter((id) => rank.has(id)).sort((a, b) => rank.get(a)! - rank.get(b)!);
  const rest = rows.map((r) => r.track_id).filter((id) => !rank.has(id));
  [...cited, ...rest].forEach((id, i) =>
    db.prepare('UPDATE playlist_tracks SET position=? WHERE playlist_id=? AND track_id=?').run(i, playlistId, id));
}

export function recordBurn(name: string, kind: string, tracks: LibraryTrack[], u: number): void {
  getDb().prepare('INSERT INTO burned_cds (name,kind,track_count,ts,user_id) VALUES (?,?,?,?,?)')
    .run(name, kind, tracks.length, Date.now(), u);
  for (const t of tracks) recordEvent(t.id, t.artist, 'burn', { title: t.title, videoId: t.videoId, thumbnail: t.thumbnail }, u);
}

export function stats(u: number): AppStats {
  const db = getDb();
  const tc = db.prepare('SELECT COUNT(*) c, COALESCE(SUM(duration_s),0) s FROM tracks WHERE deleted_at IS NULL').get() as { c: number; s: number };
  const pc = db.prepare('SELECT COUNT(*) c FROM playlists WHERE user_id=?').get(u) as { c: number };
  const bc = db.prepare('SELECT COUNT(*) c FROM burned_cds WHERE user_id=?').get(u) as { c: number };
  return {
    trackCount: tc.c,
    totalMinutes: Math.round(tc.s / 60),
    playlistCount: pc.c,
    burnedCount: bc.c,
    topArtists: tasteProfile(u, 'artist').slice(0, 8).map((r) => ({ artist: r.value, weight: r.weight })),
    topGenres: tasteProfile(u, 'genre').slice(0, 8).map((r) => ({ genre: r.value, weight: r.weight })),
  };
}

// Statistiche d'ascolto su finestra temporale ("il tuo anno", ma anche la
// settimana): aggrega gli eventi di ascolto veri — complete vale 1, partial
// 0.5; i 'play' sono solo l'avvio e non contano. I minuti sono i played_s
// realmente registrati, non la durata nominale dei brani. Il genere arriva
// dal file in libreria quando l'evento non lo porta (spesso è null).
function listenStatsWindow(u: number, days: number, shiftDays = 0): ListenStats {
  const db = getDb();
  const end = shiftDays > 0 ? Date.now() - shiftDays * 86_400_000 : Date.now();
  const since = days > 0 ? end - days * 86_400_000 : 0;
  const genreOf = new Map<number, string>();
  // Artista → genere di maggioranza nella libreria: gli eventi di musica in
  // streaming (la maggioranza) non hanno track_id né genre — senza questo
  // fallback la sezione 'generi' delle statistiche restava sempre vuota.
  const artistGenreCount = new Map<string, Map<string, number>>();
  for (const r of db.prepare('SELECT id, genre, artist FROM tracks WHERE genre IS NOT NULL').all() as { id: number; genre: string; artist: string | null }[]) {
    if (!r.genre) continue;
    genreOf.set(r.id, r.genre);
    const a = normText(r.artist ?? '');
    if (!a) continue;
    const m = artistGenreCount.get(a) ?? new Map<string, number>();
    m.set(r.genre, (m.get(r.genre) ?? 0) + 1);
    artistGenreCount.set(a, m);
  }
  const artistGenreOf = new Map<string, string>();
  for (const [a, m] of artistGenreCount) {
    let best = ''; let bestN = 0;
    for (const [g, n] of m) if (n > bestN) { best = g; bestN = n; }
    if (best) artistGenreOf.set(a, best);
  }
  const rows = db.prepare(
    `SELECT type, artist, title, video_id, thumbnail, played_s, hour, genre, track_id FROM events
     WHERE user_id=? AND ts>=? AND ts<? AND type IN ('complete','partial','skip','like')`).all(u, since, end + 1) as
    { type: string; artist: string | null; title: string | null; video_id: string | null; thumbnail: string | null; played_s: number | null; hour: number | null; genre: string | null; track_id: number | null }[];

  const out: ListenStats = {
    days, minutes: 0, plays: 0, completes: 0, skips: 0, likes: 0,
    topTracks: [], topArtists: [], topGenres: [], hourHist: new Array(24).fill(0),
    sinceTs: (db.prepare('SELECT MIN(ts) t FROM events WHERE user_id=?').get(u) as { t: number | null }).t ?? null,
  };
  const tracks = new Map<string, { title: string; artist: string; videoId?: string; thumbnail?: string; count: number; sec: number }>();
  const artists = new Map<string, { count: number; sec: number }>();
  const genres = new Map<string, number>();
  for (const r of rows) {
    if (r.type === 'skip') { out.skips++; continue; }
    if (r.type === 'like') { out.likes++; continue; }
    const w = r.type === 'complete' ? 1 : 0.5;
    const sec = r.played_s ?? 0;
    out.plays++;
    if (r.type === 'complete') out.completes++;
    out.minutes += sec / 60;
    if (r.hour != null && r.hour >= 0 && r.hour < 24) out.hourHist[r.hour] += sec / 60;
    const artist = (r.artist ?? '').trim();
    if (!artist) continue;
    const a = artists.get(artist) ?? { count: 0, sec: 0 };
    a.count += w; a.sec += sec;
    artists.set(artist, a);
    const g = r.genre ?? (r.track_id != null ? genreOf.get(r.track_id) : undefined) ?? artistGenreOf.get(normText(artist));
    if (g) genres.set(g, (genres.get(g) ?? 0) + w);
    if (r.title) {
      const k = trackBaseKey(artist, r.title);
      const t = tracks.get(k) ?? { title: r.title, artist, count: 0, sec: 0 };
      t.count += w; t.sec += sec;
      if (!t.videoId && r.video_id) t.videoId = r.video_id;
      if (!t.thumbnail && r.thumbnail) t.thumbnail = r.thumbnail;
      tracks.set(k, t);
    }
  }
  out.topTracks = [...tracks.values()].sort((x, y) => y.count - x.count || y.sec - x.sec).slice(0, 10)
    .map((t) => ({ title: t.title, artist: t.artist, videoId: t.videoId, thumbnail: t.thumbnail, count: Math.round(t.count * 10) / 10, minutes: Math.round(t.sec / 60) }));
  out.topArtists = [...artists.entries()].sort((x, y) => y[1].count - x[1].count || y[1].sec - x[1].sec).slice(0, 8)
    .map(([artist, v]) => ({ artist, count: Math.round(v.count * 10) / 10, minutes: Math.round(v.sec / 60) }));
  out.topGenres = [...genres.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8)
    .map(([genre, count]) => ({ genre, count: Math.round(count * 10) / 10 }));
  out.minutes = Math.round(out.minutes);
  out.hourHist = out.hourHist.map((m) => Math.round(m));
  return out;
}


// Statistiche della finestra richiesta + stessa finestra nel periodo
// precedente (prevMinutes/prevPlays): il "più o meno di prima?" delle
// statistiche. days=0 (da sempre) non ha un precedente confrontabile.
export function listenStatsCompared(u: number, days: number): ListenStats {
  const cur = listenStatsWindow(u, days);
  if (days > 0) {
    const prev = listenStatsWindow(u, days, days);
    cur.prevMinutes = prev.minutes;
    cur.prevPlays = prev.plays;
  }
  return cur;
}

export const listenStats = (u: number, days: number): ListenStats => listenStatsWindow(u, days);
