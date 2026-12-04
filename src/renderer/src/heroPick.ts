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

// Indice nel pool del candidato da mostrare in questa finestra.
export function pickHeroIndex(pool: HeroCandidate[], opts: HeroPickOpts = {}): number {
  if (!pool.length) return -1;
  if (pool.length === 1) return 0;
  const now = opts.now ?? Date.now();
  const slotMs = opts.slotMs ?? HERO_SLOT_MS;
  // + il numero del giorno: senza, chi apre l'app sempre alla stessa ora
  // (commute, sera) con un pool la cui dimensione divide le 72 finestre del
  // giorno vedrebbe SEMPRE lo stesso candidato. Lo stride giornaliero fa
  // avanzare la rotazione di una posizione al dì a parità di orario.
  const slot = Math.floor(now / slotMs) + Math.floor(now / 86_400_000);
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
