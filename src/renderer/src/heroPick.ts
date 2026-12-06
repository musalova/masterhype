// Scelta della copertina di vetrina (hero della Home) — logica pura testabile.
//
// Prima: hero = sugg[0] ?? charts[0] — il motore suggest è deterministico e il
// suo #1 restava in vetrina per giorni (stessa copertina a ogni apertura, e
// per giunta duplicata nel primo poster della shelf "Per te").
//
// Ora: rotazione a FINESTRE TEMPORALI sui migliori N candidati. La copertina è
// stabile dentro la finestra (riaprire l'app non cambia l'immagine a ogni
// refresh — niente flicker) ma avanza a ogni finestra successiva: nel corso
// della giornata la vetrina gira tra i tuoi migliori prossimi ascolti.
// Guardrail, in ordine di cedimento:
//   1. mai un brano appena ascoltato (è già nella shelf "Ascoltati di recente")
//   2. mai lo stesso brano della finestra precedente (lista rigenerata sotto
//      lo stesso indice: senza memoria si ripeterebbe)
//   3. preferenza a chi ha una thumbnail (il backdrop è il punto)
// Se i filtri svuotano il pool si cede a ritroso: la vetrina non resta mai
// vuota per pignoleria.

export interface HeroCandidate {
  videoId?: string;
  thumbnail?: string;
}

export const HERO_SLOT_MS = 20 * 60_000; // 20 minuti per finestra
export const HERO_POOL = 5; // quanti top-candidati entrano in rotazione

export interface HeroPickOpts {
  now?: number;
  slotMs?: number;
  lastVid?: string; // videoId mostrato nella finestra precedente
  recentVids?: Set<string>; // videoId ascoltati di recente
}

// Numero della finestra temporale corrente. + il numero del giorno: senza,
// chi apre l'app sempre alla stessa ora (commute, sera) con un pool la cui
// dimensione divide le 72 finestre del giorno vedrebbe SEMPRE lo stesso
// candidato. Lo stride giornaliero fa avanzare la rotazione di una posizione
// al dì a parità di orario.
export function heroSlot(now = Date.now(), slotMs = HERO_SLOT_MS): number {
  return Math.floor(now / slotMs) + Math.floor(now / 86_400_000);
}

// Indice nel pool del candidato da mostrare in questa finestra.
export function pickHeroIndex(pool: HeroCandidate[], opts: HeroPickOpts = {}): number {
  if (!pool.length) return -1;
  if (pool.length === 1) return 0;
  const now = opts.now ?? Date.now();
  const slotMs = opts.slotMs ?? HERO_SLOT_MS;
  const slot = heroSlot(now, slotMs);
  const start = slot % pool.length;

  const isRecent = (c: HeroCandidate) => !!c.videoId && !!opts.recentVids?.has(c.videoId);
  const isLast = (c: HeroCandidate) => !!c.videoId && c.videoId === opts.lastVid;
  const hasThumb = (c: HeroCandidate) => !!c.thumbnail;

  // Passeggiata circolare dalla posizione della finestra. Passate successive
  // con vincoli via via più laschi: prima il candidato ideale, poi si cede —
  // ma mai oltre la ripetizione dell'ultimo mostrato se esiste alternativa.
  for (const accept of [
    (c: HeroCandidate) => !isRecent(c) && !isLast(c) && hasThumb(c),
    (c: HeroCandidate) => !isRecent(c) && !isLast(c),
    (c: HeroCandidate) => !isLast(c),
    () => true,
  ]) {
    for (let step = 0; step < pool.length; step++) {
      const i = (start + step) % pool.length;
      if (accept(pool[i])) return i;
    }
  }
  return start;
}

// ---- Memoria anti-ripetizione slot-aware ----
// Il guardrail "mai il brano della finestra precedente" funziona solo se la
// memoria distingue le finestre: il vid mostrato NELLA finestra corrente non
// deve MAI escludere sé stesso. Prima la chiave era un vid nudo riletto a
// ogni render: dopo il primo pick il brano in vetrina si auto-escludeva, la
// scelta rimbalzava sull'altro candidato, veniva salvata, e si auto-escludeva
// a sua volta — ping-pong infinito tra due brani a ogni re-render (la
// copertina "che glitcha e cambia in continuazione"). Salvando lo slot
// insieme al vid, l'esclusione vale solo DA una finestra all'altra.
export interface HeroMemory { slot: number; vid: string }

// Legge la memoria: il vid conta come "ultimo mostrato" solo se salvato in
// una finestra DIVERSA da quella corrente. Formato legacy (vid nudo, pre
// slot-aware): non è JSON valido → parse fallisce → niente memoria — una
// finestra di transizione può ripetere, poi il formato nuovo prende il posto.
export function readHeroMemory(json: string | null, slot: number): string | undefined {
  if (!json) return undefined;
  try {
    const m = JSON.parse(json) as Partial<HeroMemory> | null;
    if (m && typeof m.vid === 'string' && typeof m.slot === 'number' && m.slot !== slot) return m.vid;
  } catch { /* formato legacy o corrotto */ }
  return undefined;
}

export function writeHeroMemory(vid: string, slot: number): string {
  return JSON.stringify({ slot, vid } satisfies HeroMemory);
}

// URL della thumbnail per il backdrop, alla massima risoluzione nota.
// Due famiglie di host:
//   · lh3.googleusercontent.com/…=w120-h120-… (copertine YT Music):
//     il parametro w/h è server-side → chiediamo 1080 quadrata
//   · i.ytimg.com/vi/<id>/<qualita>.jpg (thumbnails video): niente parametri
//     dimensionali nell'URL — si sale a maxresdefault (il preload in Home
//     gestisce il fallback se il video non ce l'ha)
// Ritorna anche il fallback da usare se il primo URL fallisce il caricamento.
export function heroThumbUrl(thumbnail: string | undefined): { url: string; fallback?: string } {
  if (!thumbnail) return { url: '' };
  if (/w\d+-h\d+/.test(thumbnail)) return { url: thumbnail.replace(/w\d+-h\d+/, 'w1080-h1080') };
  const m = /^(https?:\/\/i\.ytimg\.com\/vi\/[^/]+)\/(?:maxres|sd|hq|mq)default\.jpg/.exec(thumbnail);
  if (m) return { url: `${m[1]}/maxresdefault.jpg`, fallback: `${m[1]}/hqdefault.jpg` };
  return { url: thumbnail };
}
