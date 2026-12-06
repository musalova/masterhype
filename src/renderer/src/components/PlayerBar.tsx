import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Play, Pause, SkipBack, SkipForward, Volume2, VolumeX, Disc3, Heart, ThumbsDown, Shuffle, Repeat, Repeat1, ListMusic, Radio, Waves, ChevronUp, Loader2, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { useApp, notePlaybackPos, pickNextIndex } from '../store';
import { consumeStrongSignal } from '../skipGuard';
import { api, mediaUrl, isRemote } from '../api';
import { useDeviceState } from '../persist';
import { MUTED_KEY } from '../storePersist';
import { pushMediaSession, stopMediaSession } from '../nativeMedia';
import { pushBack } from '../backStack';
import { ScreenErrorBoundary } from './common';
import { CoverImg } from './CoverImg';
import { phoneCoverUrl, phoneVidId, phoneInvalidate } from '../phoneLocal';
import { isOnline } from '../remote';
import NowPlaying, { prefetchLyrics } from './NowPlaying';
import QueuePanel from './QueuePanel';
import EqPanel from './EqPanel';
import SleepTimer from './SleepTimer';
import { eqAttach, eqApply, eqArm, eqSrc, eqCanRoute, eqNeedsWrap, EQ_KEY, type EqState } from '../equalizer';
import { srcOf } from '../playerSrc';
import type { LibraryTrack, TrackRef } from '../../../shared/types';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const XF_SECONDS = 6; // durata della dissolvenza incrociata in coda al brano
// Il toggle crossfade è nascosto sotto i 768px (telefoni), ma la preferenza è
// sincronizzata PC↔telefono: attivato su desktop resterebbe attivo sul telefono
// senza modo di spegnerlo. Stesso breakpoint del CSS → il pref vale solo dove
// il controllo esiste.
const xfAllowed = () => true; // la preferenza vale anche sul telefono (auto/cuffie)

// Normalizzazione volume in anteprima: il main misura i LUFS dello stream con
// ffmpeg (target -14, lo stesso loudnorm dei download) e qui applichiamo il
// guadagno compensativo. Così i brani remoti suonano a volume uniforme.
const TARGET_LUFS = -14;
const gainMap = new Map<string, number>(); // videoId → moltiplicatore di volume
const gainOf = (lufs: number) => Math.min(2.5, Math.max(0.15, Math.pow(10, (TARGET_LUFS - lufs) / 20)));


export default function PlayerBar() {
  const { player, toggle, next, prev, setVolume, addToCd, downloadToCd, library, toggleShuffle, cycleRepeat, toggleRadio, toggleCrossfade, toggleLike, remoteLiked, dislike } = useApp();
  // Doppio <audio>: l'elemento attivo suona, l'altro pre-carica il brano dopo per il crossfade
  const elsRef = useRef<(HTMLAudioElement | null)[]>([null, null]);
  const actRef = useRef(0);
  const [act, setAct] = useState(0);
  const xfGen = useRef(0);   // invalida ramp di crossfade superate da un cambio traccia
  const xfDone = useRef(''); // videoId per cui il crossfade è già partito
  const manXf = useRef(-1);  // gen della dissolvenza da cambio manuale in corso (-1 = nessuna)
  const healedOnce = useRef(new Map<string, number>()); // videoId → ultimo tentativo (TTL 6h, reset cambio rete)
  // Freno allo skip-cascade: se OGNI brano fallisce di fila (PC/rete/stream
  // rotti) la coda veniva svuotata a colpi di toast + next. Contiamo gli
  // errori consecutivi — reset quando un brano suona ≥30s — e dopo 3 di
  // fila mettiamo in pausa con un messaggio chiaro invece di continuare.
  const failStreak = useRef(0);
  // Caricamento fallito DA PAUSATO (coda ripristinata al boot col PC spento,
  // pausa durante il load): la coda non si auto-avanza e playing non si
  // accende da solo — il brano resta e un Play esplicito rilancia la pipeline.
  const loadFailedVid = useRef('');
  const [retry, setRetry] = useState(0); // ri-innesca l'effetto di caricamento sul Play dopo un load fallito
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  const [loading, setLoading] = useState(false);
  // Fase della cascata stream (modalità diretta) e salute del PoToken:
  // il worst case di healing ~2min era uno spinner muto; ora la riga
  // artista dice cosa sta succedendo ("riparo il brano…") e un chip ambra
  // segnala quando BotGuard è morto e gli stream possono interrompersi.
  const [streamPhase, setStreamPhase] = useState('');
  const [streamWarn, setStreamWarn] = useState(''); // 'potoken' | 'cascade' | ''
  useEffect(() => {
    const onPhase = (e: Event) => setStreamPhase(String((e as CustomEvent).detail ?? ''));
    const onWarn = (e: Event) => setStreamWarn(String((e as CustomEvent).detail ?? ''));
    window.addEventListener('mh-stream-phase', onPhase);
    window.addEventListener('mh-stream-warn', onWarn);
    return () => { window.removeEventListener('mh-stream-phase', onPhase); window.removeEventListener('mh-stream-warn', onWarn); };
  }, []);
  useEffect(() => { if (!loading) setStreamPhase(''); }, [loading]);
  // Seek pendente dalla ripresa post-crash: il brano riparte ma l'elemento
  // non ha ancora i metadati → la posizione si applica a loadedmetadata.
  const pendingSeek = useRef(0);
  useEffect(() => {
    const f = (e: Event) => {
      const ms = (e as CustomEvent<number>).detail;
      if (typeof ms === 'number' && Number.isFinite(ms)) pendingSeek.current = ms / 1000;
    };
    window.addEventListener('mh-resume-seek', f);
    return () => window.removeEventListener('mh-resume-seek', f);
  }, []);
  const phaseLabel = streamPhase === 'heal' ? 'riparo il brano…'
    : streamPhase === 'audius' ? 'cerco una sorgente alternativa…'
    : streamPhase ? 'risolvo lo stream…' : '';
  // Ascolto reale del brano corrente: secondi effettivamente suonati (non la
  // posizione: un seek in avanti non conta). Inviato al motore gusti al cambio brano.
  const listen = useRef<{ vid: string; t: (TrackRef & { local?: boolean }) | null; played: number; last: number; dur: number; playSent?: boolean }>({ vid: '', t: null, played: 0, last: 0, dur: 0 });
  // Skip causato da errore dello stream (cascata errOrSkip): NON è un giudizio
  // dell'utente sul brano — il flush lo legge una volta e lo consuma.
  const autoSkip = useRef(false);
  const flushListen = (cause?: 'unload') => {
    const l = listen.current;
    if (l.t && l.played >= 30) useApp.getState().recordListen(l.t, l.played, l.dur || l.t.durationS);
    // Skip = abbandono volontario prima della metà del brano, rilevato qui al
    // cambio traccia: copre TUTTI i percorsi utente (bottone, media key,
    // tastiera, Android Auto, tap su altro brano) — prima solo il bottone
    // entro 30s lo registrava, e saltare a metà brano lasciava il play (+1)
    // non compensato: abbandonare un brano lo PREMIAVA nei gusti.
    // Esclusi: fine naturale/crossfade (ratio alta), chiusura app (non è un
    // giudizio), cascate di errore stream (autoSkip).
    if (l.t && cause !== 'unload') {
      const dur = l.dur || l.t.durationS || 0;
      // consumeStrongSignal: un hide/dislike appena registrato sul brano È il
      // segnale — lo skip di abbandono sopra sarebbe doppio conteggio (−3 per
      // un gesto da −2).
      const abandoned = !autoSkip.current && !consumeStrongSignal(l.t.videoId)
        && (dur > 0 ? l.played < dur * 0.5 : l.played < 30);
      // playedS viaggia col segnale: il PC lo usa per la finestra ESATTA di
      // annullamento del play accoppiato — anche su brani lunghi, dove la
      // finestra fissa di 300s non arrivava (skip a metà di tracce >10 min).
      if (abandoned) useApp.getState().recordRemote(l.t, 'skip', { playedS: l.played });
    }
    autoSkip.current = false;
    // Anche la durata si resetta: restava quella del brano precedente e uno
    // skip veloce sul brano nuovo (prima del load dei metadati) classificava
    // l'ascolto col rapporto sbagliato.
    l.played = 0; l.last = 0; l.dur = 0;
  };
  // Muto del DISPOSITIVO (mai sincronizzato): prima era 'mh-pref-muted' e un
  // muto premuto sul PC azzerava l'audio del telefono — dove non esisteva
  // alcun controllo per riattivarlo. Chiave mh-device-* + tasto sempre
  // visibile su mobile: uno stato muto non può più essere invisibile.
  const [muted, setMuted] = useDeviceState(MUTED_KEY, false);
  const [eq] = useDeviceState<EqState>(EQ_KEY, { enabled: false, gains: [0, 0, 0, 0, 0] });
  const [eqOpen, setEqOpen] = useState(false);
  const [eqOk, setEqOk] = useState(true); // relay disponibile? (APK vecchi senza LocalRelay → EQ impossibile)
  const [queueOpen, setQueueOpen] = useState(false);
  const [npOpen, setNpOpen] = useState(false);
  const cur = player.current;

  // Tasto indietro hardware (Android): il pannello coda aperto si chiude prima
  // di navigare. Il lettore espanso registra da sé (NowPlaying, nel portal).
  useEffect(() => (queueOpen ? pushBack(() => { setQueueOpen(false); return true; }) : undefined), [queueOpen]);

  actRef.current = act;
  const el = () => elsRef.current[actRef.current]!;
  const otherEl = () => elsRef.current[1 - actRef.current]!;

  // Equalizzatore: la catena Web Audio si attacca ai due <audio> UNA volta
  // (il dirottamento è irreversibile). Se il brano in corso era già caricato
  // da una sorgente esterna "tainted" lo riavvolgo via relay conservando
  // posizione e stato — altrimenti il grafo lo silenzierebbe all'istante.
  const rewrapTainted = (a: HTMLAudioElement | null) => {
    if (!a?.src || !eqNeedsWrap(a.src)) return;
    const t = a.currentTime;
    const wasPlaying = !a.paused;
    void eqSrc(a.src).then((u) => {
      a.src = u;
      a.addEventListener('loadedmetadata', () => {
        a.currentTime = t;
        if (wasPlaying) void a.play().catch(() => {});
      }, { once: true });
    }).catch(() => {});
  };
  useEffect(() => {
    if (!eq.enabled) return;
    eqArm(); // da ora eqSrc wrappa anche in attesa dell'attach (race col load)
    let dead = false;
    void eqCanRoute().then((ok) => {
      if (dead) return;
      setEqOk(ok);
      if (!ok) return;
      for (const a of elsRef.current) {
        if (!a) continue;
        try { eqAttach(a); rewrapTainted(a); } catch { setEqOk(false); }
      }
    });
    return () => { dead = true; };
  }, [eq.enabled]);
  // Guadagni: disattivo = catena trasparente (il grafo resta, i filtri a 0dB
  // non colorano nulla — e gli src continuano a passare dal relay, obbligo).
  useEffect(() => { eqApply(eq.enabled ? eq.gains : [0, 0, 0, 0, 0]); }, [eq.enabled, eq.gains]);
  // Volume target per un videoId: volume utente × guadagno LUFS misurato (clamp ≤1)
  const targetVol = (vid?: string) =>
    muted ? 0 : Math.min(1, useApp.getState().player.volume * (gainMap.get(vid ?? '') ?? 1));

  // Spinner "in caricamento": due flag da spegnere insieme — `loading` locale e
  // `buffering` dello store (spinner anche su righe/poster). La sync
  // loading→buffering scatta solo quando loading CAMBIA: i percorsi in cui il
  // load abortisce senza una nuova run che riaccenda (brano sparito con
  // stop()/elimina durante srcOf, traccia già sull'elemento) devono spegnerli
  // entrambi da sé, o restano accesi per sempre.
  const clearLoading = () => { setLoading(false); useApp.getState().setBuffering(false); };

  // Chiede al main la misura LUFS appena è pronta (l'analisi ffmpeg gira in
  // background dopo la risoluzione dello stream); quando arriva riapplica il volume.
  const pollLoudness = (vid: string | undefined, a: HTMLAudioElement) => {
    if (!vid || gainMap.has(vid)) return;
    let n = 0;
    const iv = setInterval(() => {
      if (++n > 8 || a.dataset.vid !== vid) { clearInterval(iv); return; }
      void api().yt.loudness(vid).then((lufs) => {
        if (lufs == null) return;
        clearInterval(iv);
        gainMap.set(vid, gainOf(lufs));
        // Se non siamo in dissolvenza riapplica subito; i ramp leggono già gainMap
        if (a === el() && manXf.current < 0) a.volume = targetVol(vid);
      }).catch(() => {});
    }, 2500);
  };

  // Fade-out morbido (~360ms) su un elemento che non deve più suonare
  const fadeOut = (a: HTMLAudioElement | null) => {
    if (!a || a.paused) return;
    const v0 = a.volume;
    let k = 0;
    const iv = setInterval(() => {
      k++;
      a.volume = Math.max(0, v0 * (1 - k / 6));
      if (k >= 6) { clearInterval(iv); a.pause(); a.currentTime = 0; }
    }, 60);
  };

  // Indice del brano successivo: STESSA logica di store.next (shuffle a
  // sacchetto, repeat) — il crossfade non deve scegliere un brano diverso da
  // quello che sceglierebbe lo skip. null se la coda finisce.
  const nextIndex = (): number | null => pickNextIndex(useApp.getState().player);

  // Avvia il crossfade: carica il brano dopo sull'altro elemento e incrocia i volumi
  const startXfade = (nxt: TrackRef & { local?: boolean }, ni: number, fromVid: string) => {
    const gen = xfGen.current;
    const a = el();
    const o = otherEl();
    o.dataset.vid = nxt.videoId;
    srcOf(nxt).then(async (r) => {
      if (gen !== xfGen.current || useApp.getState().player.current?.videoId !== fromVid) return;
      o.src = await eqSrc(r.url);
      o.dataset.local = r.local ? '1' : '';
      if (r.videoId !== nxt.videoId) { o.dataset.vid = r.videoId; useApp.getState().healVideoId(nxt.videoId, r.videoId); }
      o.volume = 0;
      void o.play().catch(() => {});
      const steps = 24;
      let k = 0;
      const iv = setInterval(() => {
        if (gen !== xfGen.current) { clearInterval(iv); return; }
        k++;
        const f = Math.min(1, k / steps);
        o.volume = f * targetVol(o.dataset.vid);      // ogni elemento col guadagno del SUO brano
        a.volume = (1 - f) * targetVol(a.dataset.vid);
        if (f >= 1) { clearInterval(iv); a.pause(); a.volume = targetVol(a.dataset.vid); useApp.getState().playAt(ni); }
      }, (XF_SECONDS * 1000) / steps);
    }).catch(() => { /* stream non risolvibile: finirà col salto normale a onEnded */ });
  };

  // Cambio brano → chiudi il conteggio del precedente e apri quello nuovo
  useEffect(() => {
    if (listen.current.vid && listen.current.vid !== cur?.videoId) flushListen();
    listen.current = { vid: cur?.videoId ?? '', t: cur ?? null, played: 0, last: 0, dur: 0, playSent: false };
  }, [cur?.videoId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const resetHeal = () => healedOnce.current.clear();
    window.addEventListener('online', resetHeal);
    window.addEventListener('offline', resetHeal);
    return () => { window.removeEventListener('online', resetHeal); window.removeEventListener('offline', resetHeal); };
  }, []);

  useEffect(() => {
    const onUnload = () => flushListen('unload'); // chiudere l'app non è uno skip
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  useEffect(() => {
    const a = el();
    const o = otherEl();
    if (!a || !o || !cur) { clearLoading(); return; } // brano sparito: nessun .finally spegnerà lo spinner
    const vid = cur.videoId;
    xfGen.current++;
    const gen = xfGen.current;
    // Già caricato sull'elemento attivo (es. dopo auto-riparazione): non ricaricare
    if (a.dataset.vid === vid && a.src) { clearLoading(); return; }
    if (o.dataset.vid === vid && o.src) {
      // Il crossfade a fine brano ha già caricato questo brano sull'altro elemento: basta scambiarli
      clearLoading();
      fadeOut(a);
      o.volume = targetVol(o.dataset.vid);
      setAct(1 - act);
      return;
    }
    const st = useApp.getState().player;
    const oldPlaying = !!a.src && !a.paused && a.currentTime > 0.5 && a.dataset.vid !== vid;
    // Cambio manuale con brano in corso (skip, click su altra riga, prev/next):
    // dissolvenza breve ~1.4s invece di taglio netto — il nuovo entra sull'altro elemento
    if (st.playing && st.crossfade && xfAllowed() && oldPlaying) {
      setLoading(true); setTime(0);
      o.dataset.vid = vid;
      manXf.current = gen;
      srcOf(cur)
        .then(async (r) => {
          if (gen !== xfGen.current || useApp.getState().player.current?.videoId !== vid) {
            if (manXf.current === gen) manXf.current = -1;
            if (!useApp.getState().player.current) clearLoading();
            return;
          }
          o.src = await eqSrc(r.url);
          o.dataset.local = r.local ? '1' : '';
          if (r.videoId !== vid) o.dataset.vid = r.videoId; // auto-riparato: dataset coerente col nuovo id
          o.volume = 0;
          void o.play().catch(() => {});
          const steps = 18;
          let k = 0;
          const iv = setInterval(() => {
            if (gen !== xfGen.current) { clearInterval(iv); if (manXf.current === gen) manXf.current = -1; return; }
            k++;
            const f = Math.min(1, k / steps);
            o.volume = f * targetVol(o.dataset.vid);
            a.volume = (1 - f) * targetVol(a.dataset.vid);
            if (f >= 1) {
              clearInterval(iv);
              manXf.current = -1;
              a.pause(); a.currentTime = 0; a.volume = targetVol(a.dataset.vid);
              setAct(1 - act);
              setDur(Number.isFinite(o.duration) ? o.duration : 0);
              setLoading(false);
              if (r.videoId !== vid) useApp.getState().healVideoId(vid, r.videoId);
            }
          }, 1400 / steps);
        })
        .catch(() => {
          if (manXf.current === gen) manXf.current = -1;
          if (useApp.getState().player.current?.videoId !== vid) { if (!useApp.getState().player.current) clearLoading(); return; }
          setLoading(false);
          if (!useApp.getState().player.playing) { loadFailedVid.current = vid; useApp.getState().toast('Anteprima non disponibile', 'err'); return; }
          if (notePlayFailure()) return;
          useApp.getState().toast('Anteprima non disponibile', 'err');
          setTimeout(() => {
            const s2 = useApp.getState();
            if (s2.player.current?.videoId === vid && s2.player.playing) { next(); return; }
            // Skip annullato da una pausa sul brano fallito: marca il load
            // così un Play esplicito riprova la pipeline (src morto/vuoto).
            if (!s2.player.playing && s2.player.current?.videoId === vid) loadFailedVid.current = vid;
          }, 800);
        });
      return;
    }
    fadeOut(o);
    a.dataset.vid = vid;
    a.volume = targetVol(vid);
    setLoading(true); setTime(0);
    srcOf(cur)
      .then(async (r) => {
        if (useApp.getState().player.current?.videoId !== vid) return; // traccia cambiata nel frattempo
        loadFailedVid.current = '';
        a.src = await eqSrc(r.url);
        a.dataset.local = r.local ? '1' : '';
        if (r.videoId !== vid) {
          // Stream riparato: dataset sul nuovo id così l'effect (ri-innescato
          // da healVideoId) esce alla guardia senza ricaricare
          a.dataset.vid = r.videoId;
          if (useApp.getState().player.playing) void a.play().catch(() => {});
          useApp.getState().healVideoId(vid, r.videoId);
          useApp.getState().toast('Stream riparato automaticamente', 'info');
          return;
        }
        // coda ripristinata all'avvio: carica lo stream ma NON suonare se in pausa.
        // a.play() NON si restituisce al .then: un suo rifiuto ricadrebbe nel
        // .catch contando lo STESSO errore due volte (il canale d'errore unico
        // è l'evento 'error' dell'elemento → onErr/errOrSkip).
        if (useApp.getState().player.playing) void a.play().catch(() => {});
      })
      .catch(() => {
        const s = useApp.getState();
        if (s.player.current?.videoId !== vid) return;
        // In pausa (coda ripristinata al boot o pausa arrivata durante il
        // load): MAI auto-avanzare — next() riaccenderebbe playing da solo e
        // la coda salterebbe a raffica senza un Play dell'utente.
        if (!s.player.playing) { loadFailedVid.current = vid; s.toast('Anteprima non disponibile', 'err'); return; }
        if (notePlayFailure()) return;
        s.toast('Anteprima non disponibile', 'err');
        setTimeout(() => {
          const s2 = useApp.getState();
          if (s2.player.current?.videoId === vid && s2.player.playing) { next(); return; }
          // Skip annullato da una pausa sul brano fallito: marca il load
          // così un Play esplicito riprova la pipeline (src morto/vuoto).
          if (!s2.player.playing && s2.player.current?.videoId === vid) loadFailedVid.current = vid;
        }, 800);
      })
      .finally(() => {
        // Traccia cambiata: lo spinner lo gestisce la run del nuovo brano. Traccia
        // SPARITA (stop/elimina durante srcOf): nessuna run lo spegne — va fatto qui.
        const now = useApp.getState().player.current?.videoId;
        if (now === vid || !now) clearLoading();
      });
  }, [cur?.videoId, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const a = el();
    const o = otherEl();
    if (!a) return;
    if (player.playing) {
      // Il load era fallito da pausato: questo Play è il consenso esplicito →
      // rilancia la pipeline (srcOf → heal → cascata col freno) invece di
      // chiamare play() su un src mancante o già morto.
      if (cur && loadFailedVid.current === cur.videoId) {
        loadFailedVid.current = '';
        if (a.dataset.vid === cur.videoId) a.dataset.vid = ''; // sblocca la guardia "già caricato" del load
        setRetry((k) => k + 1);
      } else void a.play().catch(() => {});
    }
    else { a.pause(); o?.pause(); } // in pausa si ferma anche il brano in crossfade
  }, [player.playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Prefetch del brano successivo in coda: lo skip diventa quasi istantaneo.
  // In modalità autonoma il prefetch è economico: UN solo client YouTube e
  // budget 8s dentro directPlayStream, con cache breve. Col PC su si scalda
  // la cache server come prima. L'indice è quello reale di pickNextIndex:
  // in shuffle queueIndex+1 era quasi sempre il brano sbagliato.
  useEffect(() => {
    const ni = pickNextIndex(player);
    const nxt = ni == null ? undefined : player.queue[ni];
    if (!nxt) return;
    const lib = nxt as LibraryTrack;
    if (lib.filePath && lib.id) return; // già locale
    const s = useApp.getState();
    if (lib.id != null && s.phoneIds.has(lib.id)) return; // già sul telefono
    if (nxt.videoId && s.phoneIds.has(phoneVidId(nxt.videoId))) return;
    const t = setTimeout(() => {
      if (isRemote() && !isOnline()) void import('../direct').then((m) => m.prefetchDirectStream(nxt.videoId)).catch(() => {});
      else void api().yt.streamUrl(nxt.videoId).catch(() => {});
    }, 1200);
    return () => clearTimeout(t);
  }, [player.current?.videoId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Volume/mute sull'elemento attivo (il ramp del crossfade gestisce l'altro da solo)
  useEffect(() => {
    const a = el();
    if (a) a.volume = targetVol(a.dataset.vid);
  }, [player.volume, muted]); // eslint-disable-line react-hooks/exhaustive-deps

  // Espone il buffering a tutto lo store: righe e poster mostrano lo spinner
  // sul brano che si sta risolvendo, non solo nella barra.
  useEffect(() => {
    useApp.getState().setBuffering(loading);
  }, [loading]);

  // Stato now-playing → tray icon (tooltip + menu) e, sull'APK, → media
  // session nativa (notifica con controlli, lockscreen, Bluetooth).
  const msPushAt = useRef(0);
  const pushMs = (a?: HTMLAudioElement | null) => {
    const c = useApp.getState().player.current;
    if (!c) return; // niente brano → niente sessione nativa
    const lib = c as LibraryTrack;
    const el0 = a ?? el();
    // Posizione anche alla Media Session web: overlay multimediale di Windows
    // e controlli del browser mostrano la timeline e permettono lo scrub.
    const d = el0?.duration;
    if (el0 && 'mediaSession' in navigator && navigator.mediaSession.setPositionState && Number.isFinite(d) && d! > 0) {
      try {
        navigator.mediaSession.setPositionState({ duration: d!, playbackRate: el0.playbackRate || 1, position: Math.min(d!, Math.max(0, el0.currentTime)) });
      } catch { /* stato incoerente durante un cambio sorgente: il prossimo push lo corregge */ }
    }
    pushMediaSession({
      title: c.title ?? '', artist: c.artist ?? '', album: lib.album || 'OPLAY',
      videoId: c.videoId,
      // L'artwork lo risolve il servizio nativo: solo URL http(s) ASSOLUTI
      // (gli '/__pc/…' relativi del SW sono convertiti in nativeMedia) o
      // data: URI — mai blob:. Righe "solo telefono" (id sintetico negativo):
      // /media/cover/-id non esiste sul PC → thumbnail YouTube.
      artUrl: lib.id && lib.id > 0 ? mediaUrl('cover', lib.id) : c.thumbnail,
      // …ma se la copertina è scaricata sul telefono vince lei (data: URI):
      // lockscreen/autoradio coperti anche a PC spento o offline.
      artPhoneId: (() => { const pid = lib.id && lib.id > 0 ? lib.id : (c.videoId ? phoneVidId(c.videoId) : 0); return pid && useApp.getState().phoneIds.has(pid) ? pid : undefined; })(),
      playing: useApp.getState().player.playing,
      durationMs: Math.round((Number.isFinite(el0?.duration) ? el0!.duration : (c.durationS ?? 0)) * 1000),
      positionMs: Math.round((el0?.currentTime ?? 0) * 1000),
    });
  };
  useEffect(() => {
    api().player.updateState({ title: cur?.title, artist: cur?.artist, playing: player.playing });
    if (cur) pushMs(); else stopMediaSession(); // brano sparito → la notifica deve sparire con lui
  }, [cur?.videoId, player.playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Seek da notifica/lockscreen Android: il plugin nativo inoltra l'evento,
  // qui si applica all'elemento <audio> attivo e si riallinea la sessione.
  useEffect(() => {
    const f = (e: Event) => {
      const ms = (e as CustomEvent<number>).detail;
      const a = el();
      if (a && typeof ms === 'number' && Number.isFinite(ms)) {
        a.currentTime = ms / 1000;
        setTime(a.currentTime);
        pushMs(a);
      }
    };
    window.addEventListener('mh-media-seek', f);
    return () => window.removeEventListener('mh-media-seek', f);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Media Session API: controlli da lockscreen/notifica Android e tasti
  // Bluetooth (su desktop li mostra anche l'overlay multimediale di Windows)
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    ms.setActionHandler('play', () => { const s = useApp.getState(); if (!s.player.playing) s.toggle(); });
    ms.setActionHandler('pause', () => { const s = useApp.getState(); if (s.player.playing) s.toggle(); });
    ms.setActionHandler('nexttrack', () => useApp.getState().next());
    ms.setActionHandler('previoustrack', () => useApp.getState().prev());
    // Scrub/salti da overlay di sistema e cuffie: stesso percorso del seek
    // da notifica Android ('mh-media-seek' → elemento attivo + sessione).
    const seekTo = (s: number) => window.dispatchEvent(new CustomEvent('mh-media-seek', { detail: Math.max(0, s) * 1000 }));
    const seekBy = (delta: number) => { const a = el(); if (a && Number.isFinite(a.duration)) seekTo(Math.min(a.duration - 0.5, a.currentTime + delta)); };
    const extra: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['seekto', (d) => { if (d.seekTime != null) seekTo(d.seekTime); }],
      ['seekbackward', (d) => seekBy(-(d.seekOffset ?? 10))],
      ['seekforward', (d) => seekBy(d.seekOffset ?? 10)],
      ['stop', () => { const s = useApp.getState(); if (s.player.playing) s.toggle(); }],
    ];
    // Azioni non supportate da un browser lanciano: non devono far saltare le altre
    for (const [a, h] of extra) { try { ms.setActionHandler(a, h); } catch { /* */ } }
    return () => {
      for (const a of ['play', 'pause', 'nexttrack', 'previoustrack', 'seekto', 'seekbackward', 'seekforward', 'stop'] as const) {
        try { ms.setActionHandler(a, null); } catch { /* */ }
      }
    };
  }, []);
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    if (!cur) { navigator.mediaSession.metadata = null; return; } // overlay multimediale pulito a coda finita
    const lib = cur as LibraryTrack;
    const vid = cur.videoId;
    void (async () => {
      let art: string | undefined;
      if (isRemote() && lib.id && useApp.getState().phoneIds.has(lib.id)) {
        art = (await phoneCoverUrl(lib.id)) ?? undefined; // copertina locale: va anche offline
      }
      art ??= lib.id && lib.id > 0 ? mediaUrl('cover', lib.id) : cur.thumbnail;
      // MediaImage.src accetta solo http/https/data/blob: su desktop
      // 'media://cover/<id>' veniva rifiutato da Chromium (errore in console,
      // overlay multimediale di Windows senza copertina) → il main restituisce
      // il file come data: URI (fetch('media://') è vietato dal connect-src CSP).
      if (art?.startsWith('media://cover/')) {
        const cid = parseInt(art.slice('media://cover/'.length), 10);
        art = Number.isFinite(cid) ? ((await api().library.coverData(cid).catch(() => null)) ?? undefined) : undefined;
      }
      // Cambio brano durante la risoluzione async: non sovrascrivere i metadati nuovi
      if (useApp.getState().player.current?.videoId !== vid) return;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: cur.title ?? '', artist: cur.artist ?? '',
        album: lib.album || 'OPLAY',
        artwork: art ? [{ src: art, sizes: '512x512', type: /^data:image\/png/.test(art) ? 'image/png' : 'image/jpeg' }] : [],
      });
    })();
  }, [cur?.videoId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = player.playing ? 'playing' : 'paused';
  }, [player.playing]);

  // Prefetch del testo: se il brano dura, la vista "video+testo" si apre già pronta.
  // Ritardato 1.5s per non martellare LRCLIB durante skip rapidi in coda.
  useEffect(() => {
    if (!cur) return;
    const t = setTimeout(() => {
      if (useApp.getState().player.current?.videoId === cur.videoId) prefetchLyrics(cur);
    }, 1500);
    return () => clearTimeout(t);
  }, [cur?.videoId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Timeupdate: guida la seek bar e, negli ultimi secondi, innesca il crossfade
  const onTime = (e: React.SyntheticEvent<HTMLAudioElement>) => {
    const a = e.currentTarget;
    if (a !== el()) return; // aggiorna la UI solo l'elemento attivo
    notePlaybackPos(a.currentTime); // store.prev: "indietro" dopo 3s ricomincia il brano
    clearStall(); // il tempo avanza: lo stream è vivo
    if (manXf.current >= 0) return; // dissolvenza manuale in corso: niente crossfade di coda
    setTime(a.currentTime);
    // Posizione alla sessione nativa (throttle 5s: copre i seek; Android
    // estrapola la posizione da solo tra un push e l'altro via playbackSpeed)
    if (Date.now() - msPushAt.current > 5000) { msPushAt.current = Date.now(); pushMs(a); }
    // Conteggio ascolto: somma solo avanzamenti "naturali" (≤2s tra due tick)
    const l = listen.current;
    if (l.vid === a.dataset.vid && !a.paused) {
      const delta = a.currentTime - l.last;
      if (delta > 0 && delta <= 2) l.played += delta;
      l.last = a.currentTime;
      if (Number.isFinite(a.duration)) l.dur = a.duration;
      // L'evento 'play' si registra QUI, alla prima prova di audio reale —
      // non all'intento in store.play. Sul telefono in 4G gli stream falliscono
      // spesso: prima ogni cascata di errore lasciava un +1 fantasma nei gusti
      // (senza skip a compensare, vedi autoSkip) e gli artisti PIÙ difficili
      // da streammare risultavano sistematicamente sopravvalutati.
      if (!l.playSent && l.played >= 1 && l.t) {
        l.playSent = true;
        useApp.getState().recordRemote(l.t, 'play');
      }
      // 30s di riproduzione reale = catena sana: lo streak di errori si azzera
      // (un URL gated che muore dopo pochi secondi NON conta come successo).
      if (l.played >= 30 && failStreak.current) failStreak.current = 0;
    }
    const s = useApp.getState();
    const d = a.duration;
    if (!s.player.crossfade || !xfAllowed() || !cur || !Number.isFinite(d) || d < XF_SECONDS + 15) return;
    // 'Ripeti brano': a fine brano si riparte da 0 (onEnded) — un crossfade
    // verso il brano dopo farebbe playAt(ni) e la ripetizione sparirebbe.
    if (s.player.repeat === 'one') return;
    if (d - a.currentTime > XF_SECONDS || xfDone.current === cur.videoId) return;
    const ni = nextIndex();
    if (ni == null) return; // coda finita: la radio (se attiva) parte da onEnded
    const nxt = s.player.queue[ni];
    if (!nxt || nxt.videoId === cur.videoId) return;
    xfDone.current = cur.videoId;
    startXfade(nxt, ni, cur.videoId);
  };

  const onEnded = (e: React.SyntheticEvent<HTMLAudioElement>) => {
    const a = e.currentTarget;
    if (a !== el()) return; // l'elemento in fade-out non comanda
    if (manXf.current >= 0) return; // il brano nuovo sta già entrando: non riavviare il vecchio
    failStreak.current = 0; // brano finito: la catena di errori è spezzata
    const s = useApp.getState();
    // Sleep timer "a fine brano": il brano finisce → pausa qui, niente next/radio
    if (s.sleepEndOfTrack) {
      s.setSleepTimer(null);
      if (s.player.playing) s.toggle();
      s.toast('Timer di spegnimento — musica in pausa', 'info');
      return;
    }
    if (s.player.repeat === 'one') {
      a.currentTime = 0;
      void a.play().catch(() => {});
    } else next(); // store.next: shuffle a sacchetto, repeat 'all', radio a fine coda
  };

  // UNA auto-riparazione per videoId per sessione: ricarica la sorgente
  // (copia su telefono → YouTube diretto; skipPc evita di ripescare l'URL del
  // PC appena fallito). Sul telefono si riparano ANCHE i filePath di libreria:
  // un PC morto a metà brano non deve saltare la traccia. Ritorna true se il
  // tentativo è partito (il caller non deve già saltare al brano successivo).
  const attemptHeal = (t: TrackRef & { local?: boolean }): boolean => {
    const vid = t.videoId;
    const lastHeal = healedOnce.current.get(vid) ?? 0;
    if (Date.now() - lastHeal < 6 * 3600_000) return false;
    if (t.filePath && !isRemote()) return false; // desktop: file locale morto = vero errore
    healedOnce.current.set(vid, Date.now());
    // Se a morire era la copia sul telefono (SW morto a metà stream), l'URL
    // cache punta ancora lì: invalida per ri-risolvere (SW check → blob fallback)
    const pid = (t as LibraryTrack).id ?? (vid ? phoneVidId(vid) : null);
    if (isRemote() && pid != null) phoneInvalidate(pid);
    void api().diag.report('stream-dead', { videoId: vid, artist: t.artist, title: t.title }).catch(() => {});
    srcOf(t, /*skipPc*/ true).then(async (r) => {
      const st = useApp.getState();
      if (st.player.current?.videoId !== vid) return;
      const a = el();
      a.src = await eqSrc(r.url);
      a.dataset.vid = r.videoId;
      a.dataset.local = r.local ? '1' : '';
      if (st.player.playing) void a.play().catch(() => {});
      if (r.videoId !== vid) st.healVideoId(vid, r.videoId);
      st.toast('Stream riparato automaticamente', 'info');
    }).catch(() => {
      const st = useApp.getState();
      if (st.player.current?.videoId !== vid) return;
      errOrSkip();
    });
    return true;
  };

  // Conta un fallimento di riproduzione; al 3° consecutivo (nessun brano ha
  // suonato ≥30s nel frattempo) ferma il cascade: pausa + messaggio chiaro.
  // Ritorna true se il freno è scattato (il caller non deve chiamare next()).
  const notePlayFailure = (): boolean => {
    failStreak.current += 1;
    if (failStreak.current < 3) return false;
    failStreak.current = 0;
    const s = useApp.getState();
    if (s.player.playing) s.toggle();
    s.toast('Riproduzione in pausa — connessione o stream in difficoltà, riprova tra poco', 'err');
    return true;
  };

  const errOrSkip = () => {
    const s = useApp.getState();
    const vid = s.player.current?.videoId;
    // In pausa la coda non si muove da sola: un errore sul preload (es. coda
    // ripristinata col PC spento) marca il brano e basta — un Play esplicito
    // riproverà, altrimenti next() accenderebbe playing senza consenso.
    if (!s.player.playing) {
      if (vid) loadFailedVid.current = vid;
      s.toast('Anteprima non disponibile', 'err');
      return;
    }
    if (notePlayFailure()) return;
    if (s.player.queue.length > 1) {
      s.toast('Errore di riproduzione — passo al brano successivo', 'err');
      // Ri-controlla playing e vid: una pausa o un cambio brano dell'utente
      // negli 800ms non deve essere scavalcato dallo skip già programmato
      // (next → play riaccenderebbe playing da solo). Se la pausa ha fermato
      // lo skip sul brano fallito, marca il load per il retry al Play.
      setTimeout(() => {
        const s2 = useApp.getState();
        if (s2.player.playing && s2.player.current?.videoId === vid) { autoSkip.current = true; s2.next(); return; }
        if (!s2.player.playing && vid && s2.player.current?.videoId === vid) loadFailedVid.current = vid;
      }, 800);
    } else {
      s.toast('Errore di riproduzione', 'err');
    }
  };

  const onErr = (e: React.SyntheticEvent<HTMLAudioElement>) => {
    if (e.currentTarget !== el()) return;
    setLoading(false);
    const t = useApp.getState().player.current;
    if (!t) return;
    if (attemptHeal(t)) return;
    errOrSkip();
  };

  // Watchdog "stalled/waiting": lo stream diretto che si blocca a metà (rete
  // mobile ballerina, URL che smette di servire dopo la probe) emette stalled
  // ma MAI error → senza watchdog la UI resta su "playing" col tempo fermo.
  // 12s di grazia coprono seek e buffering normali; scaduto → heal/skip.
  const stallTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearStall = () => { if (stallTimer.current) { clearTimeout(stallTimer.current); stallTimer.current = null; } };
  const onStall = (e: React.SyntheticEvent<HTMLAudioElement>) => {
    const a = e.currentTarget;
    if (a !== el() || a.paused || !a.src) return; // solo l'elemento attivo che sta suonando
    if (stallTimer.current) return;
    stallTimer.current = setTimeout(() => {
      stallTimer.current = null;
      const s = useApp.getState();
      const t = s.player.current;
      if (!t || el() !== a || a.dataset.vid !== t.videoId || !s.player.playing) return;
      // Ancora fermo dopo 12s: niente error event arriverà — decido io.
      if (!attemptHeal(t)) errOrSkip();
    }, 12_000);
  };

  // Restart forzato dello STESSO brano (repeat 'all' su coda di un solo
  // elemento): store.next non passa da play() perché il videoId immutato non
  // ri-innesca l'effect di caricamento. Lo stream è già sull'elemento attivo:
  // basta riavvolgere e ripartire.
  useEffect(() => {
    const f = () => {
      const a = el();
      if (!a?.src) return;
      clearStall();
      a.currentTime = 0;
      setTime(0);
      void a.play().catch(() => {});
      pushMs(a);
    };
    window.addEventListener('mh-media-restart', f);
    return () => window.removeEventListener('mh-media-restart', f);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Watchdog di caricamento: srcOf risolto ma l'elemento non arriva mai a
  // loadedmetadata (host che accetta TCP e non risponde, URL morto lento) —
  // 30s poi heal/skip, invece di spinner infinito.
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => {
      const s = useApp.getState();
      const cur = s.player.current;
      if (!cur) return;
      if (!attemptHeal(cur)) errOrSkip();
      setLoading(false);
    }, 30_000);
    return () => clearTimeout(t);
  }, [loading]); // eslint-disable-line react-hooks/exhaustive-deps

  const inLib = cur && library.find((t) => t.videoId === cur.videoId);
  const curLiked = cur ? (inLib ? inLib.liked : !!remoteLiked[cur.videoId]) : false;

  // Lo skip come segnale negativo lo registra flushListen al cambio brano
  // (copertura di tutti i percorsi utente, non solo questo bottone) — qui
  // resta solo la navigazione, niente doppia registrazione.
  const skipNext = () => {
    next();
  };

  // Swipe-up sulla mini-bar (touch): apre la vista brano — gesto simmetrico
  // allo swipe-down che la chiude. Solo sw verticali netti e rapidi: tap e
  // scrub orizzontali non scattano mai.
  const swipeRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const onBarTouchStart = (e: React.TouchEvent) => {
    const t0 = e.touches[0];
    swipeRef.current = { x: t0.clientX, y: t0.clientY, t: Date.now() };
  };
  const onBarTouchEnd = (e: React.TouchEvent) => {
    const s = swipeRef.current;
    swipeRef.current = null;
    if (!s || !cur) return;
    const t0 = e.changedTouches[0];
    const dy = t0.clientY - s.y, dx = t0.clientX - s.x;
    if (dy < -55 && Math.abs(dx) < 45 && Date.now() - s.t < 600) setNpOpen(true);
  };

  return (
    <div onTouchStart={onBarTouchStart} onTouchEnd={onBarTouchEnd}
      className={`player-bar ${npOpen ? 'hidden' : 'flex'} h-20 items-center gap-4 px-4 shrink-0 relative
      max-md:h-[64px] max-md:px-2 max-md:gap-2 max-md:mb-[60px]
      before:absolute before:top-0 before:left-0 before:right-0 before:h-px
      before:bg-gradient-to-r before:from-transparent before:via-accent/40 before:to-transparent`}>
      {/* Due elementi audio: [0] e [1] si alternano a ogni crossfade */}
      {[0, 1].map((i) => (
        <audio key={i} ref={(r) => { elsRef.current[i] = r; }}
          onTimeUpdate={onTime}
          onLoadedMetadata={(e) => {
            if (e.currentTarget === el()) {
              setDur(e.currentTarget.duration); setLoading(false);
              if (pendingSeek.current > 0) { e.currentTarget.currentTime = pendingSeek.current; pendingSeek.current = 0; }
            }
            // Guadagno loudness: i download lo scrivono nella tabella al
            // momento della conversione, gli stream lo misurano in background
            // sul main — in entrambi i casi appena pronto livelliamo il volume.
            pollLoudness(e.currentTarget.dataset.vid, e.currentTarget);
          }}
          onPlaying={clearStall}
          onStalled={onStall}
          onWaiting={onStall}
          onEnded={(e) => { clearStall(); onEnded(e); }}
          onPause={clearStall}
          onError={(e) => { clearStall(); onErr(e); }} />
      ))}

      {/* Progresso sottile tappabile: solo mobile (la seek bar è nascosta) */}
      <div className="absolute top-0 left-0 right-0 h-2.5 md:hidden cursor-pointer z-10"
        onClick={(e) => {
          if (!dur) return;
          const r = e.currentTarget.getBoundingClientRect();
          const a = el();
          if (a) a.currentTime = Math.min(Math.max(0, dur - 0.5), Math.max(0, (e.clientX - r.left) / r.width * dur));
        }}>
        <div className="h-[3px] bg-gradient-to-r from-accent to-accent2 transition-[width] duration-300 ease-linear"
          style={{ width: `${dur ? Math.min(100, (time / dur) * 100) : 0}%` }} />
      </div>

      <div className="flex items-center gap-3 w-64 min-w-0 max-md:flex-1 max-md:gap-2">
        {/* Cambio brano: copertina crossfade+scale, titolo che scorre dal
            basso — popLayout tiene il layout fermo durante la dissolvenza */}
        <AnimatePresence initial={false} mode="popLayout">
          <motion.button key={cur?.videoId ?? 'none'} onClick={() => cur && setNpOpen(true)} disabled={!cur}
            initial={{ opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.7 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            title="Apri video e testo"
            className={`w-12 h-12 rounded-md bg-panel2 overflow-hidden shrink-0 flex items-center justify-center
              cursor-pointer hover:ring-1 hover:ring-accent/60 transition-shadow ${player.playing ? 'glow' : ''}`}>
            <CoverImg src={cur?.thumbnail} trackId={cur?.id} videoId={cur?.videoId}
              className="w-full h-full object-cover"
              icon={<Disc3 size={22} className={`text-dim ${player.playing ? 'spin-slow text-accent' : ''}`} />} />
          </motion.button>
        </AnimatePresence>
        <AnimatePresence initial={false} mode="popLayout">
          <motion.div key={cur?.videoId ?? 'none'} className="min-w-0 flex-1" onClick={() => cur && setNpOpen(true)} role="button"
            initial={{ opacity: 0, y: 7 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -7 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}>
            <div className="text-sm font-semibold truncate">{cur?.title ?? 'Il prossimo ascolto ti aspetta'}</div>
            <div className={`text-xs truncate ${loading && phaseLabel ? 'text-accent/80' : 'text-dim'}`}>
              {loading && phaseLabel ? phaseLabel : (cur?.artist ?? 'Nessuna traccia')}
            </div>
          </motion.div>
        </AnimatePresence>
        {cur && (
          <>
            <button onClick={() => toggleLike(cur)}
              className="text-dim hover:text-accent transition-colors"
              title={curLiked ? 'Togli dai preferiti' : 'Mi piace'}>
              <Heart size={16} fill={curLiked ? 'currentColor' : 'none'} className={curLiked ? 'text-accent' : ''} />
            </button>
            {/* Niente next() extra: dislike() rimuove il brano dalla coda e la
                rimozione del brano in riproduzione avanza già da sola — un next
                qui saltava ANCHE il brano rimpiazzo (doppio skip entro i 25s) */}
            <button onClick={() => dislike(cur)}
              className="text-dim hover:text-orange-400 transition-colors max-md:hidden" title="Meno così — passa al brano dopo">
              <ThumbsDown size={14} />
            </button>
          </>
        )}
      </div>

      <div className="flex-1 flex flex-col items-center gap-1.5 min-w-0 max-md:flex-none">
        <div className="player-controls flex items-center gap-4">
          <button onClick={toggleShuffle} title="Riproduzione casuale"
            className={`transition-colors max-md:hidden ${player.shuffle ? 'text-accent' : 'text-dim hover:text-txt'}`}>
            <Shuffle size={15} />
          </button>
          <button onClick={prev} aria-label="Brano precedente" className="text-dim hover:text-txt"><SkipBack size={18} /></button>
          <button onClick={toggle} disabled={!cur} aria-label={player.playing ? 'Pausa' : 'Riproduci'}
            className={`player-play rounded-full flex items-center justify-center hover:scale-105 transition-transform disabled:opacity-40 ${player.playing ? 'neon-play' : ''}`}>
            {loading ? <Loader2 size={18} className="animate-spin" /> : player.playing ? <Pause size={18} /> : <Play size={18} className="ml-0.5" />}
          </button>
          <button onClick={skipNext} aria-label="Brano successivo" className="text-dim hover:text-txt"><SkipForward size={18} /></button>
          <button onClick={cycleRepeat}
            title={player.repeat === 'one' ? 'Ripeti brano' : player.repeat === 'all' ? 'Ripeti tutto' : 'Ripetizione off'}
            className={`transition-colors max-md:hidden ${player.repeat !== 'off' ? 'text-accent' : 'text-dim hover:text-txt'}`}>
            {player.repeat === 'one' ? <Repeat1 size={15} /> : <Repeat size={15} />}
          </button>
          <button onClick={toggleCrossfade}
            title={player.crossfade ? 'Dissolvenza attiva: i brani si sfumano l\'uno nell\'altro' : 'Attiva la dissolvenza tra i brani'}
            className={`transition-colors max-md:hidden ${player.crossfade ? 'text-accent' : 'text-dim hover:text-txt'}`}>
            <Waves size={15} />
          </button>
        </div>
        <div className="w-full max-w-xl flex items-center gap-2 text-[11px] text-dim max-md:hidden">
          <span className="w-8 text-right">{fmt(time)}</span>
          <input aria-label="Posizione nel brano" type="range" min={0} max={dur || 0} step={0.5} value={time}
            style={{ '--range-pct': `${dur ? Math.min(100, Math.max(0, time / dur * 100)) : 0}%` } as CSSProperties}
            onChange={(e) => { const a = el(); if (a) a.currentTime = +e.target.value; }}
            className="flex-1 h-1 accent-accent cursor-pointer" />
          <span className="w-8">{fmt(dur)}</span>
        </div>
      </div>

      <div className="w-64 flex items-center justify-end gap-2 max-md:w-auto">
        {loading && <div className="eq"><i /><i /><i /><i /></div>}
        {streamWarn && !cur?.filePath && (
          <span className="text-[10px] font-medium text-amber-400/90 whitespace-nowrap flex items-center"
            title={streamWarn === 'cascade'
              ? 'Le fonti YouTube stanno fallendo di continuo: se puoi, scarica i brani che ti servono'
              : "Protezione anti-bot di YouTube non attiva: gli stream diretti possono interrompersi a metà brano"}>
            <TriangleAlert size={13} className="md:hidden shrink-0" />
            <span className="max-md:hidden">stream a rischio</span>
          </span>
        )}
        {cur && (
          <button onClick={() => (inLib ? addToCd(inLib) : void downloadToCd(cur))}
            title={inLib ? 'Aggiungi al CD' : 'Scarica e aggiungi al CD'}
            className="text-xs px-2 py-1 rounded bg-panel2 hover:bg-line text-dim hover:text-accent transition-colors max-md:hidden">
            + CD
          </button>
        )}
        <button onClick={toggleRadio}
          title={player.radio ? 'Radio attiva: a fine coda continua con brani simili' : 'Attiva la radio infinita'}
          className={`transition-colors max-md:hidden ${player.radio ? 'text-accent' : 'text-dim hover:text-txt'}`}>
          <Radio size={16} />
        </button>
        <SleepTimer />
        {cur && (
          <button onClick={() => setNpOpen((v) => !v)}
            title={npOpen ? 'Chiudi vista brano' : 'Video e testo del brano in riproduzione'}
            className={`transition-colors max-md:hidden ${npOpen ? 'text-accent' : 'text-dim hover:text-txt'}`}>
            <ChevronUp size={17} />
          </button>
        )}
        <button onClick={() => setQueueOpen((v) => !v)} title="In coda" aria-label="Apri la coda"
          className={`relative transition-colors ${queueOpen ? 'text-accent' : 'text-dim hover:text-txt'}`}>
          <ListMusic size={17} />
          {player.queue.length > 1 && (
            <span className="absolute -top-1.5 -right-1.5 min-w-3.5 h-3.5 px-0.5 rounded-full bg-accent text-white text-[8px] font-bold leading-[14px] text-center md:hidden">
              {player.queue.length > 99 ? '99' : player.queue.length}
            </span>
          )}
        </button>
        {/* EQ visibile anche su mobile: è lì che serve in auto. Su APK vecchi
            (senza relay nativo) il pannello si apre ma segnala il limite. */}
        <button onClick={() => setEqOpen((v) => !v)} title="Equalizzatore"
          className={`transition-colors ${eq.enabled && eqOk ? 'text-accent' : 'text-dim hover:text-txt'}`}>
          <SlidersHorizontal size={16} />
        </button>
        {/* Il muto resta visibile ANCHE su mobile: è l'unico stato che può
            azzerare l'audio — se non si vede non si può riattivare. Lo slider
            resta desktop-only: su telefono il cursore è nella vista brano. */}
        <button onClick={() => setMuted(!muted)} aria-label={muted ? 'Riattiva audio' : 'Disattiva audio'}
          title={muted ? 'Riattiva audio' : 'Disattiva audio'} className={`hover:text-txt ${muted ? 'text-accent' : 'text-dim'}`}>
          {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
        </button>
        <input aria-label="Volume" type="range" min={0} max={1} step={0.05} value={muted ? 0 : player.volume}
          style={{ '--range-pct': `${muted ? 0 : player.volume * 100}%` } as CSSProperties}
          onChange={(e) => {
            setMuted(false);
            setVolume(+e.target.value);
            const a = el(); if (a) a.volume = +e.target.value;
          }}
          className="w-24 h-1 accent-accent cursor-pointer max-md:hidden" />
      </div>

      <AnimatePresence>
        {queueOpen && <QueuePanel onClose={() => setQueueOpen(false)} />}
        {eqOpen && <EqPanel onClose={() => setEqOpen(false)} />}
      </AnimatePresence>
      {/* Portal su <body>: il backdrop-blur della barra renderebbe 'fixed' relativo
          alla barra stessa (altezza zero) — il pannello deve coprire la finestra */}
      {createPortal(
        <AnimatePresence>
          {npOpen && cur && (
            // Boundary suo: un errore nella vista brano chiude lei, non tutta l'app.
            <ScreenErrorBoundary>
              <NowPlaying cur={cur} time={time} dur={dur} playing={player.playing}
                onClose={() => setNpOpen(false)}
                onSeek={(t) => { const a = el(); if (a) { a.currentTime = t; setTime(t); } }} />
            </ScreenErrorBoundary>
          )}
        </AnimatePresence>,
        document.body)}
    </div>
  );
}
