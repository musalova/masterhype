// GUSTI — unica fonte di verità per normalizzatori, chiavi brano e pesi dei
// segnali. Importato sia dal main (engine/library/recommend) sia dal renderer
// (localData/offlineRec): la parità PC↔telefono è strutturale, non un test
// manuale. Chi modifica un comportamento lo cambia QUI, una volta sola.

// Forma canonica per confronti su artisti/titoli: lowercase, senza diacritici
// ("Måneskin" = "maneskin"), solo a-z0-9 e spazi ("AC/DC" = "acdc").
// MAI usarla come argomento delle API esterne: "acdc" fallisce i lookup —
// la forma norm serve solo a chiavi e confronti interni.
export const normText = (s: string): string => (s ?? '').toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '') // combining diacritics U+0300-U+036F
  .replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

// Genere/tag: separatori e punteggiatura diventano SPAZI, non spariscono
// ("hip-hop" ID3 = "hip hop" Last.fm, "R&B" = "r b").
export const normTag = (s: string): string => (s ?? '').toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

// Chiave esatta brano — dedup candidati/coda: stessa canzone anche se il
// videoId cambia (topic channel, re-upload con stesso titolo).
export const trackKey = (artist: string, title: string): string =>
  `${normText(artist)}|${normText(title)}`;

// Titolo "base" per filtri gusto: "(feat. X)", "[Live]", "- Remaster 2011"
// non devono produrre una chiave diversa per lo stesso brano — uno skip su
// "Song" copre anche "Song (Remastered)" e "Song - Live".
export const baseTitleOf = (t: string): string => normText(
  (t ?? '')
    .replace(/\s*[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s+-\s+(?:remaster(?:ed)?|live|remix|acoustic|deluxe|mono|stereo|radio edit|single version|edit|version)\b.*$/i, ' '));

// Chiave fuzzy per i filtri gusto (brani skippati/nascosti, blocchi artista).
export const trackBaseKey = (artist: string, title: string): string =>
  `${normText(artist)}|${baseTitleOf(title)}`;

// Segnale esplicito → peso sul profilo gusti (taste_profile.weight).
// Usata da recordEvent (PC) e localTaste (telefono). 'hide' = dislike
// deliberato: pesa più di uno skip, meno di un unlike esplicito.
export const SIGNAL_WEIGHT: Record<string, number> = {
  like: 3, download: 2.5, burn: 2, play: 1, skip: -1, hide: -2, unlike: -3,
};
export const signalWeight = (type: string): number => SIGNAL_WEIGHT[type] ?? 0;

// Artista scelto in onboarding (lib:tasteSeed): pesa come 2 like. Stessa
// costante su PC (engine.seedTaste) e telefono (localData.localTaste) —
// un seed fatto a PC spento deve influenzare i gusti locali come quelli
// arrivati via drain.
export const SEED_WEIGHT = 6;

// Completamento ascolto → peso gusto. Stessa regola su PC e telefono:
// ≥85% della durata (o ≥4 min senza durata nota) = ascolto completo (+1.2,
// come un mezzo like); ≥25% E ≥30s = parziale (evento registrato, gusto 0);
// sotto = troppo poco per contare.
export const LISTEN_COMPLETE_WEIGHT = 1.2;
export const LISTEN_MIN_S = 30;
export const listenClass = (playedS: number, durationS?: number): 'complete' | 'partial' | null => {
  const dur = durationS && durationS > 0 ? durationS : undefined;
  const ratio = dur ? playedS / dur : (playedS >= 240 ? 1 : 0);
  if (ratio >= 0.85 || playedS >= 240) return 'complete';
  if (ratio >= 0.25 && playedS >= LISTEN_MIN_S) return 'partial';
  return null;
};
export const listenTasteWeight = (playedS: number, durationS?: number): number =>
  listenClass(playedS, durationS) === 'complete' ? LISTEN_COMPLETE_WEIGHT : 0;

// Il segnale sull'artista gocciola su tag Last.fm / genere ID3 al 35%.
export const TAG_SPILL = 0.35;

// ---- Decadimento temporale — UNICA formula, condivisa PC↔telefono ----
// Il peso memorizzato è sempre "a updatedAt": chi scrive decade prima il
// residuo POI somma il delta (bumpTaste sul PC, fold dei segnali sul
// telefono); chi legge porta a "ora". I positivi svaniscono in ~45gg
// (half-life), i negativi in ~90gg (un blocco resta affidabile a lungo ma
// si estingue da solo). Senza il telefono ereditava pesi CONGELATI:
// blocchi eterni e gusti che non invecchiavano mai a PC spento.
export const HALF_LIFE_POS_DAYS = 45;
export const HALF_LIFE_NEG_DAYS = 90;
export const decayedWeight = (w: number, updatedAt: number, now = Date.now()): number => {
  const days = Math.max(0, (now - updatedAt) / 86_400_000);
  return w * Math.pow(0.5, days / (w >= 0 ? HALF_LIFE_POS_DAYS : HALF_LIFE_NEG_DAYS));
};

// Replay ESATTO della semantica bumpTaste del PC su una serie di segnali
// ordinati nel tempo: si parte da (w0 ancora t0) — la riga della cache PC o
// zero — e per ogni segnale si decade il residuo fino al suo ts POI si somma
// il delta. Uscita: peso decaduto a `now`, identico a ciò che leggerebbe il
// PC se gli stessi segnali fossero passati da bumpTaste. I segnali più
// vecchi dell'ancora (accodati prima dello snapshot ma non ancora drenati)
// non ri-decadono all'indietro: decayedWeight clampa a 0 giorni.
export interface TasteSignal { ts: number; delta: number }
export const foldTasteSignals = (w0: number, t0: number, signals: TasteSignal[], now = Date.now()): number => {
  let w = w0, t = t0;
  for (const s of [...signals].sort((a, b) => a.ts - b.ts)) {
    w = decayedWeight(w, t, s.ts) + s.delta;
    t = Math.max(t, s.ts);
  }
  return decayedWeight(w, t, now);
};

// ---- Affinità per brano: tabella pesi + half-life, unica fonte ----
// Sul PC (engine.trackAffinity) la legge la tabella events; sul telefono il
// log dei segnali accodati — stessa mappa, stesso decadimento, stessa chiave.
// Chiave: titolo BASE (trackBaseKey) — un like su "Song (Remastered)" è amore
// per "Song": prima il PC indicizzava sulla chiave esatta e l'affinità si
// spezzava tra versioni dello stesso brano (remaster/live/edit).
export const AFFINITY_WEIGHT: Record<string, number> = {
  play: 0.6, complete: 1.4, partial: 0.2, like: 3, skip: -1.5, hide: -3, unlike: -3, burn: 1.5, download: 1,
};
export const AFFINITY_HALF_LIFE_DAYS = 40;
// Saldo decaduto di una serie di eventi (type, ts) per lo stesso brano.
export const affinityOf = (evs: { type: string; ts: number }[], now = Date.now()): number => {
  let s = 0;
  for (const e of evs) {
    const w = AFFINITY_WEIGHT[e.type];
    if (!w) continue;
    s += w * Math.pow(0.5, Math.max(0, (now - e.ts) / 86_400_000) / AFFINITY_HALF_LIFE_DAYS);
  }
  return s;
};

// ---- Soppressione brani ("negativeTracks"): conteggio DECADUTO, unica regola ----
// Prima versione: conteggi interi su TUTTA la storia — due skip di un anno fa
// tenevano il brano sepolto per sempre anche a gusti cambiati, e la soglia non
// scattava mai comunque (ogni skip era inseparabile dal suo play). Ora ogni
// skip/hide/play pesa 1 alla nascita e decade con half-life 90gg — la stessa
// dei pesi gusto negativi: la memoria del rifiuto è lunga ma non eterna.
// Verdetto: il brano è sepolto se il peso skip supera una soglia minima
// (un solo skip fresco = 1.0 NON basta: è rumore) E supera il peso dei play.
// Conseguenze volute:
//   · 2 skip freschi (2.0) seppelliscono ~37gg; 3 skip ~90gg; 5 skip ~7 mesi —
//     la pena scala con l'evidenza e il perdono arriva da solo col tempo;
//   · riascoltare il brano accumula peso play che controbilancia: il perdono
//     arriva anche per contro-prova, non solo per attesa;
//   · skip e play decadono allo STESSO ritmo: il rapporto è stabile nel tempo,
//     il perdono temporale viene dalla soglia assoluta, non dalla ratio.
export const NEG_HALF_LIFE_DAYS = 90;
export const NEG_SKIP_FLOOR = 1.5;
export const negUnitWeight = (ts: number, now = Date.now()): number =>
  Math.pow(0.5, Math.max(0, (now - ts) / 86_400_000) / NEG_HALF_LIFE_DAYS);
export const negBuried = (sk: number, pl: number): boolean => sk >= NEG_SKIP_FLOOR && sk > pl;

// Macchina a stati (w,t) del conteggio decaduto — gemella di foldTasteSignals
// ma con half-life unica e delta unitario: serve alla compattazione locale
// (localAgg) per piegare una fetta di eventi e riprendere dopo con il
// risultato IDENTICO del fold unico. Eventi fuori ordine non ri-decadono
// all'indietro (clamp a 0 giorni, come foldTasteSignals).
export interface NegCount { w: number; t: number }
export const negCountStep = (c: NegCount, ts: number): void => {
  c.w = c.w * Math.pow(0.5, Math.max(0, (ts - c.t) / 86_400_000) / NEG_HALF_LIFE_DAYS) + 1;
  c.t = Math.max(c.t, ts);
};
export const negCountAt = (c: NegCount, now = Date.now()): number =>
  c.w * Math.pow(0.5, Math.max(0, (now - c.t) / 86_400_000) / NEG_HALF_LIFE_DAYS);

// ---- Annullamento play→skip: la stessa regola su PC e telefono ----
// Il renderer registra SEMPRE il play all'avvio e, se si salta entro 30s,
// anche lo skip. Senza annullamento il saldo dei due pesi (+1/−1) era ZERO:
// lo skip non era un segnale ma il nulla — e "negativeTracks" (skip > play)
// non poteva MAI scattare, perché ogni skip era inseparabile dal suo play.
// Regola: uno skip/hide annulla il play dello stesso brano nella finestra
// [skip−300s, skip]. Il renderer registra lo skip quando il brano viene
// abbandonato prima della metà — su una canzone di 3-5 minuti vuol dire
// fino a ~150s dall'avvio, più margini di latenza/coda: 300s copre il caso
// reale senza falsi accoppiamenti (la ricerca prende comunque il play più
// RECENTE della stessa traccia, quindi un play completo più vecchio non è
// mai il candidato). Così il saldo netto è il peso dello skip (−1), come da
// tabella, e il conteggio skip-vs-play riflette la realtà: saltare sempre
// lo stesso brano lo sopprime.
export const SKIP_ANNUL_WINDOW_MS = 300_000;

export interface AnnulableEvent {
  type?: string; ts?: number; videoId?: string; trackId?: number | null;
  artist?: string; title?: string;
}
// Chiave di accoppiamento play↔skip: videoId se c'è, poi id libreria, poi
// artista|titolo normalizzato (stesso brano anche se il videoId cambia).
const annulKey = (e: AnnulableEvent): string =>
  (e.videoId ? `v:${e.videoId}` : e.trackId != null && e.trackId > 0 ? `t:${e.trackId}` : '')
  || (e.artist != null && e.title != null ? `k:${trackBaseKey(e.artist, e.title)}` : '');

// Filtra una lista di eventi (ordinata per ts) togliendo i play annullati
// dagli skip/hide successivi entro finestra. Stesso brano = stessa chiave
// di accoppiamento. Uno skip annulla UN solo play (il più recente libero).
export const annulPlaysForSkips = <T extends AnnulableEvent>(events: T[]): T[] => {
  const out = events.map((e) => ({ e, dead: false }));
  // play in attesa per chiave: indice in out, dal più vecchio
  const open = new Map<string, number[]>();
  const keys = out.map(({ e }) => {
    const k = annulKey(e);
    // Fallback incrociato: un play per videoId può essere annullato da uno
    // skip per artista|titolo (o viceversa) — si indicizzano entrambe.
    const alt = e.artist != null && e.title != null ? `k:${trackBaseKey(e.artist, e.title)}` : '';
    return [k, alt].filter((x, i, arr) => x && arr.indexOf(x) === i);
  });
  const ordered = out.map((x, i) => ({ x, i })).sort((a, b) => (a.x.e.ts ?? 0) - (b.x.e.ts ?? 0));
  for (const { x, i } of ordered) {
    const e = x.e;
    if (e.type === 'play') {
      for (const k of keys[i]) {
        const l = open.get(k) ?? [];
        l.push(i); open.set(k, l);
      }
      continue;
    }
    if (e.type !== 'skip' && e.type !== 'hide') continue;
    const t = e.ts ?? 0;
    // Candidati: le chiavi dello skip, il play libero più recente in finestra
    let best = -1;
    for (const k of keys[i]) {
      const l = open.get(k);
      if (!l?.length) continue;
      const top = l[l.length - 1];
      const pts = out[top].e.ts ?? 0;
      if (pts <= t && t - pts <= SKIP_ANNUL_WINDOW_MS && (best < 0 || pts > (out[best].e.ts ?? 0))) best = top;
    }
    if (best >= 0) {
      out[best].dead = true;
      for (const k of keys[best]) {
        const l = (open.get(k) ?? []).filter((x) => x !== best);
        if (l.length) open.set(k, l); else open.delete(k);
      }
    }
  }
  return out.filter((x) => !x.dead).map((x) => x.e);
};

// Soglia "artista bloccato" nelle scalette: UNO skip (-1) non basta a bandirlo —
// serve un segnale più deciso (hide -2, unlike -3) o più segnali negativi che si
// sommano nel tempo. Col decadimento (~90gg per i negativi) il blocco si estingue
// da solo. Usata da recommend.ts (PC) e offlineRec.ts (telefono): stessa soglia.
export const artistWeightBlocked = (w: number): boolean => w < -1;

// "Il nome `base` è contenuto in `candidate` a PAROLE INTERE": ogni parola di
// `base` dev'essere una parola del candidato — "jovanotti" copre "jovanotti
// feat. x" e "lorenzo jovanotti cherubini", ma "nas" NON copre "anastacia" o
// "jonas brothers", "sanremo" non copre "r.e.m." ("rem") e "max pezzali" non
// copre "max" (direzione unica: il nome contenuto, non il contrario).
export const artistNameContained = (base: string, candidate: string): boolean => {
  const a = normText(candidate), b = normText(base);
  if (!a || !b) return false;
  if (a === b) return true;
  const words = new Set(a.split(' '));
  return b.split(' ').every((w) => words.has(w));
};

// Match del BLOCCO gusti: come artistNameContained ma i nomi bloccanti di <3
// caratteri non bastano (un blocco su 1-2 lettere è prova troppo debole).
export const artistBlockedMatch = (blocked: string, candidate: string): boolean =>
  normText(blocked).length >= 3 && artistNameContained(blocked, candidate);

// ---- Pulizia titoli da upload YouTube ----
// "(Official Video)", "[Lyrics]", " - 4K", " | Official Audio" e il prefisso
// "Artista - " quando l'artista è già noto: packaging da upload, non titolo.
// Pulire QUI (fonte unica PC↔telefono) = titolo pulito in display, nomi file,
// tag MP3 e CD-Text senza toccare nessun consumatore. Le chiavi NON la usano:
// trackKey/baseTitleOf normalizzano da soli — la pulizia è solo estetica.
const TITLE_NOISE_WORDS = new Set([
  'official', 'ufficiale', 'music', 'lyrics', 'lyric', 'lyrical', 'video', 'audio',
  'visualizer', 'visualiser', 'videoclip', 'clip', 'hd', 'hq', 'uhd', '4k', '8k', 'mv', 'm', 'v', 'vevo',
  'color', 'colour', 'coded', 'eng', 'sub', 'subs', 'subbed', 'subtitle', 'subtitles',
  'espanol', 'español', 'esp', 'ita', 'italiano', 'testo', 'traduzione', 'fanmade', 'fan', 'made',
  'original', 'motion', 'picture', 'soundtrack', 'ost', 'from', 'the', 'of', 'version',
  'edit', 'explicit', 'clean', 'dirty', 'censored', 'full', 'song', 'track', 'single',
  'ep', 'prod', 'prod.', 'with', 'lyricvideo', 'audiovideo',
]);
// Un gruppo (...) / [...] si elimina SOLO se OGNI parola interna è rumore:
// "(Official Video)" sparisce, "(feat. X)"/"(Remastered 2011)"/"(Live)" restano.
const noiseOnly = (s: string): boolean => {
  const toks = s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  return toks.length > 0 && toks.every((t) => TITLE_NOISE_WORDS.has(t));
};
export const cleanTitle = (title: string, artist?: string): string => {
  let t = (title ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return t;
  // "Artista - Titolo" con artista già noto → solo il titolo ("Sally" non "Vasco Rossi - Sally")
  if (artist) {
    const m = /^(.{1,60}?)\s*[-–—]\s+(.+)$/.exec(t);
    if (m && normText(m[1]) === normText(artist)) t = m[2].trim();
  }
  // Parentesi/quadre interamente rumore-video → via; quelle informative restano intatte
  t = t.replace(/[([]\s*([^()[\]]*)\s*[)\]]/g, (m, inner) => (noiseOnly(String(inner)) ? ' ' : m));
  // Coda "- Official Video" / "| Lyrics" / "- 4K" (anche ripetuta) — un token
  // non-rumore nel gruppo coda salva tutto ("Song - Live" non si tocca).
  let prev: string;
  do {
    prev = t;
    // ATTENZIONE: qui la coda deve restare un'UNICA classe di caratteri —
    // `(?:[\w.]+[\s,/]*)+` era backtracking catastrofico: un titolo YT con
    // una lunga sequenza di token (emoji/unicode in coda) congelava il main
    // per minuti (ricerche e stazioni appese senza errori).
    t = t.replace(/\s*[-–—|]\s*([\w.,\s/]+)$/, (m, tail) =>
      noiseOnly(String(tail)) ? '' : m);
    t = t.replace(/\s{2,}/g, ' ').trim();
  } while (t !== prev && t.length > 0);
  return t || (title ?? '').trim(); // mai restituire vuoto: ripiego sul titolo originale
};

// ---- Filtro "canali-compilation" condiviso PC↔telefono ----
// Su YouTube metà dei risultati per query tematiche sono upload di canali
// playlist ("THE GYM BEATS", "Jazz and Blues Experience", "AI-Music",
// "LUNA ITALIANA"): megamix da 30min-3h spacciati per brani. In scaletta è un
// degrado grave ("canzoni belle e coerenti"). Le parole sotto sono scelte per
// NON colpire artisti veri: fuori 'legend' (John Legend), 'experience'
// (Jimi Hendrix Experience), 'central' (Central Cee), 'world' (Third World),
// 'club' (Culture Club), 'sounds' (The Sounds), 'stereo/fm' (Stereo MCs, FM),
// 'disco' (Panic! at the Disco), 'bossa' (Bossa Nostra), 'vintage' (Vintage
// Trouble), 'deluxe', 'sleep'/'study' (Sleep), 'project' (Alan Parsons).
// Parole da canale ovunque nel nome (confini di parola):
const JUNK_ARTIST_WORD = /\b(playlist|megamix|nonstop|non-stop|lounge|vibes?|chill|relax\w*|relaj\w*|motivation|workout|fitness|gym|training|universe|melodies|media|jukebox|vinyl|sessions|café|cafe|productions?|tv|official|channel|karaoke|instrumental|acoustic|ambient|grooves|classics|classical|hits?|lyrics|essentials|jazz|road trip|brain power|tunes|reggaeton)\b/i;
// Suffissi tipici attaccati al nome (CoverSideMusic, alexrainbirdMusic,
// OSOCITYNATION, Latino Mix — "Mix Master Mike" resta salvo: 'mix' in testa):
const JUNK_ARTIST_TAIL = /(music|musik|musica|beats|beatz|covers|nation|holics|records|fm|tv|mix|productions?|italiana|italiano)$/i;
// "The Big 80s Guys", "COUNTRY LEGENDS 1990s" — decennio nel nome del canale:
const JUNK_ARTIST_DECADE = /(^|\s)\d{2,4}s\b/i;
// Lettere matematiche/emoji da canale fake ("𝘀𝗮𝗱 𝘁𝗵𝗶𝗻𝗴𝘀"):
const JUNK_ARTIST_FANCY = /[\u{1D400}-\u{1D7FF}\u{1F000}-\u{1FAFF}]/u;
// Byline generata, non un artista: "Male singer with guitar", "Duet with
// guitar", "Group of singers" — metadato mancante travestito da nome.
const JUNK_ARTIST_GENERIC = /\b(male|female) (singer|vocalist)|\bduet with\b|\bgroup of (singers|musicians)\b|\bwith guitar\b|\bsinger with\b/i;
export const junkArtist = (artist: string): boolean =>
  !!artist && (JUNK_ARTIST_WORD.test(artist) || JUNK_ARTIST_TAIL.test(artist)
    || JUNK_ARTIST_DECADE.test(artist) || JUNK_ARTIST_FANCY.test(artist)
    || JUNK_ARTIST_GENERIC.test(artist));

// Titolo da compilation/upload, non da canzone: "Best of X", "Vol. 2",
// "1 Hour", "Playlist", emoji, separatore '|', "Chill Guitar Music".
// Fuori 'mix' prima di ')' (i remix "(Extended Mix)" sono legittimi),
// 'the best' (Tina Turner), 'relax' (Frankie Goes to Hollywood), 'sleep'/
// 'work out'/'love song' singolare (canzoni vere).
const JUNK_TITLE_RE = /(megamix|nonstop|non-stop|\bplaylist|\bbest of\b|\bgreatest hits\b|\btop \d+|\bvol\.?\s*\d|\bcompilation|\bmedley|\bmashup|\bfull album|\bhits\b|\bclassics\b|\bcollection|\bmost famous\b|\bmasterpieces?\b|\d+\s*(min\b|minutes?\b|hours?\b|h\b)|\||spotify|\bworkout\b|\bgym\b|\bfitness\b|\btraining\b|le più belle|per l'anima|\btribute\b|karaoke|relaxing|relaxation|relaj\w*|\blounge\b|\bchill\b|\blo-?fi\b|\bacoustic guitar\b|slowed|\bsped\b|nightcore|reverb|\b8d\b|bass boosted|oldies|aesthetic|\basmr\b|love songs|\bblues music\b|\bjazz (lounge|music|bar)\b|\bsoul music\b|\bcountry (hits|music)\b|\bparty mix\b|\bdj (set|mix)\b|\bcontinuous mix\b|\bminimix\b|\bin the mix\b|\bmixed by\b|\bsetlist\b|\bpodcast\b|\bepisode\b|\blive set\b|\bretrowave\b|\bsynthwave\b|\bphonk\b|\bmix\b(?!\s*\))|\[.*(mix|playlist|compilation|hour|beats|lo-?fi|chill).*\]|motivational|musica per|canzoni italiane)/i;
// Suffisso "(…)" da compilation/mixtape: la guardia di JUNK_TITLE_RE esenta
// "(… Mix)" per salvare i remix legit "(Extended/Club/Radio/VIP/Dub/Original
// Mix)" — ma "(Rave Techno Mix)", "(DJ Mix)", "(Continuous Mix)", "(Festival
// Mix)", "(Bootleg)" sono upload da canale, non versioni release. Lista stretta
// sui descrittori che i suffissi ufficiali non usano ("(Festival Remix)" resta).
const JUNK_TITLE_PAREN = /[([][^)\]]*\b(rave|continuous|dj ?(set|mix)|in the mix|live (mix|set)|hour mix|minimix|festival (mix|anthem)|bootleg)\b[^)\]]*[)\]]/i;
// Emoji nel titolo = upload YouTube, non metadato di canzone (regex a parte:
// la classe \u{…} esige il flag /u).
const JUNK_TITLE_FANCY = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
// Oltre ~13 min non è quasi mai una canzone: i megamix vanno 30min-3h.
const JUNK_MAX_S = 800;
export const junkTitle = (title: string): boolean => !!title && (JUNK_TITLE_RE.test(title) || JUNK_TITLE_PAREN.test(title) || JUNK_TITLE_FANCY.test(title));
export const junkTrack = (artist: string, title: string, durationS?: number): boolean =>
  junkArtist(artist) || junkTitle(title) || (durationS != null && durationS > JUNK_MAX_S);
