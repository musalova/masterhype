// Tipi condivisi tra main e renderer + nomi canali IPC.

export interface TrackRef {
  id?: number; // id in libreria (se scaricata)
  videoId: string;
  title: string;
  artist: string;
  album?: string;
  durationS?: number;
  thumbnail?: string;
  source: 'ytmusic' | 'youtube' | 'library';
  filePath?: string;
  verifiedArtist?: boolean; // artista già risolto da catalogo (metadato motore, non UI)
}

export interface LibraryTrack extends TrackRef {
  id: number;
  filePath: string;
  coverPath?: string;
  genre?: string;
  year?: number;
  addedAt: number;
  playCount: number;
  liked: boolean;
  // Renderer remoto: esiste SOLO nella memoria del telefono (eliminato sul PC
  // o mai sincronizzato) — visibile e riproducibile, ma niente azioni lato PC
  phoneOnly?: boolean;
}

export interface SearchResult {
  songs: TrackRef[];
  albums: AlbumRef[];
  artists: ArtistRef[];
  playlists: PlaylistRef[];
  topResult?: TopResult;
  correctedQuery?: string; // "Forse cercavi…"
  // La risposta cruda conteneva item riproducibili ma il parser non ne ha
  // estratto nessuno (layout Innertube cambiato): NON è "nessun risultato" —
  // la UI lo dichiara invece di mostrare una pagina vuota fasulla.
  degraded?: boolean;
}

export interface TopResult {
  kind: 'artist' | 'album' | 'song' | 'playlist';
  id: string; // browseId o videoId
  title: string;
  subtitle: string;
  thumbnail?: string;
  // Solo kind song/album: estratti dal sottotitolo della card
  artist?: string;
  durationS?: number;
}

export interface ArtistPage {
  id: string;
  name: string;
  thumbnail?: string;
  subscribers?: string;
  description?: string;
  topSongs: TrackRef[];
  albums: AlbumRef[];
  singles: AlbumRef[];
  related: ArtistRef[];
  playlists: PlaylistRef[];
  videos: TrackRef[]; // live/video musicali (audio scaricabile lo stesso)
}

export interface PlaylistRef {
  id: string;
  title: string;
  author?: string;
  thumbnail?: string;
}

export interface AlbumRef {
  browseId: string;
  title: string;
  artist: string;
  year?: string;
  thumbnail?: string;
}

export interface ArtistRef {
  browseId: string;
  name: string;
  subscribers?: string;
  thumbnail?: string;
}

export interface Playlist {
  id: number;
  name: string;
  kind: 'cd-audio' | 'cd-mp3' | 'lista';
  createdAt: number;
  tracks?: LibraryTrack[];
}

export interface SuggestedTrack extends TrackRef {
  score: number;
  reason: string;
  sources: string[];
}

export interface TrendItem {
  title: string;
  artist: string;
  rank: number;
  sources: string[];
  niche: boolean;
  videoId?: string;
  thumbnail?: string;
}

export interface DriveInfo {
  id: string;
  name: string;
  driveLetter: string;
  mediaPresent: boolean;
  mediaBlank: boolean;
  mediaType: string;
  /** Stato IMAPI decodificato: blank|appendable|final-session|non-empty-session|finalized|protected|damaged|unsupported|erase-required */
  mediaState?: string;
  freeSectors: number;
  totalSectors: number;
}

export type BurnKind = 'audio' | 'data' | 'erase';

export interface BurnProgress {
  jobId: string;
  phase: 'prepare' | 'write' | 'finalize' | 'erase' | 'done' | 'error';
  percent: number;
  currentTrack?: string;
  trackIndex?: number;
  trackCount?: number;
  message?: string;
  etaS?: number; // secondi residui stimati (cancellazione CD-RW, da IMAPI)
}

export type DownloadStatus = 'queued' | 'downloading' | 'converting' | 'tagging' | 'done' | 'error';

export interface DownloadJob {
  id: string;
  track: TrackRef;
  status: DownloadStatus;
  percent: number;
  error?: string;
  filePath?: string;
  userId?: number; // utente che ha accodato: l'evento "download" alimenta il SUO profilo gusti
  removed?: boolean; // tombstone dell'evento dl:event: il job è stato eliminato (dismiss/clear) → togliere dalla lista
}

export interface MhUser {
  id: number;
  name: string;
  color: string;
  createdAt: number;
}

// Dispositivo remoto pairato: token per device legato a UN profilo (userId
// null = pairato ma in attesa della scelta "Chi sei?"). Il token in chiaro
// non esce mai dal server/DB — qui arriva solo la vista pubblica.
export interface MhDevice {
  id: number;
  name: string;
  userId: number | null;
  createdAt: number;
  lastSeen: number;
}

export interface Settings {
  libraryDir: string;
  audioQuality: '320' | '256' | '192';
  normalizeAudio: boolean;
  trimSilence: boolean;
  burnSpeed: number; // 0 = auto
  country: string; // per charts, es. 'IT'
  lastfmApiKey: string;
  spotifyClientId: string;
  spotifyClientSecret: string;
  spotifyConnected: boolean;
  spotifyRefreshToken: string;
  autoUpdateTools: boolean; // aggiorna yt-dlp da solo quando esce una release nuova
  remoteEnabled: boolean; // server LAN per telefono/tablet
  remoteToken: string;    // codice di pairing (generato automaticamente)
  remotePort: number;     // porta del server LAN
  keepAwake: boolean;     // il PC non va in sospensione mentre il server remoto è attivo
  autostart: boolean;     // avvia con Windows: il server resta raggiungibile dal telefono
  currentUser: number;    // profilo attivo sul PC (i dispositivi remoti scelgono il loro)
  updateUrl: string;      // feed pubblico aggiornamenti (EXE + APK) — '' = nessuno
  autoUpdateApp: boolean; // controlla/scarica da solo le nuove versioni dell'app
}

// Stato dell'auto-aggiornamento dell'app desktop (electron-updater)
export interface AppUpdateState {
  phase: 'idle' | 'disabled' | 'checking' | 'downloading' | 'ready' | 'uptodate' | 'error';
  current: string;   // versione installata
  version?: string;  // versione in arrivo / pronta
  pct?: number;      // progresso download 0..1
  msg?: string;
  notes?: string;
  feed?: string;
}

// Info versione del PC (anche per i telefoni: che app gira e che APK serve)
export interface AppInfo {
  version: string;
  apk?: { versionCode: number; versionName?: string; size?: number };
  feed?: string;
}

export interface AssistantRequest {
  vibe: string; // es. 'energico', 'chill', 'anni90', 'scoperte'
  targetMinutes: number; // 74/80 per audio CD, 0 = mp3
  discoveryPct: number; // 0-100 quota brani nuovi
  prompt?: string; // testo libero: "rock anni 90 per un viaggio con Ligabue, senza Jovanotti"
  seedArtists?: string[]; // "parti da questi artisti"
  excludeArtists?: string[]; // "senza questi"
}

export interface AssistantResult {
  tracks: SuggestedTrack[];
  alternates: SuggestedTrack[]; // ricambi per "sostituisci" sul risultato
  totalMinutes: number;
  explanation: string;
  parsed?: { seeds: string[]; excluded: string[]; extraTags: string[] }; // cosa ha capito dal prompt
}

export interface AppStats {
  trackCount: number;
  totalMinutes: number;
  playlistCount: number;
  burnedCount: number;
  topArtists: { artist: string; weight: number }[];
  topGenres: { genre: string; weight: number }[];
}

// Statistiche d'ascolto su finestra temporale (gusti.ts listenStats):
// aggrega gli eventi complete/partial/skip/like del periodo — i 'play' non
// contano: sono l'inizio, la verità è il completamento (played_s reale).
export interface ListenStats {
  days: number;              // finestra in giorni (0 = da sempre)
  minutes: number;           // minuti davvero ascoltati nel periodo
  plays: number;             // completamenti + parziali
  completes: number;
  skips: number;
  likes: number;
  topTracks: { title: string; artist: string; videoId?: string; thumbnail?: string; count: number; minutes: number }[];
  topArtists: { artist: string; count: number; minutes: number }[];
  topGenres: { genre: string; count: number }[];
  hourHist: number[];        // 24 slot: minuti ascoltati per ora del giorno
  sinceTs: number | null;    // primo evento mai registrato ("con te da…")
  prevMinutes?: number;      // minuti nella finestra precedente equivalente
  prevPlays?: number;        // riproduzioni nella finestra precedente
  partial?: boolean;         // true = aggregata offline dal log del telefono (storia parziale)
}

// ---- Stazioni: raccolte tipo radio per mood/genere/decennio/novità ----
// Click → coda iniziale + radio infinita, senza dover cercare i titoli.

// Testo del brano (LRCLIB): synced = righe LRC con timestamp in secondi
export interface LyricsResult {
  found: boolean;
  synced?: { t: number; text: string }[];
  plain?: string;
}

// Onboarding cold-start: artista proposto al primo avvio di un profilo
export interface OnboardArtist { name: string; thumbnail?: string }

export interface RemoteLike {
  videoId: string; title: string; artist: string; thumbnail?: string; durationS?: number; ts: number;
}

// ---- Telemetria / auto-miglioramento ----

export interface PlayStreamResult {
  url: string;
  videoId: string;   // può differire da quello richiesto se il brano è stato auto-riparato
  healed: boolean;
}

export interface IssueEntry {
  ts: number; kind: string; message?: string;
  artist?: string; title?: string; videoId?: string; query?: string; healed: number;
}

export interface IssueStats {
  byKind: Record<string, number>;
  healed: number;        // brani riparati automaticamente
  bad: number;           // stream difettosi conosciuti
  picks: number;         // scelte di ricerca imparate
  topFailing: { artist: string; title: string; c: number }[];
  recent: IssueEntry[];
  // Campioni della cascata stream per client Innertube (ultimi 7gg, dal campo):
  // okRate basso su un client = quel client sta morendo, non la rete.
  clients?: { client: string; n: number; okRate: number; avgMs: number; devices: string[] }[];
}

export interface StationDef {
  id: string;
  name: string;
  desc: string;
  group: 'per-te' | 'mood' | 'genere' | 'sottogenere' | 'decennio' | 'news';
  query?: string;       // stazioni generiche: risolte con ricerca YT Music
  genre?: string;       // tag Last.fm del tema: seeda il catalogo (top artisti/tracce) oltre la query
  grad: string;         // gradiente tailwind della card
}

export const STATIONS: StationDef[] = [
  // Personalizzate (risolte dal profilo gusti, non da query)
  { id: 'per-te', name: 'La tua stazione', desc: 'I tuoi artisti e i loro affini, in flusso continuo', group: 'per-te', grad: 'from-accent to-accent2' },
  { id: 'preferiti', name: 'I tuoi preferiti', desc: 'Tutto ciò che hai messo tra i preferiti', group: 'per-te', grad: 'from-rose-500 to-pink-700' },
  { id: 'novita-te', name: 'Novità per te', desc: 'Uscite recenti vicine ai tuoi gusti', group: 'per-te', grad: 'from-emerald-500 to-teal-700' },
  { id: 'scoperte', name: 'Scoperte', desc: 'Brani nuovi scelti dal motore dei gusti', group: 'per-te', grad: 'from-amber-400 to-rose-700' },
  // Mood
  { id: 'energia', name: 'Energia', desc: 'Carica massima: rock, edm, pump up', group: 'mood', query: 'workout pump up energetic hits', grad: 'from-orange-500 to-red-700' },
  { id: 'chill', name: 'Chill', desc: 'Acustica, relax e atmosfera', group: 'mood', query: 'chill acoustic relaxing songs', grad: 'from-teal-300 to-emerald-700' },
  { id: 'festa', name: 'Festa', desc: 'Dance e hit da cantare a squarciagola', group: 'mood', query: 'party dance hits', grad: 'from-yellow-400 to-pink-700' },
  { id: 'viaggio', name: 'Viaggio', desc: 'La colonna sonora della strada', group: 'mood', query: 'road trip driving rock classics', grad: 'from-amber-500 to-orange-700' },
  { id: 'romantico', name: 'Romantico', desc: 'Ballad e canzoni d\'amore', group: 'mood', query: 'love songs romantic ballads', grad: 'from-pink-400 to-rose-700' },
  { id: 'sera', name: 'Sera', desc: 'Lounge, jazz e ritmi lenti', group: 'mood', query: 'evening lounge jazz downtempo', grad: 'from-amber-700 to-stone-900' },
  // Generi
  { id: 'italiana', name: 'Italiana', desc: 'Cantautori e pop italiano', group: 'genere', query: 'canzoni italiane belle cantautori', genre: 'italian', grad: 'from-green-500 to-emerald-800' },
  { id: 'rap-it', name: 'Rap italiano', desc: 'La scena rap e trap di casa nostra', group: 'genere', query: 'rap italiano hits', genre: 'italian hip hop', grad: 'from-zinc-500 to-neutral-800' },
  { id: 'rock', name: 'Rock', desc: 'Chitarre, classici e new wave', group: 'genere', query: 'rock classics hits', genre: 'rock', grad: 'from-red-600 to-stone-800' },
  { id: 'dance', name: 'Dance', desc: 'EDM, club e mani al cielo', group: 'genere', query: 'edm dance club hits', genre: 'edm', grad: 'from-pink-500 to-orange-600' },
  { id: 'indie-it', name: 'Indie italiano', desc: 'L\'altra faccia del pop italiano', group: 'genere', query: 'indie italiano', genre: 'italian indie', grad: 'from-lime-500 to-green-800' },
  { id: 'latina', name: 'Latina', desc: 'Reggaeton e ritmi latini', group: 'genere', query: 'latin reggaeton hits', genre: 'latin', grad: 'from-yellow-500 to-orange-700' },
  { id: 'pop', name: 'Pop', desc: 'Le hit pop senza tempo, Italia e mondo', group: 'genere', query: 'pop hits', genre: 'pop', grad: 'from-pink-400 to-rose-600' },
  { id: 'pop-it', name: 'Pop italiano', desc: 'Il pop di casa nostra, classici e nuovi', group: 'genere', query: 'pop italiano hits', genre: 'italian pop', grad: 'from-emerald-400 to-teal-700' },
  { id: 'cantautori', name: 'Cantautori', desc: 'La scuola dei grandi autori italiani', group: 'genere', query: 'cantautori italiani', genre: 'singer-songwriter', grad: 'from-amber-600 to-yellow-800' },
  { id: 'hip-hop', name: 'Hip hop', desc: 'Dalle origini ai giganti di oggi', group: 'genere', query: 'hip hop hits', genre: 'hip hop', grad: 'from-neutral-500 to-zinc-800' },
  { id: 'rnb', name: 'R&B', desc: 'Voci e groove morbidi', group: 'genere', query: 'rnb r&b hits', genre: 'rnb', grad: 'from-purple-500 to-violet-800' },
  { id: 'soul', name: 'Soul', desc: 'Motown, gospel e cuore', group: 'genere', query: 'soul hits motown', genre: 'soul', grad: 'from-orange-500 to-red-700' },
  { id: 'funk', name: 'Funk', desc: 'Bassline e groove senza freni', group: 'genere', query: 'funk hits', genre: 'funk', grad: 'from-fuchsia-500 to-purple-700' },
  { id: 'metal', name: 'Metal', desc: 'Heavy, thrash e potenza', group: 'genere', query: 'metal heavy metal hits', genre: 'metal', grad: 'from-stone-600 to-neutral-900' },
  { id: 'punk', name: 'Punk', desc: 'Tre accordi e tanta rabbia', group: 'genere', query: 'punk rock hits', genre: 'punk', grad: 'from-rose-600 to-red-800' },
  { id: 'alternative', name: 'Alternative', desc: 'Fuori dal mainstream, dentro il cuore', group: 'genere', query: 'alternative rock hits', genre: 'alternative', grad: 'from-teal-600 to-cyan-800' },
  { id: 'jazz', name: 'Jazz', desc: 'Standard, swing e improvvisazione', group: 'genere', query: 'jazz classics standards', genre: 'jazz', grad: 'from-blue-600 to-indigo-800' },
  { id: 'blues', name: 'Blues', desc: 'Dodici battute e l\'anima', group: 'genere', query: 'blues classics', genre: 'blues', grad: 'from-indigo-700 to-slate-900' },
  { id: 'folk', name: 'Folk', desc: 'Chitarre acustiche e radici', group: 'genere', query: 'folk songs acoustic', genre: 'folk', grad: 'from-amber-500 to-orange-700' },
  { id: 'country', name: 'Country', desc: 'Storie da Nashville e oltre', group: 'genere', query: 'country hits', genre: 'country', grad: 'from-yellow-600 to-amber-800' },
  { id: 'reggae', name: 'Reggae', desc: 'Giamaica e dintorni', group: 'genere', query: 'reggae hits', genre: 'reggae', grad: 'from-green-600 to-lime-800' },
  { id: 'classica', name: 'Classica', desc: 'I grandi capolavori orchestrali', group: 'genere', query: 'classical music masterpieces', genre: 'classical', grad: 'from-slate-500 to-stone-700' },
  { id: 'techno', name: 'Techno', desc: 'Il battito delle quattro del mattino', group: 'genere', query: 'techno hits', genre: 'techno', grad: 'from-cyan-600 to-blue-800' },
  { id: 'house', name: 'House', desc: 'Chicago, ibiza e piano roll', group: 'genere', query: 'house music hits', genre: 'house', grad: 'from-violet-500 to-fuchsia-700' },
  { id: 'soundtrack', name: 'Colonne sonore', desc: 'Le musiche dei film che ami', group: 'genere', query: 'movie soundtrack hits', genre: 'soundtrack', grad: 'from-sky-500 to-blue-700' },
  { id: 'indie', name: 'Indie internazionale', desc: 'Chitarre e synth fuori dal coro', group: 'genere', query: 'indie rock hits', genre: 'indie', grad: 'from-teal-500 to-cyan-800' },
  { id: 'reggaeton', name: 'Reggaeton', desc: 'Il dembow che non si ferma', group: 'genere', query: 'reggaeton hits', genre: 'reggaeton', grad: 'from-orange-500 to-red-700' },
  { id: 'elettronica', name: 'Elettronica', desc: 'Synth, drum machine e produzione', group: 'genere', query: 'electronic music hits', genre: 'electronic', grad: 'from-indigo-500 to-violet-800' },
  // Sottogeneri
  { id: 'trap-it', name: 'Trap italiana', desc: 'La nuova scuola italiana', group: 'sottogenere', query: 'trap italiano', genre: 'italian trap', grad: 'from-neutral-600 to-stone-800' },
  { id: 'trap', name: 'Trap', desc: '808 e hi-hat dal mondo', group: 'sottogenere', query: 'trap hits', genre: 'trap', grad: 'from-zinc-600 to-neutral-900' },
  { id: 'drill', name: 'Drill', desc: 'La scena più dura del momento', group: 'sottogenere', query: 'drill rap hits', genre: 'drill', grad: 'from-gray-600 to-zinc-900' },
  { id: 'hard-rock', name: 'Hard rock', desc: 'Riff pesanti e assoli', group: 'sottogenere', query: 'hard rock hits', genre: 'hard rock', grad: 'from-red-700 to-stone-900' },
  { id: 'grunge', name: 'Grunge', desc: 'Seattle e dintorni, anni \'90 veri', group: 'sottogenere', query: 'grunge hits', genre: 'grunge', grad: 'from-emerald-700 to-stone-800' },
  { id: 'new-wave', name: 'New wave', desc: 'Synth e oscurità anni \'80', group: 'sottogenere', query: 'new wave hits 80s', genre: 'new wave', grad: 'from-purple-600 to-indigo-800' },
  { id: 'pop-punk', name: 'Pop punk', desc: 'Melodie veloci e chitarre distorte', group: 'sottogenere', query: 'pop punk hits', genre: 'pop punk', grad: 'from-orange-500 to-rose-700' },
  { id: 'emo', name: 'Emo', desc: 'Cuori infranti in distorsione', group: 'sottogenere', query: 'emo hits', genre: 'emo', grad: 'from-fuchsia-600 to-purple-900' },
  { id: 'disco', name: 'Disco', desc: 'Pista da ballo anni \'70-\'80', group: 'sottogenere', query: 'disco hits', genre: 'disco', grad: 'from-yellow-400 to-pink-600' },
  { id: 'synthwave', name: 'Synthwave', desc: 'Notte al neon e motori', group: 'sottogenere', query: 'synthwave retrowave', genre: 'synthwave', grad: 'from-violet-600 to-fuchsia-800' },
  { id: 'lofi', name: 'Lo-fi', desc: 'Beat rilassati per studio e notte', group: 'sottogenere', query: 'lofi beats chill', genre: 'lo-fi', grad: 'from-teal-400 to-emerald-700' },
  { id: 'dnb', name: 'Drum & bass', desc: 'Bassline a 174 bpm', group: 'sottogenere', query: 'drum and bass dnb', genre: 'drum and bass', grad: 'from-lime-600 to-green-900' },
  { id: 'bossa', name: 'Bossa nova', desc: 'Rio, samba e raffinatezza', group: 'sottogenere', query: 'bossa nova classics', genre: 'bossa nova', grad: 'from-amber-400 to-emerald-700' },
  { id: 'kpop', name: 'K-pop', desc: 'La macchina pop coreana', group: 'sottogenere', query: 'k-pop hits', genre: 'k-pop', grad: 'from-pink-500 to-violet-700' },
  { id: 'afrobeat', name: 'Afrobeats', desc: 'Lagos, Accra e il ritmo che sale', group: 'sottogenere', query: 'afrobeats hits', genre: 'afrobeats', grad: 'from-orange-600 to-amber-800' },
  { id: 'neomelodica', name: 'Neomelodica', desc: 'Le canzoni di Napoli e del sud', group: 'sottogenere', query: 'neomelodica napoletana', genre: 'neomelodica', grad: 'from-cyan-500 to-teal-800' },
  { id: 'britpop', name: 'Britpop', desc: 'Oasis, Blur e la scena inglese', group: 'sottogenere', query: 'britpop hits', genre: 'britpop', grad: 'from-blue-500 to-indigo-700' },
  { id: 'post-punk', name: 'Post-punk', desc: 'Oscurità e bassi in primo piano', group: 'sottogenere', query: 'post-punk hits', genre: 'post-punk', grad: 'from-slate-600 to-zinc-900' },
  { id: 'prog', name: 'Progressive rock', desc: 'Suite, concept e tecnica', group: 'sottogenere', query: 'progressive rock classics', genre: 'progressive rock', grad: 'from-purple-500 to-violet-800' },
  { id: 'ska', name: 'Ska', desc: 'Controtempo giamaicano e ottoni', group: 'sottogenere', query: 'ska hits', genre: 'ska', grad: 'from-yellow-500 to-green-700' },
  { id: 'swing', name: 'Swing & crooner', desc: 'Sinatra, big band e standards', group: 'sottogenere', query: 'swing jazz crooner classics', genre: 'swing', grad: 'from-amber-500 to-yellow-700' },
  { id: 'eurodance', name: 'Eurodance', desc: 'La dance italiana che conquistò il mondo', group: 'sottogenere', query: 'eurodance hits 90s', genre: 'eurodance', grad: 'from-fuchsia-500 to-purple-700' },
  { id: 'trance', name: 'Trance', desc: 'Build-up infiniti e melodie epiche', group: 'sottogenere', query: 'trance hits classics', genre: 'trance', grad: 'from-cyan-400 to-blue-700' },
  { id: 'deep-house', name: 'Deep house', desc: 'Groove profondi da after hours', group: 'sottogenere', query: 'deep house hits', genre: 'deep house', grad: 'from-violet-600 to-purple-900' },
  { id: 'salsa', name: 'Salsa', desc: 'Cuba, Porto Rico e la pista caliente', group: 'sottogenere', query: 'salsa hits classics', genre: 'salsa', grad: 'from-red-500 to-orange-700' },
  { id: 'ambient', name: 'Ambient', desc: 'Paesaggi sonori senza tempo', group: 'sottogenere', query: 'ambient music', genre: 'ambient', grad: 'from-sky-400 to-cyan-700' },
  // Decenni
  { id: 'anni60', name: 'Anni \'60', desc: 'Beat, motivi e la rivoluzione pop', group: 'decennio', query: 'anni 60 hits 60s classics', grad: 'from-orange-500 to-amber-700' },
  { id: 'anni70', name: 'Anni \'70', desc: 'I classici che non muoiono mai', group: 'decennio', query: 'anni 70 hits 70s classics', grad: 'from-amber-600 to-yellow-800' },
  { id: 'anni80', name: 'Anni \'80', desc: 'Synth, pop e spalline', group: 'decennio', query: 'anni 80 hits 80s', grad: 'from-pink-500 to-rose-800' },
  { id: 'anni90', name: 'Anni \'90', desc: 'Eurodance e pop della decade', group: 'decennio', query: 'anni 90 dance hits 90s', grad: 'from-teal-500 to-green-800' },
  { id: 'anni2000', name: 'Anni 2000', desc: 'Le hit del nuovo millennio', group: 'decennio', query: 'hits anni 2000 2000s', grad: 'from-slate-400 to-teal-800' },
  { id: 'anni2010', name: 'Anni 2010', desc: 'Il decennio dello streaming', group: 'decennio', query: '2010s hits', grad: 'from-slate-500 to-gray-800' },
  // News
  { id: 'classifiche', name: 'In classifica ora', desc: 'Le hit del momento in Italia', group: 'news', grad: 'from-accent2 to-accent' },
];

// Estensioni audio importabili in libreria: UNICA lista condivisa tra il gate
// di upload remoto (safeUploadName) e l'import (downloader.importFiles) — ciò
// che si può caricare si deve anche poter importare, altrimenti un file
// accettato all'upload viene scartato in silenzio dopo il trasferimento.
export const AUDIO_EXTS = ['.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.opus', '.webm', '.wma'] as const;

// ---- Canali IPC ----
export const IPC = {
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  settingsEvent: 'settings:event', // broadcast live PC↔telefono a ogni settings.set
  search: 'yt:search',
  searchSuggest: 'yt:searchSuggest',
  streamUrl: 'yt:streamUrl',
  playStream: 'yt:playStream',
  videoUrl: 'yt:videoUrl',
  loudness: 'yt:loudness',
  searchPick: 'yt:searchPick',
  lyrics: 'yt:lyrics',
  upNext: 'yt:upNext',
  charts: 'yt:charts',
  albumTracks: 'yt:albumTracks',
  artistTop: 'yt:artistTop',
  artistPage: 'yt:artistPage',
  playlistTracks: 'yt:playlistTracks',
  downloadEnqueue: 'dl:enqueue',
  downloadList: 'dl:list',
  downloadEvent: 'dl:event',
  downloadRetry: 'dl:retry',
  downloadDismiss: 'dl:dismiss',
  downloadClear: 'dl:clear',
  libraryList: 'lib:list',
  libraryRemove: 'lib:remove',
  libraryRestore: 'lib:restore',
  libraryStats: 'lib:stats',
  libraryListenStats: 'lib:listen-stats',
  libraryLike: 'lib:like',
  libraryPlay: 'lib:play',
  librarySkip: 'lib:skip',
  libraryImport: 'lib:import',
  libraryRecent: 'lib:recent',
  libraryChanged: 'lib:changed', // broadcast: un dispositivo ha modificato la libreria → l'altro ricarica
  libraryLikeRemote: 'lib:likeRemote',
  libraryRemoteLikes: 'lib:remoteLikes',
  libraryRemoteEvent: 'lib:remoteEvent',
  libraryTaste: 'lib:taste',
  libraryTasteReset: 'lib:tasteReset',
  libraryListen: 'lib:listen',        // completamento ascolto (motore gusti v2)
  libraryTasteSeed: 'lib:tasteSeed',  // onboarding: semina il profilo con artisti scelti
  libraryNegative: 'lib:negative',    // brani da non riproporre (skip/hide > play): il telefono li cacha per le scalette offline
  libraryAffinity: 'lib:affinity',    // saldi brano decaduti [baseKey, score][]: il telefono ordina preferiti/top come il PC anche offline
  libraryCooc: 'lib:cooc',          // coppie co-ascolto [a,b,n][]: la stazione offline espande con la storia reale
  libraryContextGrid: 'lib:ctxgrid', // griglia oraria grezza [artist,hour,we,n][]: contesto applicato all'ora di lettura
  libraryCover: 'lib:cover',          // copertina come data: URI (MediaImage.src non accetta media://)
  recOnboard: 'rec:onboard',          // artisti proposti per l'onboarding
  uxTrack: 'ux:track',                // uso funzioni (solo locale)
  playlistList: 'pl:list',
  playlistCreate: 'pl:create',
  playlistDelete: 'pl:delete',
  playlistRename: 'pl:rename',
  playlistAdd: 'pl:add',
  playlistRemove: 'pl:remove',
  playlistMove: 'pl:move',
  playlistReorder: 'pl:reorder',      // convergenza ordine post-drain (telefono vince)
  playlistExport: 'pl:export',
  recommend: 'rec:suggest',
  assistant: 'rec:assistant',
  station: 'rec:station',
  stationNext: 'rec:next',          // continuazione radio con contesto stazione
  radio: 'rec:radio',
  autoplaylist: 'rec:autoplaylist',
  trends: 'trends:get',
  trendsRefresh: 'trends:refresh',
  burnDrives: 'burn:drives',
  burnStart: 'burn:start',
  burnErase: 'burn:erase',
  burnEject: 'burn:eject',
  burnEvent: 'burn:event',
  spotifyAuth: 'spotify:auth',
  spotifyStatus: 'spotify:status',
  spotifyImport: 'spotify:importTaste',
  testLastfm: 'lastfm:test',
  openFolder: 'sys:openFolder',
  pickFolder: 'sys:pickFolder',
  mediaKey: 'player:mediaKey',
  playerState: 'player:state',
  issuesStats: 'diag:stats',
  issuesClear: 'diag:clear',
  issuesExport: 'diag:export',
  issuesReport: 'diag:report',
  backupExport: 'backup:export',
  backupImport: 'backup:import',
  backupData: 'backup:data',          // backup come JSON (il telefono lo salva in locale)
  issuesReportText: 'diag:reportText', // report diagnostica come testo (idem)
  streamStats: 'diag:streamStats',   // batch di campioni cascata dal campo {client,ms,ok,device}
  remoteInfo: 'remote:info',
  pairingOpen: 'pairing:open',     // apre la finestra "Accoppia telefono" (~90s)
  pairingStatus: 'pairing:status', // ms residui della finestra
  pairingUsed: 'pairing:used',     // broadcast: un device ha completato /pair
  pairingCode: 'pairing:code',     // mint codice monouso per il QR (admin-only)
  prefsGet: 'remote:prefs:get',
  prefsSet: 'remote:prefs:set',
  prefsEvent: 'remote:prefs:event', // broadcast live PC↔telefono a ogni set
  // ---- Profili utente ----
  usersList: 'users:list',
  usersCreate: 'users:create',
  usersRename: 'users:rename',
  usersRemove: 'users:remove',
  usersCurrent: 'users:current',
  usersSetCurrent: 'users:setCurrent',
  // ---- Dispositivi remoti (token per device → profilo) ----
  // list/revoke/setUser = gestione dal PC (admin-only da remoto);
  // register/claim/whoami = bootstrap del device, gestiti dentro remote.ts.
  deviceList: 'device:list',
  deviceRevoke: 'device:revoke',
  deviceRevokeAll: 'device:revokeAll', // scollega TUTTI i device (admin)
  deviceSetUser: 'device:setUser',     // args (deviceId, userId|null)
  deviceRegister: 'device:register',   // admin → mint di un token dispositivo
  deviceClaim: 'device:claim',         // lega QUESTO device al profilo scelto
  deviceWhoami: 'device:whoami',       // {admin, user} del token corrente
  // ---- Versione / aggiornamenti app ----
  appInfo: 'app:info',                 // versione PC + APK servito ai telefoni
  appUpdateStatus: 'app:updStatus',
  appUpdateCheck: 'app:updCheck',
  appUpdateInstall: 'app:updInstall',  // desktop-only (riavvia il PC-server)
  appUpdateEvent: 'app:updEvent',      // broadcast stato download/pronto
  // ---- Playlist con brani non ancora in libreria ----
  playlistAddRef: 'pl:addRef',         // aggiunge un TrackRef: se manca lo scarica e lo aggiunge al 'done'
} as const;
