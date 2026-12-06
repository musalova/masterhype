# MasterHype — note per agenti

## Git / CI

- Repo pubblico `github.com/musalova/masterhype`, branch `main`, remote `origin`
  già configurato. Commit con identità `-c user.name=musalova
  -c user.email=musalova@users.noreply.github.com` (nessun user.name globale
  configurato sulla macchina). Push: `git push origin main` usa Git Credential
  Manager (login OAuth di `musalova`, scope `gist, repo, workflow` → può
  pushare anche `.github/workflows/`). git NON legge `GH_TOKEN`: quella PAT
  (scope `public_repo`) serve solo alle API GitHub di `release.mjs` — e anche
  il token OAuth di GCM va bene in sua vece (scope `repo` = Contents:RW), se
  la PAT dedicata è fine-grained senza quel permesso.
  Verifica scope senza stampare il token: `git credential fill` → header
  `X-OAuth-Scopes` di `api.github.com/user`.
- NON in git (vedi `.gitignore`): `resources/bin/*.exe` (yt-dlp/ffmpeg/
  ffprobe/BurnHelper — ffmpeg+ffprobe >100MB file, oltre il limite GitHub;
  fonti in README), `android/keystore.properties` + `android/keystore/`
  (PASSWORD DI FIRMA IN CHIARO — esposte, chiunque pubblica APK come noi),
  `release/`, `out/`, `build/apk/`.
- CI: `.github/workflows/ci.yml` (windows-latest): `npm ci` → `tsc --noEmit`
  → `vitest run` → `electron-vite build`; job parallelo `android-compile`
  (JDK 21 temurin + `gradlew :app:compileReleaseJavaWithJavac`).

## Statistiche d'ascolto (0.5.28+)

- `library.listenStatsWindow(u, days, shift)` = aggregazione interna su finestra
  [end−days, end); `listenStats` (retrocompat) e `listenStatsCompared` (+
  prevMinutes/prevPlays della finestra precedente equivalente, handler
  `lib:listen-stats`) la wrappano. Regole da NON regredire: contano SOLO
  complete(1)/partial(0.5) — i 'play' sono avvii, non ascolti; i minuti sono i
  `played_s` reali; i brani si aggregano per `trackBaseKey` (Live/Remaster si
  sommano); genere da events.genre con fallback tracks.genre via track_id;
  scoping user_id sempre. days=0 = da sempre (nessun confronto precedente).
  Renderer: StatsView (overlay dalla riga statistiche della Home). Test:
  tests/listen-stats.test.ts.
- **Statistiche offline-first (0.5.29+, NON regredire)**: ogni gesto
  listen/skip/like passa dagli hook di store.ts in `localStatsLog.ts` —
  log a rotazione per-utente `mh-statslog:u<id>` (FIFO cap 1200, voci
  compatte). Offline, remoteApi.listenStats aggrega il log con la STESSA
  semantica del PC (listenClass applicata all'aggregazione: il log conserva
  il rapporto grezzo playedS/durationS — mai pre-classificare all'append)
  e lo fonde via `mergeStats` con la snapshot per-finestra
  `mh-listenstats-snap:u<id>:<days>` ({at, stats}) scritta a ogni risposta
  online. Invariante anti-doppio-conteggio: nel merge entrano SOLO le voci
  del log con ts > snap.at (ciò che era già arrivato al PC non si ripete);
  la zona grigia (voci pre-snapshot non ancora drenate) si perde —
  sottostima accettata e documentata, MAI risolverla includendole (è un
  doppio conteggio certo). Offline il confronto prevMinutes/prevPlays si
  scarta (non componibile) e il risultato porta `partial: true` — la UI lo
  dichiara. Parità test: tests/local-stats-log.test.ts.
- `directWarmup()` (direct.ts): al boot in standalone precarica il chunk
  youtubei.js — solo il codice, la sessione Innertube resta pigra (costa
  richieste vere). Non chiamarla in remoto pairato: 4G è prezioso.

## Comandi

- `npm run dev` — avvia in sviluppo (rimuove `ELECTRON_RUN_AS_NODE` via `scripts/run.mjs`)
- `npm run build` / `npm run build:win` — build / installer NSIS
- `npm run release` — release completa: APK (versionCode +1) → EXE con l'APK
  dentro → `release/feed/` + **publish su GitHub Releases** (repo
  `musalova/masterhype`, release `vX.Y.Z` con i 5 asset del feed; token usati
  in cascata — `GH_TOKEN` (PAT Contents:RW) poi fallback automatico sul token
  OAuth di Git Credential Manager, `GH_REPO` per override; upload asset via curl
  per file >64MB — fetch/undici muore a ~300s su un EXE da 250MB). Il feed pubblico è
  `…/releases/latest/download/` (= `DEFAULT_UPDATE_FEED`, cablato nell'app:
  update out-of-box). `MH_FEED_DIR=<dir>` copia il feed anche altrove (share/mount server)
  **A OGNI bump di versione** aggiungere una voce in `src/shared/whatsnew.json`
  (bullet in italiano SEMPLICE, cosa migliora per l'utente — mai tecnicismi):
  WhatsNewCard li mostra una volta dopo l'update (versione corrente vs
  `mh-seen-version`) e build-android li scrive in `app-update.json` → notes
  (la card di aggiornamento li mostra anche prima di installare)
- `npx tsc --noEmit` — typecheck
- `npx vitest run` — test (TUTTI offline/deterministici: niente fetch reali a
  YouTube/Deezer/iTunes/MusicBrainz nella suite di default — CI compresa)
- `npm run test:live` — i test di RETE reali (assistant-live/assistant-prompt):
  sono gated da `describe.skipIf(!process.env.MH_LIVE)`; lo script imposta
  `MH_LIVE=1`. Regola: ogni test che tocca rete esterna va dietro lo stesso
  gate o deve mockare `fetch`/`sources`/`ytmusic` (tutti offline/deterministici: nessuna chiamata di rete)
- `npm run test:live` — test di rete VERI (Deezer/YouTube Music): sono gated via
  `describe.skipIf(!MH_LIVE)` nei file `tests/assistant-live|assistant-prompt`,
  questo script li forza con `MH_LIVE=1`. Flaky/rate-limitabili per natura: mai
  in CI. `node scripts/test-live.mjs <file>` per un solo file.
- `node scripts/make-icon.mjs` — rigenera TUTTE le icone dal logo sorgente `logo/oplay.svg`
  (simbolo OPLAY anello aperto + Play neon: TILE 84,84 lato 1880; ≤32px TIGHT 290,290 lato 1468): `build/icon.ico` multi-size (≤32px crop stretto), `resources/icon.png`, `public/icon-192/512.png` (+ copia in assets APK),
  mipmap Android square/round/`ic_launcher_foreground` (disco sfumato 72%, safe zone 66%),
  splash Android `drawable-*/splash.png` (disco su #0c0a10). `Logo.tsx` e la splash di
  `index.html` usano `./icon-*.png` (path RELATIVI: il desktop carica via file:// —
  `/` assoluto punterebbe alla root del filesystem!) — MAI SVG duplicati del logo
- `node scripts/make-installer-art.mjs` — rigenera le bitmap NSIS `build/installerSidebar.bmp` + `installerHeader.bmp` (logo raster composto via sharp)
- Test UI runtime: lancia `electron out/main/index.js --remote-debugging-port=9222` e usa `scripts/cdp-test.mjs` (helper `ev`/`sleep`/`close`) per valutare JS nel renderer
- `npm run test:e2e` — smoke test CDP su tutte le schermate
- `npm run build:android` — APK Capacitor **release-firmato** se esiste `android/keystore.properties`
  (altrimenti debug + warning — vedi "Firma APK"), JDK 21+: auto-rileva il JBR di Android Studio; SDK in `%LOCALAPPDATA%\Android\Sdk`
- `npm run test:remote` — e2e del client remoto: serve un Chrome con `--remote-debugging-port=9223` aperto su `http://<ip-pc>:48484/?token=<token>`
- `node scripts/audit-offline-boot.mjs` — test Chrome del boot a PC morto (tempo ready, banner, fail-fast, diretto)
- `node scripts/audit-apk-full.mjs [--install] [--dead-conf]` — verifica APK completa su device USB/emulatore via adb+CDP (boot, modalità autonoma, audio reale, selftest)
- `node scripts/audit-apk-away.mjs` — scenario "fuori casa": PC morto + rete → boot, ricerca diretta, stream/play, download sul telefono, playback offline (aereo) del blob
- `node scripts/audit-apk-remote.mjs [--base … --token …]` / `audit-apk-media.mjs` — audit API via PC reale / servizio media nativo (foreground, tasti hardware, schermo spento)
- `src/renderer/src/selftest.ts` — auto-test in-app (Impostazioni → "Verifica dispositivo"): gira codice VERO (IndexedDB, CapacitorHttp, <audio> canplay) e funziona sul telefono senza adb
- `node scripts/audit-standalone.mjs` — audit CDP modalità senza PC (gate, migrazione :u1)
- `node scripts/audit-parity.mjs` — audit CDP parità completa (playlist offline, drain
  reale con `MH_PC`/`MH_TOKEN` verso un server di test, backup device, schermate senza PC)
- `node scripts/audit-stations-v2.mjs` — audit motore stazioni v2 su user-data-dir
  ISOLATO (sicuro mentre l'app installata gira): pertinenza gusti, filtri fuzzy, seed ~30%, rec:next

## Architettura

- `src/shared/types.ts` — tipi + canali IPC (fonte di verità dei contratti)
- `src/shared/taste.ts` — UNICA fonte per normalizzatori (`normText`/`normTag`),
  chiavi brano (`trackKey` esatta / `trackBaseKey` fuzzy), `baseTitleOf`, pesi
  segnali (`signalWeight`), classificazione ascolti (`listenClass`/
  `listenTasteWeight`), decadimento (`decayedWeight`, half-life 45gg pos/90gg
  neg), replay dei segnali (`foldTasteSignals` = semantica esatta di bumpTaste:
  decade-poi-somma, ri-ancora), tabella affinità brano (`AFFINITY_WEIGHT`/
  `affinityOf`, half-life 40gg), annullamento play→skip (`annulPlaysForSkips`,
  finestra `SKIP_ANNUL_WINDOW_MS`) e conteggio negativi decaduto
  (`negUnitWeight`/`negBuried`/`NEG_SKIP_FLOOR`/`NEG_HALF_LIFE_DAYS` +
  macchina a stati `negCountStep`/`negCountAt` per la compattazione).
  Importato da main (engine/library/recommend/
  telemetry) E renderer (localData/offlineRec/store) + ytparse: la parità
  PC↔telefono è strutturale. MAI ricopiare una regex di normalizzazione o una
  costante di peso/decadimento altrove — i test golden in
  `tests/taste-parity.test.ts` + `tests/taste-fold.test.ts` bloccano derive su
  entrambi i lati.
  **Invariante skip→play (NON regredire)**: il renderer registra SEMPRE il
  play alla prova di audio (≥1s suonati) e lo skip in flushListen se il brano
  è abbandonato <50% — senza annullamento il saldo netto di uno
  skip era ZERO e `negativeTracks` (skips>plays) non scattava MAI. Il PC
  cancella il play accoppiato dentro recordEvent (compensando il peso
  DECADUTO al ts del play già applicato a artista/tag/genere, revertando il
  play_count e decrementando le co-occorrenze mediate dal play cancellato —
  sia la coppia col predecessore sia quella col successore); il
  telefono applica `annulPlaysForSkips` al log pendente prima di gusti,
  conteggi negativi e co-ascolti. Uno skip manuale vale −1 NETTO.
  **Finestra adattiva**: lo skip porta `playedS` (secondi suonati) end-to-end
  (flushListen → store.recordRemote meta → coda/drain/live →
  markSkipped/recordRemoteEvent → annulPairedPlay) e la finestra diventa
  `max(300s, playedS+30s)` — gli skip a metà di brani lunghi (>10min)
  annullano il play anche oltre i 300s fissi. L'hide da menu non porta
  playedS (resta la finestra fissa: caso limite accettato, saldo −1 invece
  di −2 solo su tracce >5min). skipGuard (consume-once, 10s) sopprime lo
  skip di abbandono sul brano appena nascosto/dislikato: il gesto vale −2,
  non −3.
  **Invariante timestamp (NON regredire)**: gli eventi/listen/like accodati
  offline portano il `ts` del gesto e il drain lo CONSERVA fino a
  recordEvent/recordListen/likeRemote — prima veniva strippato e tutto si
  ancorava all'ora del drain: contesto orario falsato, co-occorrenze
  avvelenate (tutto nello stesso minuto = stessa sessione), decadimento
  ripartito dal drain. Il `ts` controlla: ora/giorno per i contextBoosts,
  finestra 30min dei co-ascolti, ancora del decadimento, ordering.
  `localData.trackBaseKey`/`engine.normArtist`/`ytparse.normTxt` sono alias di
  compatibilità verso il condiviso.
  `cleanTitle(title, artist)` è l'UNICO punto di pulizia titoli da upload YT
  ("(Official Video)", "[Lyrics]", " - 4K", prefisso "Artista - "): applicato
  in ytparse.toTrack, library.rowToTrack/remoteLikes/recentlyPlayed e
  recommend.addCand → display, nomi file, tag MP3 e CD-Text ereditano gratis.
  Le chiavi NON la usano (trackKey/baseTitleOf normalizzano da sé).
- `src/main/` — processo main Electron: `db.ts` (node:sqlite — schema fresco nel
  blocco CREATE; **migrazioni ordinate via `PRAGMA user_version`**: un passo
  pubblicato in `MIGRATIONS` non si modifica mai, i fix sono passi nuovi in
  coda; ogni passo idempotente+transazionale. Manutenzione a ogni boot:
  `wal_checkpoint(TRUNCATE)` sempre, pruning 1×/giorno (marcatore
  `prefs 'sys:last-prune'`): `events` tipo play/partial/complete >18 mesi potati
  — NESSUNA eccezione per negativeTracks: il conteggio è decaduto (half-life
  90gg, contributo <0.01 oltre ~598gg ignorato) e a 18 mesi un evento pesa
  ~0.015 contro una soglia di 1.5 — conservarli non cambierebbe alcun esito;
  segnali espliciti (like/skip/hide/download/
  burn/unlike) mai potati = memoria gusti; `artist_cooc`/`usage` potati a 18 mesi
  dallo ts; `devices` con `user_id` NULL e `COALESCE(last_seen,created_at)`
  >30gg potati (pairing abbandonati: l'orfano non resta valido per
  `device:claim` né sporca la lista — un device slegato ma ancora vivo non è
  orfano); VACUUM solo se il pruning ha cancellato righe), `settings.ts`, `ipc.ts`, `services/`
- `src/main/services/` — `ytmusic.ts` (youtubei.js), `downloader.ts` (yt-dlp+ffmpeg), `library.ts`,
  `sources.ts` (Deezer/Last.fm/Spotify), `recommend.ts` (scoring+assistente), `trends.ts`, `burner.ts`.
  **Invariante `taste_profile`**: `weight` è il peso "a `updated_at`" — OGNI
  scrittura (bumpTaste, importBackup) decade prima il peso memorizzato fino a
  ora via `decayedWeight` (shared/taste.ts, UNICA formula: half-life 45gg
  positivi / 90gg negativi) POI somma il delta e ri-ancora `updated_at`. I
  delta di segnali offline datati decadono fino al LORO ts, non al drain.
  `negativeTracks` conta su TITOLO BASE (trackBaseKey) — gli skip di "Song" e
  "Song (Live)" si sommano: una versione alternativa non azzera il contatore.
  **Conteggio DECADUTO (invariante, NON regredire)**: ogni skip/hide/play pesa
  `negUnitWeight(ts)` = 2^(−età/90gg) — sepolto se `sk ≥ NEG_SKIP_FLOOR (1.5)`
  E `sk > pl` (`negBuried`). Perdono nel tempo (i rifiuti vecchi sbiadiscono:
  due skip di un anno fa non tengono più il brano sepolto per sempre) E per
  contro-prova (i play contano quanto gli skip dello stesso periodo). La
  stessa identica regola vale sul telefono (localData.localSkipKeys: cache PC
  + compattato localAgg + coda live) e dentro la compattazione (macchina a
  stati negCountStep/negCountAt: piegare una fetta e riprendere dopo dà il
  fold unico esatto). Prima erano interi all-time: la soglia non perdonava mai.
  Nota: la cache PC `mh-neg-cache` porta le chiavi sepolte allo snapshot — il
  telefono le onora così come sono finché non risincronizza (approssimazione
  accettata: un brano appena perdonato dal PC resta sepolto offline fino al
  prossimo contatto).
  I play offline drenati incrementano `play_count` come quelli locali. Sommare il delta
  al grezzo e resettare il ts resuscita al 100% il peso storico non decaduto —
  bug risolto, NON reintrodurlo (regressione in tests/taste-decay.test.ts).
  Anche exportBackup scrive i pesi decaduti (vista tasteProfile) e l'import
  decade il backup per la sua età (`exportedAt`).
- **Audio non distruttivo**: i download NON cuociono loudnorm/silenceremove nel
  file — `normalizeAudio` misura `input_i` del sorgente e scrive il guadagno nei
  tag `replaygain_track_gain`/`r128_track_gain` + tabella `loudness`; il renderer
  applica il gain a runtime (gainMap in PlayerBar, come per gli stream).
  `trimSilence` è OFF di default (distruttivo: taglia intro voluti; i gap CD li
  gestisce il burning). MAI reintrodurre filtri audio permanenti nel file.
- `src/preload/index.ts` — contextBridge `window.masterhype`
- `src/renderer/` — React + Tailwind v4 + Framer Motion + zustand (`store.ts`;
  chiavi/prefs persistite in `storePersist.ts`, blob track in `trackFetch.ts`)
- `tools/BurnHelper.cs` — C# 5 max! (compilato col csc.exe di sistema .NET 4.0): IMAPI2 audio CD + data CD.
  **Rilevamento disco**: `CurrentMediaStatus` restituisce flag `IMAPI_FORMAT2_DATA_MEDIA_STATE`
  (BLANK=2, OVERWRITE_ONLY=1, APPENDABLE=4, FINAL_SESSION=8, poi DAMAGED/ERASE_REQUIRED/
  WRITE_PROTECTED/FINALIZED/UNSUPPORTED da 0x400 in su). MAI testare `status & 1` come "blank"
  (è OVERWRITE_ONLY: un CD-R vergine=2 risulta non-blank — bug reale). `mediaBlank` =
  BLANK|OVERWRITE_ONLY; `mediaState` esporta lo stato decodificato per la UI.
  mediaType è numerico IMAPI_MEDIA_TYPE (2=CD-R, 3=CD-RW) → mappato a stringa in ListDrives.
  **Pre-flight anti-coaster**: burner.ts misura i settori WAV reali (non i metadati)
  vs `freeSectors` del drive e ri-valida present/blank subito prima di scrivere;
  BurnHelper rifà lo stesso check dentro (TAO: `TotalSectorsOnMedia`; DAO: ultimo
  lead-out da READ DISC INFO bytes 17-19; data: `TotalBlocks` dell'immagine).
  `burn:start` fallisce se anche UN SOLO id non si risolve (mai dischi parziali silenti).
  Il data CD fa pre-flight dei byte REALI (`dataCdImageBytes`: settori 2048 + overhead ISO)
  contro `freeSectors` PRIMA dello staging — BurnHelper resta la verifica finale, non la
  prima scoperta dell'overflow. La stima Audio CD della UI è zero a tracklist vuota:
  lead-in/out entrano solo col primo brano (`audioCdMinutes`).
  Staging CD MP3: nomi `NN - Artista - Titolo.mp3` (ordine preservato, alfabetico
  sull'autoradio), dedup su collisioni di caratteri rimossi, hardlink→copia fallback.
  `pendingCd` (store) è un Set persistito per-utente (`mh-cd-pending:u<id>`, legacy migrata): il drain al boot/reconnect
  completa gli "aggiungi al CD" di download finiti mentre l'app era chiusa;
  **CD-Text via SPTI/DAO** (SAO + SEND CUE SHEET + WRITE(10) subcanali R-W nel lead-in, porting da cdrdao
  GenericMMC.cc/CdTextEncoder.cc). Comandi extra: `dao-probe` (test SPTI), `cdtext-dump` (dump pack per test).
  Motore a cascata: DAO+CD-Text -> DAO audio-only (lead-in/gap generati dal drive) -> IMAPI2 TAO.
  **Cancellazione CD-RW = stessa protezione della scrittura (NON regredire)**: la full erase
  dura 20-40 min → eraseDiscInner chiama burnStart() (powerSaveBlocker) e in finally
  blockerStop()+osNotify con testo erase MAI "masterizzato"; senza il blocco una
  sospensione a meta rovina il disco. Progress REALE via connection point
  DDiscFormat2EraseEvents (elapsed/total secondi → percent+etaS, fase 'erase'):
  EraseMedia blocca il thread STA ma IMAPI pompa i messaggi e gli eventi arrivano;
  se il sink non si aggancia resta il messaggio statico (fallback, niente crash).
  Capacita drive in %LOCALAPPDATA%MasterHypeurn-caps.txt (line-based "id|cap=0|1").
  VERIFICATO FUNZIONANTE su MATSHITA UJ8C0: DAO audio-only masterizza e finalizza (TOC verify ok);
  IMAPI2 TAO e rotto su quel drive/OS (E_IMAPI_DF2TAO_STREAM_NOT_SUPPORTED), CD-Text rifiutato
  (slimline senza subcanali R-W). Sense 02/04/08 = drive in long-write post-cue abortito -> attesa. Ricompilare:
  `csc -target:exe -platform:anycpu -optimize+ -out:resources\bin\BurnHelper.exe tools\BurnHelper.cs`
- `resources/bin/` — yt-dlp.exe, ffmpeg.exe, ffprobe.exe, BurnHelper.exe
  (`services/updater.ts` auto-aggiorna yt-dlp 1×/die in userData/bin:
  verifica l'hash in `SHA2-256SUMS` della release PRIMA di installare —
  download corrotto/CDN manomesso → update saltato, mai exe non verificato)

## Multi-utente (profili)

- Ogni dato "personale" è scope-ato per `user_id` lato server: events, playlists,
  burned_cds, taste_profile, remote_likes, track_likes (like per utente su tracce
  condivise), prefs (`u<id>:mh-pref-*`), search_picks (`u<id>|<query>`).
  I file MP3/`tracks` restano CONDIVISI tra i profili — `listTracks(u)` risolve
  `liked` via subquery EXISTS su track_likes.
- **Tutti gli handler in `handlers.ts` ricevono `u` come PRIMO argomento**, iniettato
  dal chiamante: ipc.ts passa `desktopUser()` (settings.currentUser validato),
  remote.ts il profilo AUTENTICATO dal token (vedi sotto). MAI fidarsi di
  un user_id negli args del client. Chi ignora `u` lo dichiara `_u` comunque.
- **Auth remota a due livelli** (`authed()` in remote.ts, tabella `devices`,
  servizio `services/devices.ts`):
  · **codice condiviso** (`settings.remoteToken`, Impostazioni → Telefono) =
    credenziale ADMIN/bootstrap: vive sul PC, non si conserva sui telefoni né
    viaggia più nel QR (che ora porta un codice monouso, vedi Pairing). Da
    remoto può leggere qualsiasi profilo via `X-MH-User` (compatibilità +
    admin) e usare i canali admin-only (`device:*`, `users:remove/rename`,
    `pairing:open`, `pairing:code`).
  · **token per device** (192bit, nel DB solo sha256) mintato da `/pair` o
    `device:register`: legato a UN `user_id`. Il profilo della richiesta è il
    BINDING — `X-MH-User` viene IGNORATO; la risposta porta `X-MH-Bound-User`
    così il client ri-allinea `conf.user` se il PC ha riassegnato il device.
    `user_id NULL` = pairato ma non associato: può solo `users:list`/`users:create`
    (BOOTSTRAP_CHANNELS) e `device:claim`. Gli orfani inattivi >30gg vengono
    potati dalla manutenzione (un pairing abbandonato non resta valido). Un
    device non legato che chiama un
    canale dati con `X-MH-User` valido fa claim IMPLICITO (compatibilità con
    client pre-claim: stesso livello di fiducia, il token l'ha già consegnato
    il pairing autorizzato dal PC). Ogni uso è contato in `usage` come
    `implicit-claim` — quando resta a zero nel report il ramo è eliminabile.
  · **claim/rebind**: il primo claim è libero; ri-legare un device già associato
    richiede la finestra «Accoppia telefono» aperta sul PC (403 altrimenti → il
    renderer mostra l'attesa e riprova con `watchClaimWindow`) oppure l'admin
    via `device:setUser`. Revoca = `device:revoke` (DELETE dalla tabella → 401).
    Eliminare un profilo slega i suoi device (`unbindUserDevices`) → tornano
    "da associare", NON ri-pairing.
- `users:setCurrent` è desktop-only (NON nella mappa handlers → 404 da remoto);
  il profilo di un dispositivo remoto è il binding del suo token — `conf.user`
  sul client è solo cache/UI, riallineata da `X-MH-Bound-User`.
- Header `X-MH-User` inesistente/non numerico → 401 'profilo non valido' sulle
  chiamate dati COL CODICE CONDIVISO (il client mostra la SCELTA PROFILO
  conservando il pairing — flag 'mh-pick-profile', NON resetToPairing); header
  assente → primo profilo esistente (id=1 è eliminabile: ripiego come
  desktopUser, mai utente fantasma). Con un device token l'header non vale niente.
  ECCEZIONE: `/api/info` (probe di salute) NON valida il profilo — un client con
  profilo stale deve comunque rilevare che il PC è vivo.
- Lista profili VUOTA dal gate (server legacy senza users:* → 404 → []) →
  fallback compatibilità: si entra come profilo 1, mai vicolo cieco.
- SSE morto ≠ API morta: `es.onerror` NON marca offline (reti mobili tagliano
  le connessioni lunghe) → chiude + scheduleReconnect → il probe /api/info
  decide. `setOnline(false)` solo quando TUTTI gli indirizzi (base+alts)
  falliscono. Watchdog 8s su EventSource in CONNECTING (TCP aperto, mai OPEN).
  `call()` su errore di rete fa setOnline(false) + retryNow() (recovery kick).
  Rate-limit sui fallimenti di auth (`authThrottled` in remote.ts): >30 401/min
  per IP → 429 (401 infiniti gratuiti = brute-force/revoked-loop amichevoli).
  prefsSet rifiuta chiavi fuori da `^mh-pref-[a-z0-9-]{1,48}$` e valori >256KB
  (la queue reale arriva a ~100KB).
  **Segreti mai via API** (`remoteGuards.ts`): `SECRET_SETTINGS` =
  `remoteToken`/`spotifyClientSecret`/`spotifyRefreshToken`/`lastfmApiKey`
  redatti a `REDACTED` ('••••••••') su `settings:get` E sul broadcast SSE
  `settings:event` per TUTTI i remoti, admin incluso (un telefono non deve
  ritrovarsi il codice admin in `mh-settings-cache`). Il placeholder è
  strippato in `sanitizeRemoteSettings` — un salva-impostazioni dal telefono
  non può sovrascrivere il segreto vero col placeholder. `remote:info`
  (espone `token` per il QR desktop) è in `ADMIN_ONLY_CHANNELS`. Se si
  aggiunge un campo segreto a Settings va messo in SECRET_SETTINGS.
- Timeout per-canale (`CALL_TIMEOUTS` in renderer/remote.ts): 10s default decide
  "PC morto"; i canali che fan-out sul PC (search 40s, rec:*/trends 45s,
  assistant 60s, yt:* dettagli 30s) hanno budget proprio. Su timeout il catch fa
  un probe /api/info prima di marcare offline: PC vivo → la chiamata fallisce
  SOLA (niente banner, niente fallback diretto ytCall); PC muto → offline+retry.
- Installer NSIS: l'app è tray-resident (la X nasconde) → `build/installer.nsh`
  (taskkill /F /IM MasterHype.exe in customInit/customInstall/customUn* macros)
  o l'installer trova i file bloccati e fallisce.
- Firma EXE: `signtoolOptions.certificateSubjectName: MasterHype` in
  electron-builder.yml → cert self-signed `CN=MasterHype` in
  `Cert:\CurrentUser\My` (EKU code-signing, scade 10/2031, thumbprint
  376BF05B…9389). Dà publisher name + timestamp DigiCert, NON toglie
  SmartScreen (cert CA o Azure Trusted Signing servirebbero). Ricrearlo:
  `New-SelfSignedCertificate -Type Custom -Subject 'CN=MasterHype'
  -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy Exportable
  -KeySpec Signature -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm sha256
  -NotAfter (Get-Date).AddYears(5) -TextExtension
  @('2.5.29.37={text}1.3.6.1.5.5.7.3.3','2.5.29.19={text}')`. Senza la
  sezione signtoolOptions electron-builder ≥26.18 salta la firma in silenzio.
- Canali che agiscono sul PC fisico sono bloccati da remoto (deny-list in remote.ts):
  `lib:import` (path arbitrari), `sys:openFolder` (finestre Explorer sull'host).
- Eliminare un profilo: vietato il proprio (guard handler) e l'ultimo rimasto
  (guard servizio). `deleteUser` pulisce TUTTE le tabelle personali + prefs/picks.
- Renderer: `myUserId()` in remote.ts (conf.user su remoto, 'mh-user' su desktop).
  `store.setUser` sequenza obbligata: pushDirty → **claimProfile (device:claim —
  su remoto lo switch è AUTORIZZATO dal server; 'window' → watchClaimWindow
  attende la finestra «Accoppia»)** → archiveDirtyValues → clearLocalPrefs
  → setLocalUserId → api().users.setCurrent → reload. Le code pendingSync e le cache
  (likes/playlists/home) sono namespacizzate `:u<id>`; i valori dirty non partiti
  si archiviano in `mh-dval:u<id>:*` e tornano al prossimo login di quel profilo.
- Gli eventi prefs broadcast portano `u`: filtrati ANCHE server-side — un device
  SSE registrato come `uid` non riceve i broadcast con `u≠uid` (admin vede tutti,
  device non associato solo quelli senza `u`).
- Conf remota (`RemoteConf`): `devBound` marca il token come per-device —
  `ensureDeviceToken()` al boot converte una conf salvata col codice condiviso
  (legacy) in device token via `device:register`+`device:claim`. `remoteIsAdmin()`
  pilota la UI admin-only (rinomina/elimina profili, lista device).
- Audit: `node scripts/audit-users.mjs <token>` (isolamento API + device token,
  ~37 check) + `node scripts/audit-users-ui.mjs` (switch profilo via CDP, 11 check).

## Remoto / Android

- Il PC è il server di casa: `src/main/remote.ts` (HTTP :48484, CORS aperto — l'auth
  è il token: codice condiviso admin `settings.remoteToken` OPPURE token per-device
  dalla tabella `devices`, vedi Multi-utente) e `src/main/handlers.ts` = mappa condivisa IPC↔HTTP
- **Niente TLS su LAN — scelta documentata**: traffico in chiaro su 0.0.0.0.
  TLS self-signed sarebbe PEGGIO: cert warning che allenano a cliccare "ignora",
  e WebView richiederebbe onReceivedSslError-bypass (pinning impossibile: IP
  variabile). WPA2/3 cifra già in aria; resta scoperto un attaccante STESSA-
  RETE — mitigazioni deliberate: token PER-DEVICE revocabili (un token sniffato
  vale solo per UN profilo, finché la riga esiste: `device:revoke`/`revokeAll`
  in Impostazioni → "Scollega tutti"), codice condiviso rotabile a caldo
  ("Rigenera" — `authed()` rilegge le settings a ogni request, niente restart),
  QR monouso, token mai nelle URL (proxy SW /__pc/*). Se serve confidenzialità
  vera fuori casa: Tailscale (già supportato, è una VPN cifrata) —
  `remoteViaTailscale()` riconosce un base nel CGNAT 100.64/10 e la riga
  "Questo dispositivo" in Impostazioni lo dichiara all'utente.
  (NON duplicare logica: aggiungere il canale lì, ipc.ts lo registra e remote.ts lo espone)
- `src/renderer/src/remote.ts` — connessione al PC (conf, token, SSE, claim);
  `remoteApi.ts` = specchio di `MasterHypeApi` via HTTP+SSE; `api.ts` sceglie
  `window.masterhype ?? remoteApi`
- Preferenze: DEFAULT = DISPOSITIVO. Le chiavi `mh-pref-*` vivono in localStorage
  e basta (schermata, code player, tema, ordinamenti, opzioni — il PC non deve
  riscrivere quelle del telefono: era il bug "perde tutte le preferenze").
  Si sincronizzano col DB SOLO le chiavi in `SHARED_PREF_KEYS` (persist.ts):
  oggi solo `mh-pref-cdqueue` (artefatto di lavoro comune del masterizzatore).
  Per quelle: `savePref` scrive locale + push `api().prefs.set` (dirty se
  fallisce), hydrate/broadcast live all'avvio e al reconnect; syncPrefs
  cancella anche dal PC le copie stale di chiavi non condivise. IMPORTANTE:
  `syncPrefs` deve completare PRIMA dell'init dello store zustand — per questo
  `main.tsx` importa `./App` dinamicamente dopo l'await; non tornare a import
  statici o la tracklist CD idratata non verrebbe applicata
- Sync live + reconnect (persist.ts/remote.ts): ogni `prefs:set` fa broadcast SSE/IPC
  (`remote:prefs:event` → `applyShared` se la chiave è whitelisted → evento DOM
  `mh-pref-live` che aggiorna store e usePersistedState). `savePref` dispatcha
  `mh-pref-live` ANCHE per le scritture locali (microtask — mai sincrono dentro
  un updater setState), così chiavi lette da più componenti restano allineate
  in-sessione. Scrittura fallita di chiave condivisa (offline o errore server,
  su QUALUNQUE piattaforma — desktop incluso) → "dirty" in `mh-pref-dirty:u<id>` →
  `syncPrefs()` la spinge prima dell'hydrate (pushDirty continua sulle altre
  chiavi: niente break), e hydrate NON applica le chiavi dirty (last-writer per-chiave).
  Idem per `settings`: ogni `setSettings` broadcasta `settings:event` (hook in
  index.ts — copre anche le scritture interne) → App lo applica a store +
  `mh-settings-cache`; al reconnect `loadSettings()` rilegge il canonico DOPO
  drainPending (le patch accodate in `mh-pending-settings:u<id>` sono ormai applicate)
- CD condiviso: `mh-pref-cdqueue` = array di track id ricostruito in `loadLibrary`;
  `downloadToCd` accoda il download sul PC e `pendingCd` aggiunge la traccia al 'done'
  (drainato anche al reconnect)
- Broadcast su mutazione: `lib:changed` è emesso da QUALUNQUE handler che muta
  libreria/like/playlist/profili (handlers.ts — nuove mutazioni devono notificarlo;
  il client debounca 600ms e ricarica libreria+like+profili). `dl:event` porta
  anche tombstone `{...job, removed:true}` da dismissJob/clearFinished — il
  client filtra per id, mai upsert di un job eliminato.
- `rec.station|radio|autoplaylist` accettano `prev?: TrackRef[]` (scaletta già
  mostrata → "Rigenera"): il motore esclude i brani visti dal pool candidati
  (match videoId + baseKey) con riammissione se il pool scende sotto il minimo.
  Il telefono manda `prev` anche a PC spento (dropPrev in offlineRec).
- Stream IP-locked: l'URL googlevideo risolto dal PC vale solo per la WAN del
  PC — via Tailscale/4G (`remoteViaTailscale()`) il device risolve lo stream da
  solo (playerSrc). Il relay `/media/gs` per l'EQ fetcha lato PC = immune.
- `media://audio|cover/:id` vale solo in Electron → remoto usa URL media del PC.
  **Proxy SW `/__pc/*`** (`public/sw.js`): se il service worker controlla la
  pagina (APK/PWA — `swControlled()`), mediaUrl/rewriteMedia/EventSource
  emettono URL SAME-ORIGIN `/__pc/…` e il SW inoltra al PC con `X-MH-Token` in
  HEADER (postMessage `mh-pc-auth` a ogni persistConf/controllerchange,
  persistito in IDB `mh-sw` per i restart del SW; `mh-pc-clear` allo
  scollega cancella il record → /__pc/ risponde 503). Il token non sta più in
  nessuna URL subresource (cronologia, log proxy, Referer). Fallback `?token=`
  dove il SW non si registra (tab browser su http://LAN = contesto non sicuro)
  — è comunque un device token, non la chiave admin. `Referrer-Policy:
  no-referrer` su tutte le risposte remote.ts + meta in index.html: le
  thumbnail esterne (i.ytimg.com) non ricevono mai l'URL di pairing.
  `?token=` in `location` dal QR è comunque strippato subito (replaceState in
  loadConf); il `?user=` SSE è un id profilo, non una credenziale.
  `rewriteMedia` in remote.ts converte gli URL nei JSON
- Musica sul telefono (`phoneLocal.ts`): IndexedDB `mh-phone` per i blob (condivisi tra
  profili: stesso file = stesso contenuto, entry con `u` = proprietario) + indice
  metadati PER-PROFILO `mh-phone-index:u<id>` in localStorage (le righe "solo telefono"
  di un profilo non compaiono nell'altro). MAI `getAll()` per elencare (materializza
  tutti i blob in RAM): usare `phoneReconcile()` (getAllKeys + riconcilia indice).
  Righe presenti solo sul telefono entrano in `library` con `phoneOnly: true` →
  niente azioni lato PC (like/eventi vanno per videoId, mai `library.*(id)`).
  Brani scaricati senza passare dal PC (search/like): `phoneVidId(videoId)` = id
  sintetico NEGATIVO (FNV-1a) — mai in collisione con gli id SQLite.
  `phoneMigrateId(from,to)` (in loadLibrary): brano scaricato con id sintetico che
  entra poi in libreria → il blob segue l'id reale, niente doppi download.
  QUOTA: `mh-phone-lru` (localStorage, cross-profilo: {id,addedAt,size}) traccia
  l'ordine dei download — QuotaExceededError in downloadToPhone →
  `phoneEvictOldest(need)` cancella i più vecchi e riprova UNA volta; lo store
  aggiorna badge/righe phoneOnly. Record legacy pre-LRU sono seedati addedAt:0
  (primi candidati all'eviction, com'è giusto). Proattiva: `navigator.storage.
  estimate()` a inizio download — sotto 64MB liberi l'eviction parte PRIMA.
  INTEGRITÀ: body troncato (TCP RST) → fetchTrackBlob torna null (fallback
  diretto); nel percorso diretto Content-Length≠size o <1KB → errore, MAI
  persistere blob "completi" fasulli. Indice localStorage non transazionale:
  la garanzia è phoneReconcile al boot (meta/`u` sono nel record IDB).
  EVICTION ORIGINE: al primo open IDB `ensureStoragePersistence()` chiama
  `navigator.storage.persist()` (solo isRemote): senza, l'origine è
  best-effort e Chrome può sfrattare TUTTO (blob + code) sotto pressione
  quota. Nell'APK/WebView è concesso quasi sempre; in un tab http://LAN può
  essere negato (warn in console) — dipende dall'engagement del browser.
  PLAYBACK: `phoneAudioUrl` restituisce `/__phone/<id>` servito dal SERVICE WORKER
  (`public/sw.js`, già registrato in main.tsx) con Range support — NON un blob: URL.
  Motivo: l'audio mp4 di YouTube oggi arriva frammentato (DASH/fMP4, `ftyp dash` +
  sidx + moof/mdat); `<audio src=blob>` lo rifiuta (MEDIA_ELEMENT_SRC_NOT_SUPPORTED)
  e anche MSE lo scarta su WebView, mentre via HTTP(S) suona — il SW replica
  esattamente il delivery di googlevideo. Fallback a blob: se SW indisponibile
- Modalità autonoma (`renderer/src/direct.ts`): PC giù + telefono online → YouTube diretto
  via youtubei.js **`/web.bundle`** (chunk lazy `browser-*.js`): il dist multi-file
  crea circular import che Rollup appiattisce con ordine errato → TDZ
  "Cannot access 'TabbedFeed' before initialization" a runtime. MAI tornare a
  `import('youtubei.js')` nel renderer — lì dentro usare `youtubei.js/web.bundle`
  (types identici). `Innertube.create({generate_session_locally:false})`: la
  sessione reale (fetch sw.js_data) dà un visitorData emesso da YouTube — quello
  locale viene rifiutato dal GVS. Fetch custom `mhFetch`. Parsing InnerTube
  condiviso in `src/shared/ytparse.ts` (usato da ytmusic.ts e direct.ts — NON
  duplicare): `collect` fa MERGE dei duplicati (le pagine filtrate completano
  durata/album mancanti nel layout base a ItemSection singole), `finalizeSearch`
  (topResult con artist/duration dal sottotitolo, artista top propagato ai brani,
  correctedQuery), `applySearchFilters` (chips Brani/Album/Artisti/Playlist+
  video, cap per categoria), `rankArtists` (ascoltatori mensili > iscritti,
  dedupe per nome), `searchSuggestions` (chiamate `yt:searchSuggest` su IPC e
  `getSearchSuggestions` diretto — le suggestion vivono in sezioni annidate,
  mai iterare `s.contents` come item), `isEmptyPageError` (InnertubeError
  "Could not extract contents"/"tab" = pagina vuota → risultato vuoto onesto,
  NON errore). `search(query, expand=true)`: expand=false per lookup interni
  (stream healing, offlineRec, selftest) che non devono pagare i filtri.
  Fallback in remote.ts via `ytCall(remote, direct)`: scatta SOLO su
  errore di rete (isOnline=false), mai su errori applicativi del server.
  Stream: cascata client `getBasicInfo(id,{client})` — **TV_SIMPLY
  (TVHTML5_SIMPLY) è oggi il client che produce URL videoplayback NON gated**
  (206 anche sull'ultimo byte); ANDROID_VR/IOS/WEB v16-era sono quasi tutti
  gated (sps=2: solo il primo ~1MB servito, range a offset>0 → 403). OGNI URL
  candidato va VALIDATO con `probeStreamUrl` (Range sull'ultimo byte via clen)
  — un URL risolto non è detto che suoni. PoToken: `potoken.ts` (bgutils-js)
  minta content-bound (videoId) e GVS-bound (visitor ID decodificato da
  ProtoUtils.decodeVisitorData — NON il protobuf intero); la VM BotGuard e il
  decipher player (Platform.shim.eval) girano nell'iframe `public/po.html`
  (CSP permissiva scoped: la pagina principale vieta eval) — jintr NON basta
  per BotGuard (usa DOM/trustedTypes) e WebPoMinter.create è inutilizzabile
  cross-realm (instanceof Function): usiamo il minter inline. Diagnostica
  on-device: `window.__poDbg` (stage pipeline) e `window.__ytDbg` (per-client).
  Minter morto = stream gated che muoiono a ~1MB: `potTokenDown()` + evento
  DOM `mh-stream-warn` accendono il chip "stream a rischio" nel player;
  `mh-stream-phase` (resolve/heal/audius) mostra la fase durante il buffering.
  Senza minter la cascata taglia dopo 2 client tutti-probe-fallite (gatedBail):
  niente raffica di richieste Google né minuti di attesa muta.
  CORS: Innertube/googlevideo non mandano ACAO →
  nell'APK `mhFetch` usa `CapacitorHttp` (nativo); input può essere Request|URL|stringa —
  il method sta nel Request, il body in init. In browser il fallback diretto è degradata
  (playback <audio> ok, search/download no). ATTENZIONE alla risposta nativa
  (`HttpRequestHandler.readData`): con `responseType:'arraybuffer'` `data` NON è sempre
  base64 — Content-Type JSON arriva come oggetto GIÀ parsato (riserializzare), errori
  HTTP ≥400 non-JSON arrivano come testo grezzo dall'errorStream (niente atob), e status
  204/205/304 richiedono body null nella Response. Inoltre va SEMPRE rimosso
  `accept-encoding` dagli header inoltrati (youtubei.js dichiara gzip ma lo stack nativo
  non decomprime header espliciti — senza header OkHttp fa gzip trasparente da sé).
- **Segnali di riproduzione — invarianti (NON regredire, il telefono è il
  device di ascolto principale)**:
  · l'evento `play` nasce alla PROVA DI AUDIO REALE (≥1s suonati, in
    PlayerBar) — MAI all'intento in store.play: uno stream che fallisce in 4G
    non produce più +1 fantasma, e gli artisti difficili da streammare non
    risultano sopravvalutati;
  · lo `skip` lo registra SOLO `flushListen` al cambio brano (abbandono <50%
    durata) per TUTTI i percorsi — MAI nei bottoni: il bottone di NowPlaying
    lo registrava anche lui → UN gesto = 2 skip = −2 sull'artista e soglia
    negativeTracks (≥2) scavalcata con un solo skip;
  · un `hide`/dislike appena registrato sopprime lo skip di abbandono sullo
    stesso brano (`skipGuard.ts`, consuma-una-volta, scadenza 10s): il gesto
    vale −2, non −3;
  · regressioni coperte da `tests/playback-signals.test.ts` (unitari + scan
    strutturale dei sorgenti).
- Code offline (`pendingSync.ts`): like lib/remoti + eventi play/skip/hide +
  searchPick + listen(≥30s) + ops playlist (create/remove/rename/add/removeTrack/
  move + `createWith` composta per "salva scaletta") + `mh-pending-dl` (download
  sul PC, dedup per videoId) + `mh-pending-settings` (patch single-slot merged)
  fatti col PC spento restano in localStorage (`mh-pending-*:u<id>`, per profilo,
  last-write-wins, cap 100-300) → `drainPending()` al reconnect SSE prima del reload
  dati (trigger in App.tsx su onReconnected). `drainOne` fa merge anti-race (item
  accodati DURANTE il drain sopravvivono), salta id non risolvibili e droppa dopo
  3 tentativi (`__tries`) — ma il drop NON è più silenzioso: `drainPending`
  **Writeback incrementale ogni 25 consegne**: le code del telefono primario
  sono grandi e un drain lungo può essere interrotto (swipe-away/crash) —
  senza, gli item già consegnati ripartivano duplicati al drain successivo.
  **Dedup server-side (events.eid)**: il client genera una chiave uuid
  ALL'INTENTO del segnale (recordRemote/recordListen) — la chiamata live e
  l'eventuale copia in coda portano la STESSA chiave, quindi anche una
  risposta persa dopo il processing non duplica mai. Senza eid (item legacy)
  vale la firma esatta tipo+videoId+ts al millisecondo. recordEvent ritorna
  boolean: play_count si incrementa SOLO se l'insert è avvenuto davvero
  ritorna `{sent, dropped, resurrected}` e il toast al reconnect dichiara le
  modifiche perse. `DeadOp` = drop immediato per errori definitivi. Playlist
  LOCAL-FIRST: le playlist create offline hanno id temporaneo NEGATIVO
  (visibili subito in UI via overlay), la mappa `mh-pl-idmap:u<id>` sopravvive
  ai reload e rimappa ANCHE id positivi (playlist resuscitata, vedi sotto);
  al drain il `pl:create` ottiene l'id vero e TUTTE le op successive vengono
  riscritte col remap prima di partire. Le op su brani non in libreria usano
  `pl:addRef` (TrackRef completo: il PC scarica e aggiunge quando pronto via
  `playlist-pending.json` in userData — scadenza 30gg); su PC vecchi senza
  addRef il client ricade su `pl:add`. create+delete offline prima del drain →
  compattazione (le op si annullano e non partono mai).
  CONFLITTI (edit-vs-delete e concorrenza tra device):
  · Op su playlist eliminata sul PC → 'Playlist non trovata': remove/
    removeTrack/move/reorder = successo idempotente (obiettivo già raggiunto);
    rename/add/addRef → `resurrectPlaylist` ricrea la playlist dallo stato
    OVERLAY (cache+coda = ciò che l'utente vede), idMap rimappa le op restanti
    sul nuovo id. Mai più di una resurrezione per playlist per drain.
  · 'move' ±1 sul server divergerebbe sotto edit concorrenti → a fine drain si
    accoda un'op 'reorder' (pl:reorder, id QUEUE per l'overlay) con l'ordine
    snapshot preso AL SEND dell'ultimo move (la coda contiene ancora tutte le
    op → intento completo). Server: righe citate nell'ordine dato + non citate
    in coda — deterministico, l'ultimo drain vince (LWW documentato).
  · 'tasteReset' è un CONFINE TEMPORALE: i segnali gusti (like/eventi/listen)
    si drenano in due fasi — ts ≤ reset prima del reset (saranno azzerati,
    storia conservata), ts > reset dopo (senza sarebbero cancellati pur essendo
    successivi: le code sono separate e senza fasi il reset drenava sempre per
    ultimo). Item senza ts = post-reset (conservativo).
- Telemetria dal campo (`fieldDiag.ts`): `diag.report` fallito per rete giù si
  accoda in `mh-pending-issues` (cap 150) e risale al reconnect insieme a
  `mh-stream-clients` (cap 300 — un campione `{client,ms,ok,device}` per ogni
  tentativo-client della cascata streamUrl). `drainFieldDiag()` (chiamato dal
  resync in App.tsx) replica la semantica pendingSync: stop su errore di rete,
  retry budget ×2 sugli errori applicativi, merge-safe. Server: tabella
  `client_stats` + canale `diag:streamStats`; l'aggregato 7gg per client è in
  `IssueStats.clients` e nell'exportReport ("Client stream") — si legge quale
  client Innertube sta morendo senza aprire __ytDbg. `direct.ts` marca anche
  `stream-dead` quando l'HEAL riesce (il videoId originale entra in
  bad_streams e viene saltato in futuro) e segnala 'cascade' via
  `mh-stream-warn` dopo 3+ risoluzioni fallite di fila (chip "stream a
  rischio" nel player, cooldown 15min). fieldDiag non importa remote
  staticamente (remote→direct→fieldDiag sarebbe ciclo): il drain usa
  `import('./remote')` lazy.
- Fallback funzionalità server-side (`offlineRec.ts`): con PC spento rec.suggest/
  autoplaylist/stazioni/radio/assistente/trends si approssimano da libreria+like
  cachate + directSearch/directCharts/directUpNext. Le scalette generate dal PC
  si conservano in `mh-auto-cache:u<id>:<key>` (prima scelta offline), i trends in
  `mh-trends-cache:u<id>`. `addDownload`/`downloadToCd` a PC spento accodano in
  pendingSync invece di fallire; `settings.set` va in coda merged (toast onesto,
  mai finto successo). Il burn resta PC-only (hardware).
- Suggerimenti autonomi (4G/PC spento): il profilo gusti è `tasteRowsOffline` =
  cache PC `mh-taste-cache:u<id>:<kind>` (envelope TIMESTAMPATA `{at, rows}`) +
  segnali locali (mergeTaste), fallback `localTaste` standalone puro.
  **Parità piena, non approssimazione** (tests/phone-taste-parity.test.ts):
  mergeTaste replaya i segnali pendenti sopra lo snapshot con la stessa
  semantica di bumpTaste (foldTasteSignals: decade dall'ancora poi somma) →
  i gusti invecchiano e i blocchi si estinguono in ~90gg anche a PC spento
  per mesi; `localSkipKeys` usa la REGOLA del PC (conteggi DECADUTI
  negUnitWeight/negBuried: sk ≥ 1.5 E sk > pl, su titolo base — un solo skip
  fresco è sotto soglia, gli unlike NON entrano: pesano sull'artista; skip
  vecchi sbiadiscono anche in coda/compattato — perdono temporale in parità);
  `localAffinity` ordina preferiti/top/mix per saldo
  brano decaduto (cache PC `mh-aff-cache` dal canale `lib:affinity` + segnali
  pendenti) — mai più playCount grezzo; `localContextBoosts` fonde la griglia
  oraria storica del PC (`lib:ctxgrid` → `mh-ctx-cache`, grezza [artist,hour,
  weekend,n] su 120gg: il filtro ±2h/feriale-festivo si applica alla LETTURA,
  mai all'ora del download della cache) coi segnali pendenti; `localCooc`
  fonde le coppie storiche (`lib:cooc` → `mh-cooc-cache`, chiavi norm come
  artist_cooc) con quelle del log pendente a forza sommata — la storia
  pre-offline non è più un residuo scoperto. Un tasteReset accodato ignora
  entrambe le cache (ripartire da zero azzera anche le abitudini);
  lo spillover generi (`spillGenres.ts`: tag ID3 libreria → iTunes →
  MusicBrainz, cache per-artista) applica TAG_SPILL come la cascata del PC
  (`artistGenreTags`: Last.fm → iTunes → MusicBrainz, più ID3 del file;
  `applyArtistSignal` non deve chiamare `lastfmArtistTags` diretto — senza
  chiave il profilo resta muto; regressione in tests/taste-spillover.test.ts
  e tests/genre-gate.test.ts). I like su tracce LIBRERIA accodati offline contano nei gusti
  (queueLibLike porta artista/titolo). Regole: autocomplete `yt.suggest` antepone
  `localSuggestArtists` (artisti del profilo che matchano il prefisso) ai
  suggerimenti YouTube — mai lista vuota, mai sconosciuti in testa;
  `offlineSuggest` (Home "Per te") è async: correlati upNext sui semi più amati
  con `reason` "perché ascolti X", mai brani già posseduti, certezze locali solo
  se la rete non dà niente (cache 30min in `mh-auto-cache:u<id>:sugg:local`);
  le pool di scoperta (`tasteSeededPool`) partono da upNext dei propri semi —
  le classifiche globali sono quota minore, mai dominanti; i mix/radio di
  genere (`genrePool`) si seminano dalle tracce proprie di quel genere o dai
  risultati del genere stesso, MAI dai like generici. Tag spazzatura (seen live/favorites/vocalists/misc…)
  filtrati dall'UNICO `JUNK_TAGS`/`cleanTags` di offlineRec — Home, Stazioni e
  Playlist lo condividono, mai duplicare set locali.
  **Gate genere offline `itunesGate`** (parità del gate Last.fm del PC):
  i candidati delle stazioni di genere vengono verificati — prima fonte il tag
  `genre` della libreria cachata (gratis, offline-puro), poi iTunes Search API
  (`primaryGenreName`, preferiti del profilo PRIMA, pacing+retry+circuit-breaker
  `__itunes_blocked` 10min su 403/429), fallback MusicBrainz solo sui preferiti
  non verificati (~1req/s). Regex accept per famiglia in `ITUNES_ACCEPT`
  (normText su entrambi i lati). Mai svuotare: se il gate stronca >50% la
  pool passa com'era. Anche `offlineContinue` lo applica ai contesti
  `station:`/`radio:genre:` (niente drift a coda finita).
- Boot veloce col PC morto: `call()` ha timeout 10s + FAIL-FAST se `isOnline()===false`
  (mai attendere TCP timeout su host morto). Stato online persistito in `mh-was-online`:
  chi usa il telefono lontano dal PC riparte in modalità autonoma, il probe /api/info
  (timeout 5s) corregge se il PC è tornato. SSE è probe-first (`ensureEvents` →
  `probeRemoteHealth` → `openEvents`): MAI aprire EventSource su host non verificato.
  `syncPrefs()` ha reentrancy guard (boot + reconnect possono correre insieme) e il boot
  in main.tsx la limita a 3.5s. `warmup()` in direct.ts precarica Innertube in idle.
  Backoff reconnect ≤60s + pausa probe mentre `document.hidden` (batteria); se il base
  è CGNAT/Tailscale `probeOrder` riprova gli alts LAN prima (rielezione rotta migliore).
- Cache read-only remoto (`cached()` in remote.ts): `playlists.list` → `mh-pl-cache:u<id>`,
  `remoteLikes` → `mh-likes-cache:u<id>`; libreria → `mh-lib-cache:u<id>` (in store —
  il flag `liked` è per-utente, la chiave legacy non namespaced è migrata); Home →
  `mh-home-cache:u<id>`; settings → `mh-settings-cache`, users → `mh-users-cache`.
  Solo letture: le scritture offline falliscono o vanno in pendingSync.
  Ogni scrittura di cache marca `mh-cache-fresh:u<id>` (`markPcFresh()`/`pcFreshAt()`
  in remote.ts): il banner offline mostra "dati di <N> fa" — lo stato stale del
  boot a PC morto dichiara la sua età invece di fingersi attuale.
- PlayerBar: `srcOf` fa ping Range 0-0 (3s) al file del PC prima di fidarsi (finestra
  probe — conta SOLO ok/404 dal server vero: il SW risponde 503/502 anche con fetch
  riuscita e NON vale come "PC vivo") e l'heal (`attemptHeal`, 1×/videoId/sessione)
  ripara ANCHE i filePath su remoto via copia telefono → stream diretto (skipPc).
  Watchdog: 30s senza loadedmetadata o 12s di stalled/waiting → heal/skip.
  Freno skip-cascade: 3 fallimenti di fila senza che un brano suoni ≥30s → pausa
  + toast, MAI svuotare la coda a colpi di next. Prefetch next-track salta in
  modalità autonoma e se il brano è già sul telefono.
- Stream da remoto (`ytCallStream` in remoteApi.ts): `streamUrl`/`playStream`/
  `videoUrl` su QUALUNQUE errore remoto (anche applicativo/timeout, non solo
  offline) ripiegano sulla cascata diretta del telefono — è più robusta della
  risoluzione yt-dlp del PC (validazione ultimo byte + PoToken); il fallimento
  resta in telemetria (kind 'pc-stream'). Vale SOLO per la risoluzione stream:
  gli altri canali mantengono "errore applicativo ≠ offline, niente fallback".
- Validazione stream lato PC (`downloader.playStream`): ogni URL risolto (anche
  dal heal) passa la probe sull'ULTIMO byte come `probeStreamUrl` in direct.ts —
  gated → markBad + candidato successivo, niente URL che muoiono a ~1MB consegnati
  ai client. Budget complessivo 25s (< timeout call 30s): oltre, il lavoro
  resterebbe orfano perché il client ha già saltato.
- Connettività remota: l'evento `offline` del browser NON marca il PC morto
  (Wi-Fi senza internet ≠ PC giù) — si lancia `probeRemoteHealth` che decide
  (e chiude un EventSource rimasto aperto se fallisce tutto). Il probe al
  failover prova `conf.base` poi gli ALTS in PARALLELO (era seriale: N×5s).
  `altAddresses` esclude le schede virtuali (vEthernet/VMware/VirtualBox/WSL/
  Docker/Pseudo/Loopback/Bluetooth): IP "LAN" irraggiungibili dal telefono.
  `resync` al reconnect è throttlato 60s sui reload pesanti (drain code sempre).
  SW `proxyPc` propaga `req.signal` alla fetch upstream: gli abort di <audio>
  uccidono lo stream sul PC invece di lasciare download zombie.
- Protocollo /api/call (`call()` in remote.ts): risposta valida SOLO se contiene `r`
  o `e` — un 200 senza envelope (captive portal, proxy, body non-JSON) è errore di
  RETE (offline+probe), mai `undefined` risolto né 401 fasullo. Senza questo check
  le cache venivano avvelenate con la stringa "undefined" (playlist/like "persi"),
  prefs.set fingeva successo (dirty perso → valore vecchio del PC sovrascriveva la
  modifica → preferenze "perse") e yt.search risolveva undefined → `fast.songs` crash
- 401 tardiva (race): `resetToPairing`/`resetToProfilePick` NON cancellano né
  flaggano se la conf in localStorage ha un token DIVERSO da quello in memoria
  (`confRewritten()`) — una fetch in volo col vecchio token non può buttare un
  pairing più recente scritto nel frattempo
- Failover multi-indirizzo (`remote.ts` renderer): `conf.alts` imparato da `/api/info.alts`
  (il server pubblica TUTTI i suoi IP, LAN prima). Al failover va SEMPRE chiuso l'EventSource
  (`es.close(); es=null`) prima di `ensureEvents()`, altrimenti resta CONNECTING sul base morto
- Dev build lanciata come `electron out/main/index.js` usa userData `%APPDATA%/Electron`
  (nome app "Electron") → token remoto DIVERSO dall'installato (`%APPDATA%/masterhype`)
- Masterizzazione: UNA alla volta (`burnMutex` in burner.ts) — PC e telefono non possono
  avviare due burn insieme. `burn:start` ri-risolve le tracce per id dal DB: i client
  mandano solo metadati, mai fidarsi dei filePath remoti
- Server remoto: stream media SEMPRE con destroy su res 'close' (ogni seek abortisce la
  request → fd leak senza). `/api/prefs` accetta SOLO chiavi `mh-pref-*`
- DB: `PRAGMA foreign_keys = ON` obbligatorio (SQLite lo disattiva per connessione)
- Android: Capacitor 7 (`capacitor.config.ts`, webDir `out/renderer`), progetto in `android/`,
  `usesCleartextTraffic=true` nel manifest (il server LAN è http://). Plugin app-locale
  (non npm): `MediaSessionPlugin` + `PlaybackService` (foreground `mediaPlayback`, wake lock,
  noisy→pause) registrati in `MainActivity.onCreate`. JS: `nativeMedia.ts`
  (`initNativeMedia` in App.tsx, `pushMediaSession` da PlayerBar — l'artwork va al
  servizio come URL http(s) ASSOLUTO `/media/…?token=` (gli `/__pc/` del SW sono
  path relativi: `new URL` in Java falliva → niente copertina su lockscreen) o come
  data: URI dal blob IndexedDB del telefono (`artPhoneId`, decode Base64 in Java,
  tetto 400KB per il binder; mai blob:) → azioni notifica/lockscreen/BT arrivano come eventi 'action'
  (seek via evento DOM `mh-media-seek`). Senza il servizio Android uccide il processo
  in background e l'audio si ferma — è la parità col tray-resident del PC.
  MAI richiedere audio focus nel servizio: Chromium/WebView lo gestisce già per <audio>
  e una requestAudioFocus parallela finisce in AUDIOFOCUS_LOSS ~1s dopo il play →
  l'emit('pause') si auto-pausa (bug reale v0.2.2). Chiamate/audiofocus li gestisce
  Chromium, non il servizio.
  VINCOLO STRUTTURALE (documentato, non bug): il decoder vive nella WebView —
  se l'OS uccide il RENDER process l'audio si ferma comunque; il servizio è una
  shell sopravvivenza+controlli, non un player. Mitigazione implementata:
  `onRenderProcessGone` → `renderCrashed` + `recreate()`; il servizio conserva
  l'ultimo stato in statici `last*` (videoId/playing/positionMs, azzerati in
  onDestroy) → `resumeState` plugin → `crashResume()` in App.tsx riparte il
  brano (match su videoId) e `mh-resume-seek` riporta la posizione a
  loadedmetadata. Niente auto-play su avvio normale (crashed si consuma a
  una lettura). Ripresa TOTALE richiederebbe un player nativo (ExoPlayer):
  non pianificato.
- E2E su emulatore: `adb forward tcp:9229 localabstract:webview_devtools_remote_<pid>` → CDP della WebView
- WebView < 99 (es. emulatori Android 12 stock) NON supporta @layer di Tailwind v4 → UI senza stili;
  su device reali la WebView si aggiorna da Play Store
- Tray-resident: chiudere la finestra NON esce (nasconde nel tray — il server resta su per il
  telefono). Uscita vera solo da tray → "Esci". `window-all-closed` non deve chiamare `app.quit()`
- Reconnect SSE (`remote.ts` renderer): `sawOffline` distingue il primo connect (boot) da una
  riconnessione vera — i callback `onReconnected` (syncPrefs, drainPending, reload) scattano SOLO
  se in sessione siamo stati offline, altrimenti il boot farebbe doppio lavoro
- Rete di sicurezza UI: `unhandledrejection` globale in store.ts → toast. Gli errori
  `offline`/`non configurato`/`unauthorized` sono attesi e NON toastano (ci pensa il banner).
  Le azioni utente importanti hanno comunque catch locali con messaggi contestuali
- `direct.ts` (modalità autonoma): `directPlayStream` replica l'auto-riparazione del PC
  (search per artista+titolo su videoId candidati) — non ridurla a streamUrl semplice.
  `mhFetch` (CapacitorHttp) readTimeout 300s perché porta anche i download MP3 interi
- Il filtro `mh-pref-*` è nell'HANDLER (`prefsSet` in handlers.ts), non solo nella route
  `/api/prefs` — `/api/call` e IPC desktop passano dalla stessa mappa

## Modalità "senza PC" (standalone) + auto-aggiornamento APK

- **Standalone**: `mh-standalone` in localStorage (remote.ts). `isStandalone()`
  = flag && nessuna conf — `isOnline()` è `online && !!conf` quindi in standalone
  è SEMPRE false → tutta la macchina offline esistente scatta da sola (ytCall→
  direct, cached()→copie locali, pendingSync accoda). `main.tsx`: `needsPairing`
  = `needsProfilePick() || (!hasRemoteConf() && !isStandalone())` — il gate si
  mostra SOLO al primo avvio vergine e lì "Continua senza PC" (`enterStandalone`)
  è la via di ingresso. Uscita: Impostazioni → "Collega un PC" (`exitStandalone`)
  → torna il gate. `clearRemoteConf` (Scollega) rimuove la conf salvata
  (`mh-remote-conf`), i flag standalone/pick-profile E notifica `mh-pc-clear`
  al SW → gate vero (senza, al reload il pairing tornava attivo e un device
  revocato ricaricava all'infinito invece di mostrare il gate).
- **Profilo virtuale u1**: in standalone `myUserId()`=1 → code/cache/indice
  telefono stanno sotto `:u1`. La migrazione si regge sul marcatore DUREVOLE
  `mh-standalone-era` (settato da enterStandalone, NON tolto da exitStandalone):
  al primo `saveRemoteConf` con profilo ≠1, `migrateStandaloneData` rinomina
  TUTTE le chiavi `:u1`→`:u<id>` (regex `:u1(?=:|$)` — non matcha `:u10`; mai
  sovrascrivere chiavi esistenti) e `mh-was-online`='0' fa sì che il primo SSE
  connect valga come riconnessione (sawOffline) → drainPending spedisce subito
  like/ascolti/playlist/download accumulati. L'era si consuma a ogni
  saveRemoteConf. Se il profilo scelto è 1, niente da migrare (drain comunque).
- **isOnline su desktop**: `isOnline() = isRemote() ? (online && !!conf) : true`
  — su desktop l'api è in-process e DEVE restare true: call site non gated da
  isRemote (store.downloadToPhone, coverUrl) si romperebbero altrimenti.
- **Banner/offline UI**: `OfflineBanner` solo se `isRemote() && hasRemoteConf()`
  (in standalone non c'è nessuno da "ritrovare"). Toast deferred-action usano
  `resyncWhen()` = 'quando colleghi un PC' / 'alla riconnessione'; messaggi di
  fallimento usano `pcGone()` = 'senza PC' / 'PC offline'. Like offline
  sopravvivono al restart: `loadRemoteLikes` mergia `pendingLikesMap()`+
  `pendingLikeEntries()` anche a fetch fallita. Selftest: "Server PC" →
  'senza PC — modalità autonoma' invece di errore. ProfilesCard in standalone
  mostra nota (profili gestiti sul PC). Uscite di sicurezza: `enterStandalone`
  ripulisce SEMPRE conf+`mh-pick-profile` (un profilo eliminato non intrappola),
  e lo step `pickFail` (profilo sparito + PC morto) offre "Continua senza PC".
  Audit: `node scripts/audit-standalone.mjs` (24 check CDP: gate, app diretta,
  like persistente, migrazione chiavi + coda like :u1→:u5, resyncWhen).
- **Auto-update APK**: `update.ts` (store `useUpdate`) interroga TUTTE le
  sorgenti e vince il versionCode più alto: PC pairato (`/update/manifest.json`
  con token), feed pubblico (vedi sotto), e — se il PC pairato è giù — un
  qualsiasi PC MasterHype scoperto in LAN via UDP (route /update pubbliche,
  niente token). Check a boot+reconnect+ogni 6h (silenzioso: 'available' mostra
  UpdateCard, 'uptodate' no) e manuale da Impostazioni. Il manifest serve
  `/update/app.apk` (o `url`/`file` nel json): `servedManifest` ricalcola
  sha256+size dal FILE reale (il json non è trusted); `file` passa da
  Canary anti-degrado (`parseHealth` in ytparse.ts): la ricerca conta gli item
  grezzi con videoId estraibile — pagina piena + zero risultati raccolti =
  parser incompatibile col layout Innertube (non "nessun risultato"): si
  riprova col percorso generico e, se resta vuoto, `SearchResult.degraded`
  (la UI dichiara "ricerca in difficoltà" invece di un vuoto fasullo).
  Vale per PC (ytmusic.search) e telefono (directSearch).
  `basename()` (anti path-traversal). Il plugin nativo scarica su cacheDir in
  streaming (non RAM), verifica sha256 e rifiuta file tronchi/vuoti.
  **Pinning della firma** (`signatureMatches` in AppUpdatePlugin): l'APK deve
  condividere ≥1 certificato con l'app installata via `PackageManager.signingInfo`
  (GET_SIGNATURES legacy sotto API 33) — confronto su sha256 dei cert, la storia
  dei cert copre la key rotation. Verificato a download E a install (il file in
  cache può essere stato sostituito): firma diversa → file eliminato + reject —
  un falso PC LAN non può mostrare update fasulle né piantare un APK con altra
  chiave (Android lo rifiuterebbe comunque a install, ma DOPO card e note
  arbitrarie). `minSupportedCode` → update OBBLIGATORIO è onorato SOLO da
  sorgenti autenticate ('pc'/'public'), mai da 'lan'. `dismissUpdate` ricorda
  il versionCode ignorato (`mh-update-dismissed`); `installUpdate` ritorna
  'ok'|'permission'|'gone' — 'permission'
  arma un retry automatico al ritorno dalla pagina "installa app sconosciute"
  (visibilitychange, max 1 volta), 'gone' torna a 'available' e riscarica.
  Un check a download/ready in corso NON azzera lo stato; un errore NON fa
  sparire l'update (card 'error' con Riprova). Test E2E HTTP reale in
  tests/update-source.test.ts (manifest JSON, byte APK, 404, traversal).
- **Feed pubblico** (`src/shared/updateFeed.ts`): DEFAULT_UPDATE_FEED =
  GitHub Releases `musalova/masterhype` → `releases/latest/download/` serve
  sempre gli asset della release più recente (latest.yml, Setup.exe+blockmap,
  app-update.json, APK — caricati da release.mjs con GH_TOKEN). Repo PUBBLICO
  obbligatorio (asset privati richiedono auth). `settings.updateUrl` =
  override manuale per feed alternativi (Impostazioni → Aggiornamenti, MAI
  accettato da remoto: `settings:set` lo filtra lato server). **Solo https**:
  `normalizeFeed`/`feedUrlAllowed` rifiutano `http://` su host non-loopback
  (un feed in chiaro è impersonabile da MITM — gli hash arriverebbero dalla
  stessa fonte; http resta solo per localhost/127.0.0.1/[::1], uso test).
  Un updateUrl salvato non fidato non disabilita gli update: `feedUrl()` ricade
  sul default GitHub. Il PC annuncia il feed effettivo in
  `/api/info.updateFeed` → il telefono lo memorizza (`FEED_KEY`, solo se
  fidato) e lo usa anche lontano dal PC / senza pairing. Override test:
  `mh-update-url` in localStorage (URL manifest completo, stesso vincolo).
  Il manifest può portare `ytClients` (array di nomi client Innertube):
  da sorgenti fidate ('pc'/'public', MAI 'lan') riordina la cascata di
  direct.ts senza release — hot-fix quando Google rompe un client. Fonte
  unica dell'ordine: `src/shared/yt-clients.json` (build-android lo copia
  nel manifest; l'asset pubblicato si può riordinare a mano sul release).
- **Auto-update EXE** (`src/main/services/appUpdate.ts`, electron-updater):
  stesso feed (`latest.yml` + Setup.exe + .blockmap — il manifest è quello di
  electron-builder, sha512 verificato dalla libreria). Provider `generic`,
  autoDownload + autoInstallOnAppQuit (si installa all'uscita dal tray), check a
  boot+20s e ogni 6h, MAI in dev (`!app.isPackaged` → phase 'disabled' onesto) e
  MAI durante una masterizzazione (installAppUpdate rifiuta se isBurning).
  `app:updInstall` è desktop-only (deny-list remota: riavvia il PC-server).
  Stato broadcast via `app:updEvent` → `useDesktopUpdate` + UpdateCard
  ("Più tardi" = installazione silenziosa alla prossima uscita).
- **Dati locali standalone** (`renderer/src/localData.ts`): store per-profilo
  (`mh-local-*:u<id>`) per gusti, statistiche, recenti, diagnostica e backup del
  dispositivo — popolati dai segnali raccolti offline (like, play) e dai download
  sul telefono; usati dagli schermi quando `cached()` non ha copie dal PC.
- **File sul telefono** (`FilesPlugin.java`, app-locale): saveFile/openFile
  via Storage Access Framework → backup export/import e report diagnostici
  funzionano in standalone senza dialog nativi del PC (`renderer/src/files.ts`
  sceglie plugin nativo vs download browser vs dialog IPC).
- **Coda download PC persistente** (`downloader.ts`): i job queued/in-progress
  sopravvivono al riavvio dell'app (stato serializzato in userData, dedup per
  videoId, job stale/malformati scartati al load).
- **Dati preservati in update**: l'install è update-in-place (ACTION_VIEW +
  FileProvider, stesso applicationId) → Android conserva TUTTO: localStorage
  (conf, standalone flag, code pending, prefs), IndexedDB (download sul
  telefono), service worker. UNICO rischio di wipe: installare un APK firmato
  con chiave DIVERSA (Android rifiuta → serve disinstallazione = dati persi).
  `versionCode` +1 a build impedisce anche il downgrade (rifiutato da Android).
- **Firma APK (`keystore.properties`)**: la release è `assembleRelease` firmata
  da `android/keystore/masterhype-release.keystore` via `android/keystore.properties`
  (entrambi gitignored, NON committare). Il keystore contiene **la stessa chiave
  privata** del `~/.android/debug.keystore` originario (copiata + password/alias
  cambiati — la firma dipende solo dalla chiave) → update seamless dai vecchi
  debug-signed e niente `debuggable` nell'APK distribuito.
  ⚠️ **BACKUP OFF-REPO OBBLIGATORIO**: copiare `android/keystore/` +
  `android/keystore.properties` in un posto sicuro (USB/cloud cifrato). Perderli
  = ogni telefono deve disinstallare e perde IndexedDB/pairing/pref. Se su un
  nuovo PC mancano, `build-android.mjs` ricade su `assembleDebug` (warning
  stampato) — gli update su quella firma FALLISCONO sui telefoni esistenti.
- **Plugin nativo `AppUpdate`** (app-locale come MediaSession): `info` (versionCode
  dal PackageManager), `download` (HttpURLConnection su thread dedicato →
  cacheDir/mh-update.apk, eventi 'progress', verifica sha256 rifiutando file
  tronchi/mismatch — niente install di file corrotti), `install` (FileProvider →
  ACTION_VIEW vnd.android.package-archive; Android 8+ `canRequestPackageInstalls`
  → apre "installa app sconosciute" e risponde needsPermission → l'utente riprova).
  Permesso `REQUEST_INSTALL_PACKAGES` nel manifest; `cache-path` già in
  `file_paths.xml`. Registrato in MainActivity.
- **Build**: `build-android.mjs` auto-bump `versionCode` (+1 a build, è il
  comparatore dell'update) + allinea `versionName` a package.json + pubblica
  APK rinominato `MasterHype-Android.apk` + `app-update.json` in `release/` e
  `%APPDATA%/masterhype/apk` + `%APPDATA%/MasterHype/apk` (dev/installato).
  Serve JDK 21-23.

## Pairing telefono — tre percorsi, zero digitazione obbligatoria

- **Auto-scoperta UDP**: `src/main/discovery.ts` broadcasta `MH1|porta|hostname`
  su :48485 ogni 2.5s (255.255.255.255 + broadcast di ogni sottorete) finché
  `remoteEnabled`; il plugin nativo `DiscoveryPlugin.java` (DatagramSocket +
  MulticastLock — molti driver Wi-Fi filtrano i broadcast senza lock) notifica
  `found {host,port,name}` → ConnectGate mostra il PC trovato. Il pacchetto NON
  contiene il token (un annuncio falsificato porta solo a un handshake fallito).
- **Keep-awake** (`applyKeepAwake` in remote.ts): pref `keepAwake` (default ON,
  desktop-only in DESKTOP_ONLY_SETTINGS) → mentre il server remoto è attivo
  `powerSaveBlocker.start('prevent-app-suspension')` — OS+rete svegli, schermo
  libero di spegnersi (un server non ha bisogno del display). Rilasciato su
  stop/errore bind/toggle off. `powerMonitor.on('resume')` →
  `restartRemoteServer()`: socket HTTP e discovery UDP non sopravvivono al
  sonno e l'IP può cambiare; è la rete di sicurezza per sospensione forzata,
  batteria o keepAwake spento.
- **Finestra "Accoppia telefono"** (`src/main/pairing.ts`, puro/testato):
  `POST /pair` è l'UNICA route senza token; consegna `{t: token}` solo se la
  finestra è aperta (90s, da Impostazioni → Telefono o `pairing:open` via
  /api/call — admin-only da remoto: un device non può aprirla da solo per
  ri-legarsi). Il token consegnato è un DEVICE TOKEN fresco (mintato in
  remote.ts, user_id NULL) — NON il codice condiviso. Rate-limit
  2s/IP + max 5 consegne; ogni consegna broadcasta `pairing:used` → toast sul
  PC ("Pixel 8 collegato") = rilevamento pairing estraneo → "Rigenera" nella
  card rigenera il codice condiviso (scollega solo chi lo usa ancora — i
  device col proprio token si revocano singolarmente dalla lista in Impostazioni).
  Se la finestra è chiusa `/pair` risponde 403 e il gate riprova da solo ogni
  2.5s finché l'utente preme il bottone sul PC (max 3min).
- **QR in-app — codice MONOUSO**: il QR è `http://ip:porta/?pair=<code>` dove
  `code` è mintato da `pairing:code` (admin-only, `mintPairCode` in pairing.ts):
  TTL 5min, consumato al primo riscatto, max 3 in vita, solo in memoria. Una
  foto del QR non regala più la credenziale admin. Il telefono riscatta via
  `POST /pair {code}` → device token (finestra non serve: il codice È
  l'autorizzazione). Scansionato dalla fotocamera di sistema apre il browser:
  `redeemPairParam()` in main.tsx riscatta `?pair=` e porta alla scelta
  profilo. `?token=` legacy (codice condiviso) resta accettato da
  `parsePairPayload`/`loadConf` → upgrade immediato a device token.
  `parsePairPayload` accetta `?pair=`/`?p=` + `?token=`/`?t=` legacy —
  un QR arbitrario non può dirottare il pairing. Permesso CAMERA nel manifest;
  `BridgeWebChromeClient` di Capacitor 7 gestisce già onPermissionRequest →
  grant VIDEO_CAPTURE (niente codice Java custom per la camera).
- Manuale (host+codice) resta ripiegato in "Inserimento manuale" — fallback per
  reti con broadcast/AP-isolation (dove però anche /pair fallirebbe → il QR
  è lì per questo). Test: `tests/pairing.test.ts` (finestra, rate-limit,
  parse QR, /pair E2E http vero, broadcast UDP loopback reale).
- `isOnline`/`isStandalone`/migrazione `:u1→u<id>`: invariati — tutti i nuovi
  percorsi convergono su `finishPair` → `upgradeToDeviceToken` (il codice
  condiviso del QR/manuale diventa un device token; quello da /pair lo è già)
  → scelta profilo → `claimOnBase` (device:claim) → `saveRemoteConf` con il
  device token. La gestione dei device (lista, riassegna profilo, revoca) è la
  card DevicesList in Impostazioni → Telefono (desktop/admin).

## Stazioni/radio — list-first (stile Spotify), MAI autoplay al click

- Le card delle stazioni NON avviano la riproduzione: `openStation(sel)` setta
  `store.stationSel` + nav('stations') → Stations.tsx mostra la scaletta
  (StationDetail) con Riproduci/Mescola/Rigenera. Il play è solo esplicito:
  `playStation(tracks)` o la singola riga (`TrackRow radio` prop → `play(...,true)`).
  `startStation`/`startRadio` restano per compat ma non vanno collegati a card.
- `stationSel` copre anche le radio dinamiche: `{kind:'radio', radioKind:'artist'|'genre', value}`.
  Search (radio artista) e Home (poster + quick tile) usano `openStation`, mai play diretto.
- Quick tile Home con `autoId` → `openAutoList(id)` → nav('playlists') +
  `store.autoOpen` consumato da Playlists.tsx (lista autogenerata, no autoplay).
- Freschezza scalette: `stationFilter`/`candOk` (recommend.ts) escludono i ~30
  brani suonati di recente e quelli a saldo negativo, entrambi su titolo BASE
  (un remaster non aggira uno skip); le scalette sono ordinate a finestre
  mescolate (`windowShuffle`) → ogni apertura/Rigenera propone una scaletta
  diversa senza perdere il ranking.
- Motore v2 (recommend.ts): `TasteCtx` = UNO snapshot dei gusti per generazione
  (pesi artista × contesto orario, tag/generi, blocchi a PAROLE INTERE — "X"
  blocca "X feat. Y"/"Lorenzo X" ma MAI sottostringhe: "nas" non copre
  "anastacia", "max pezzali" non copre "max"; soglia `artistWeightBlocked` =
  w < -1: UNO skip non blocca, serve hide/unlike o ≥2 segnali negativi —
  stessa regola in offlineRec, helper condivisi in shared/taste.ts),
  affinità per brano). Pipeline: candidati multi-fonte → scoring
  → SOLO i top risolvono videoId via `vid_cache` (DB, TTL 14gg / 2gg per le
  negative — SOLO miss da ricerca completata: timeout/errori sono esito ignoto
  e non si scrivono, altrimenti il throttling YT seppellisce brani validi per
  48 ore) → interlaccio round-robin per artista. `stationForYou` ranka i
  simili da co-ascolti + Deezer + Last.fm; `radioForArtist` tiene ~1/3 di seed
  DISTRIBUITO; `radioForGenre` boosta gli artisti del tag già nei gusti;
  `stationNovita` usa rank chart + tag/co-occorrenze (funziona anche senza
  chiave Last.fm); le stazioni generiche hanno un "tilt" (`STATION_TAGS`):
  artisti del profilo coerenti col tema entrano in scaletta. **Fedeltà genere**
  (bug "preferiti d'altro genere nella stazione jazz"): il tilt sulle stazioni
  con `def.genre` richiede ≥2 tag collimanti (`wantHits`, match normalizzato +
  substring "italian trap"↔"trap" — i tag Last.fm non sono uniformi), e il gate
  condiviso `genreGate` (recommend.ts — USATO da stationQuery E finalizeRadio
  per le radio di genere) filtra TUTTE le fonti, `tag`/`tagtracks` compresi:
  il catalogo Deezer per-genere è un ombrello ('electro' copre techno/dnb,
  'rock' in Italia include il rap dei chart locali — verificato dal vivo:
  Tinashe/Charli/Sfera leakavano via seed Deezer). Regole del gate di genere:
  **primario iTunes = verdetto autorevole** con match STRICT (`wantHitsStrict`
  — 'pop' primario non copre 'italian pop'); primario fuori tema = veto
  irrevocabile (`hardOut`, non rientra nemmeno col pool tirato); senza
  primario serve prova specifica (tag NON-ombrello, `UMBRELLA_TAGS`) o nuvola
  concorde ≥2 prove; `mbSecondChance` salva i drop-bound via MusicBrainz
  (Vasco iTunes='Rock' → MB 'italian'). Post-score c'è il **veto di confine**:
  i candidati in zona-scaletta ancora senza classificazione pagano un lookup
  primario a budget ~8s (i correlati di coda con primario pop non entrano).
  `stationContinue` usa lo stesso `wantHits` per l'ancora — il match esatto
  lasciava derivare le radio di genere a ogni continuazione — e chiede i tag di
  TUTTI i candidati fresh (`fresh.length`): un cap più corto penalizzava
  sistematicamente gli artisti in coda all'upNext. `onboardArtists` parallelizza
  i lookup iTunes col pool `mapLimit` (curated/junk bypassati, ordine stabile). Le stazioni con
  `StationDef.genre` (gruppi `genere`/`sottogenere` — trap, grunge, bossa nova,
  jazz…) seminano il pool da `lastfmTagTopArtists`/`lastfmTagTopTracks` del tag
  + top Deezer dei migliori + query doppia "<g> hits" + "<g> music": la sola
  query YT "<genere> hits" restituiva hit fuori tema. **Rigenera (`prev`)**:
  i `prev` viaggiano da UI → IPC/remote → motore; `applyPrevCands` marca i
  visti `c.seen` e li confina in coda (`freshFirst`) — MAI riammetterli a
  pieno score né dropparli tutti: la soglia di riammissione segue il TARGET
  di output (stazioni 18-20, radio 26), sotto soglia restano come riempitivo.
  Pool tirato → refill da correlati dei sopravvissuti al gate (upNext top
  risolti + `deezerRelatedArtists` → top) in stazioni E radio di genere.
  Offline `offlineStation`
  usa `genrePool` (propri brani del genere + upNext + query curata) — semi
  upNext = brani/risultati DEL genere, mai like generici.
- **Timeout/latenza motore**: le API esterne hanno SEMPRE un budget — `j()`
  Deezer/Last.fm 12s, iTunes 10s via `itunesArtistGenre` (pool `itgSerialize`
  a 3 in volo — la coda seriale pura metteva 30+s sulle stazioni; il breaker
  persistente 4xx/10min copre il rate-limit), MusicBrainz 10s con pacing 1.1s,
  **fetch Innertube 15s** (custom `fetch` in `Innertube.create` — una search
  throttled pendeva minuti), `resolveVideoIds` ha `budgetMs` per-callsite +
  timeout 18s per-item. Regola: MAI una fetch senza `AbortSignal.timeout` nel
  motore, e ogni fan-out (lookup tag/prim/related/resolve) con cap numerico +
  deadline — un singolo stallo non deve sforare il timeout del client (45s
  rec:* sul telefono). **REGEX nel parsing = MAI quantificatori annidati**:
  `(?:[\w.]+[\s,/]*)+` in `cleanTitle` era backtracking catastrofico — un
  titolo YT con coda lunga/unicode congelava il MAIN in sync per minuti
  (ricerche e stazioni appese senza nessun errore, il bug "radio che non
  risponde"). Testare regex su titoli lunghi/unicode prima di metterle nel
  pipeline di parsing.
- **Nomi artista: MAI `norm()` come argomento delle API esterne**: `normText`
  ("AC/DC"→"acdc", "P!nk"→"pnk", "blink-182"→"blink182") serve SOLO a chiavi
  e confronti interni (pesi, dedup, blocchi) — passata a `lastfmArtistTags`/
  `lastfmSimilarArtists`/`deezerArtistTop`/`deezerRelatedArtists` fallisce i
  lookup o trova omonimi. `artistTagsOf` (recommend.ts) prende in INGRESSO i
  nomi originali e chiava l'output per norm; `artist_cooc`/`taste_profile`
  sono in forma norm → `artistRawNames(u)` (engine) recupera il nome reale da
  events/tracks. `deezerSearchArtist` non prende più `data[0]` cieco:
  `pickDeezerArtist` preferisce match norm esatto, poi substring, a parità
  `nb_fan` ("Nirvana" non risolve più in "Nirvana (UK)"). Test:
  `tests/artist-api-names.test.ts`.
- **Mai 'Sconosciuto' in scaletta**: `addCand` e `stationFilterCtx`
  (recommend.ts) e `tasteOrder` (offlineRec.ts) scartano candidati con artista
  `norm()==='sconosciuto'` — una riga senza artista reale appare rotta.
  In `ytparse.toTrack`, quando il byline manca, `splitTitleArtist` recupera
  "Artista - Titolo" dal titolo video (guard su lato artista ≤45ch non-metadato
  e lato titolo che non sia suffisso di versione: "- Remastered"/"- Live"
  NON si splittano) e i byline "- Topic" vengono strippati — test in
  `tests/ytparse.test.ts`.
- `rec:next` = continuazione radio col contesto: `stationCtx` in PlayerState
  ('station:<id>' | 'radio:artist:<n>' | 'radio:genre:<tag>', settato da
  playStation/startStation/startRadio) → `radioNext` chiama `rec.next`
  (upNext filtrato sui gusti + ancora al seme). Nei play successivi la regola
  è `stationCtxForPlay` (queueOps.ts): next/playAt/skip passano la STESSA
  reference di `player.queue` e conservano il contesto; solo cambiare lista
  (o un play singolo senza coda) lo azzera — NON azzerarlo a ogni play senza
  flag `radio`, o la radio perde il tema dopo il primo brano. Senza contesto
  fallback `yt.upNext` nudo. Offline: `offlineContinue` (offlineRec.ts) replica
  filtro/ordine con `localTaste` + `localSkipKeys` (localData.ts) — stessa
  chiave `trackBaseKey` per skip/hide/unlike accodati.
- Audit live: `node scripts/audit-stations.mjs` (13 check CDP: lista, no autoplay,
  play esplicito, radio infinita, back, radio genere), `node scripts/audit-spotify.mjs`
  (17 check: liked-list, mix genere, sidebar, enqueue, sleep timer, tile Sfoglia,
  radio default ON) e `node scripts/audit-stations-v2.mjs` (15 check su
  user-data-dir isolato: pertinenza gusti, blocco fuzzy, seed ~30%, rec:next,
  vid_cache — NON tocca l'istanza installata).

## Feature Spotify-like (dove vivono)

- `autoPlaylist` in recommend.ts accetta: `'top'|'nuove'|'liked'`, `artist:<n>`,
  `genre:<tag>` (mix di genere — i "Daily Mix"). La card "Brani che ti piacciono"
  è pinned in Playlists (`LIKED`) e in sidebar (LibrarySection). In `'top'` e
  `'liked'` affinità/dedup sono su `trackBaseKey`: `trackAffinity` è indicizzata
  sul titolo base, quindi la chiave esatta perderebbe remaster/feat./live.
- Sidebar "La tua libreria" (`LibrarySection` in Sidebar.tsx): preferiti pinned +
  playlist → `openAutoList('liked')` / `openPlaylistById(id)` (deep-link: lo store
  porta `autoOpen`/`plSel`, consumati da Playlists.tsx — pattern one-shot: il
  consumer deve resettare a null).
- `enqueue(t)` nello store = "Aggiungi in coda" (dedup su videoId E artist|title).
- Sleep timer: `sleepAt`/`sleepEndOfTrack`/`setSleepTimer` nello store; la pausa
  "a fine brano" è consumata in PlayerBar `onEnded` (se lo aggiungi altrove,
  consuma il flag UNA sola volta). UI: SleepTimer in PlayerBar + MobileSleep in
  NowPlaying (la barra lo nasconde su mobile).
- `player.radio` default ON + persistito in `mh-pref-player` (autoplay Spotify).
  `radioNext` dedup-a e usa `appendRadioFresh` (queueOps.ts): il prossimo è il
  PRIMO fresco alla lunghezza pre-concat — in shuffle `queueIndex+1` sarebbe un
  brano già suonato — poi trima la coda (25 brani dietro l'indice).
- Menu ⋮ universale di TrackRow: coda, radio artista, playlist, CD. Su mobile
  (<768px) la riga mostra SOLO Cuore+⋮ e il menu diventa bottom-sheet con tutte
  le azioni (CD, download PC/telefono, dislike, sposta, rimuovi) — il titolo
  ha priorità di spazio. Desktop invariato: icone on-hover + popover ancorato.
- NowPlaying è un overlay `fixed inset-0 z-[80]` renderizzato in portal: mentre
  è aperto la mini PlayerBar usa `hidden` (niente controlli duplicati) ma resta
  montata per gli `<audio>`; il banner offline resta sotto e va a capo su mobile.
  Il box video ha watchdog 9s/falsy→fallback copertina: mai rettangolo nero offline.
  Il chip "stream a rischio" è solo per sorgenti remote (`!cur.filePath`).
- NowPlaying ha un footer trasporto proprio (seek + minutaggio + Prev/Play/
  Next): su mobile è l'UNICO scrub preciso (la mini-bar non ha slider) e in
  fullscreen gli unici comandi. In cinema-idle sparisce col resto della UI.
- Gate stazioni PC zero-config: i semi 'tag'/'tagtracks' vengono da
  `tagTopArtists`/`tagTopTracks` in sources.ts — cascata Last.fm (se chiave)
  → catalogo Deezer per-genere (`/genre` + `/genre/{id}/artists` +
  `/chart/{id}/tracks`, zero-config). `sceneVeto` distingue junk universale
  (karaoke/kids/tribute) e scene REGIONALI calibrate su `settings.country`
  (in India Bollywood è tema, non leak).

## Player/ricerca — trappole risolte in review critica (non reintrodurle)

- **Crossfade vs repeat 'one'**: il fade di coda (onTime, ultimi 6s) chiama
  `playAt(ni)` → con repeat='one' la ripetizione spariva di soppiatto.
  Regola: `repeat==='one'` MAI avvia crossfade in onTime (onEnded riparte da 0).
- **Repeat 'all' con coda di UN solo brano**: `pickNextIndex` torna
  `queueIndex`; un `play()` normale non ri-innesca gli effect perché il
  videoId è immutato e l'audio resta muto in fondo allo stream. `store.next`
  emette `mh-media-restart` (senza ricostruire lo stato player) e PlayerBar lo
  consuma come seek 0 + play sull'elemento attivo — regressione in
  `tests/repeat-restart.test.ts` e `scripts/audit-ghost-play.mjs` (fase F).
- **MediaSession/notifica stale**: `stopSession()` DEVE essere chiamato quando
  `player.current` diventa undefined (PlayerBar effect su [videoId,playing]) —
  senza di essa la notifica/lockscreen Android resta appesa al brano morto.
  Anche `navigator.mediaSession.metadata = null` a coda svuotata.
- **Search debounce**: `lastQ.current` si aggiorna DENTRO `doSearch` — se lo
  settano i caller (cronologia/top-artist chips) uno si dimentica e il debounce
  ri-spara la fetch a 450ms. TopResult 'song' NON è detto sia in res.songs
  (dedup YT): `openTop` ha un TrackRef sintetico di fallback — senza, il tap
  su "Risultato principale" non faceva nulla.
- **Pattern touch**: `opacity-0 group-hover:opacity-100` lascia i bottoni
  INVISIBILI MA TAPPABILI su mobile (coda in NowPlaying, swap/togli in
  Assistant, dismiss in Downloads) → su azioni reali aggiungere sempre
  `max-md:opacity-100` (o l'intero pannello `max-md:hidden` di proposito).
- **Onestà messaggi standalone**: un catch di `addDownload`/`importFiles` scatta
  SOLO a PC vivo (offline non rilancia — accoda) → il toast non può dare la
  colpa al PC. Toast bulk ("avviati"/"in preparazione") devono distinguere
  job reali da `pending-*` accodati e non navigare a schermate vuote.
- **Unhandled rejection sweep**: ogni `api().*().then(setX)` vuole il `.catch`
  (a PC morto le call rifiutano); anche nei boundary (diag.report) e nel
  drag&drop import.
- **Coda in pausa = nessun avanzamento**: gli errori di load (`onErr`,
  watchdog, `.catch` di `srcOf`) mentre `player.playing` è false NON chiamano
  `next()` — `next()→play()` accenderebbe `playing` da solo (bug "ghost play":
  coda ripristinata al boot svuotata a colpi di toast). `errOrSkip` e i catch
  marcano `loadFailedVid` + un solo toast; un Play esplicito ri-innesca il
  load via `retry` nell'effect `player.playing`. Gli skip armati a 800ms
  ri-controllano `playing && videoId` prima di `next()` (una pausa dell'utente
  nella finestra annulla lo skip e marca il retry). E `a.play()` NON si
  restituisce al `.then` di `srcOf`: il suo rifiuto ricadrebbe nel `.catch`
  contando due volte lo stesso errore — il canale unico è l'evento `error`
  dell'elemento. Audit: `node scripts/audit-ghost-play.mjs` (15 check CDP).
- **`row-cv` = contain:paint**: `content-visibility:auto` su `.track-row`
  taglia OGNI figlio che eccede i 60px della riga — anche `position:fixed`
  (il containment crea il containing block). Il menu ⋮ di TrackRow vive in un
  `createPortal` su `document.body` ancorato al rect del pulsante (flip in su
  vicino al bordo basso, overlay z-80 per il click fuori, chiusura su
  scroll/resize/Esc). MAI riportare dropdown/popover dentro `.row-cv`.
- **`loadPref` vs 'null' letterale**: `JSON.parse('null')` ritorna null e i
  consumer crashano (`mh-pref-player.shuffle` → boot rotto) o leggono male
  (`mh-pref-volume` → `Number(null)`=0 → muto). loadPref ricade sul fallback:
  una chiave con 'null' NON è un valore valido, non reintrodurre il pass-through.

## Installer NSIS (build/installer.nsh) — trappole risolte, NON reintrodurle

- **MAI pacchettare node_modules con build intermediates**: `resources\app.asar.unpacked`
  con path >260 char (es. `@capacitor/android\...\*.class`) fa abortire il VECCHIO
  uninstaller in update: `uninstallOldVersion` lo lancia silent → `atomicRMDir` rinomina
  ogni file in `$PLUGINSDIR\old-install` → destinazione >MAX_PATH → `Abort` → exit 2 →
  l'installer riprova 5 volte → dialog "MasterHype non può essere chiuso" in loop
  infinito (messaggio fuorviante: vale per QUALSIASI fallimento, non solo processi).
  `@capacitor/**` è escluso in `files` di electron-builder.yml — mantenerlo.
- `customInit` (in .onInit, PRIMA delle pagine) fa `_mhPrepare $INSTDIR`: taskkill /F
  dell'app (tray-resident: WM_CLOSE non basta) + kill per-path di TUTTO ciò sotto
  INSTDIR (yt-dlp/ffmpeg orfani in resources\bin) + attesa ~15s + pre-delete di
  `app.asar.unpacked` via **robocopy /MIR** (rd/Remove-Item falliscono su path >260).
- `customCheckAppRunning` sostituisce il check electron-builder di default: quello
  originale attende solo ~4s (2 giri) mentre l'albero Electron impiega ~5-6s a morire
  → falso "cannot be closed". La nostra versione kill+attende ~15s, niente dialog.
- `customUnInstallCheck` fa Return senza check d'errore: se il vecchio uninstaller
  esce non-zero l'update prosegue comunque (i file nuovi vengono copiati sopra).
- Diagnostica riusabile in `scripts/`: `diag-installer.ps1`, `diag-locks.ps1`,
  `inspect-installer.ps1`, `inspect-uninstaller.ps1`, `drive-uninst.ps1`,
  `test-update-running.ps1` (update /S con app running — exit 0 atteso).

## Vincoli ambiente

- Windows, Node 24, ffmpeg su PATH; NO python/dotnet SDK/rust
- `ELECTRON_RUN_AS_NODE=1` può essere settato dall'IDE → Electron gira come Node: rimuoverlo sempre
- npm ≥11 blocca i postinstall non approvati (allow-scripts): dopo `npm ci` il
  binario Electron può mancare (`node_modules/electron/dist` assente) →
  `node node_modules/electron/install.js`. In CI non serve (electron-vite
  build non lancia il binario); anche electron/esbuild possono risultare
  "not yet covered by allowScripts" — warning benigno finché il dev gira.
- BurnHelper: solo C# 5 (no `=>` membri, no `$""`, no `?.`)
- Spotify API nuove app: `/recommendations`, `/related-artists`, `/audio-features` vietati → similarità via Last.fm/Deezer
- Masterizzazione testabile solo con masterizzatore USB collegato

## Sistema visivo e verifica grafica

- La sorgente del logo è `logo/oplay.svg`: **OPLAY neon** — anello "O" aperto a destra con triangolo Play arrotondato su disco scuro essenziale, glow a 2 strati + filamento interno nel gradiente sunset teal→arancio, orbe ambientali negli angoli che riprendono il bgfx dell'app. Il design è circolare e centrato nella safe zone (66%) per Android Adaptive Icon, `ic_launcher_monochrome.xml` (themed icon) e `ic_notification.xml` (24dp), oltre che per splash e `Logo.tsx` (border-radius 50%). `make-icon.mjs` e `make-installer-art.mjs` usano questa sorgente (crop TILE 84,84 lato 1880; TIGHT 290,290 lato 1468 per icone ≤32px); i componenti consumano PNG relativi. Sfondo nativo/launcher/splash: `#090e10`. Attenzione: il master usa filtri feGaussianBlur — la rasterizzazione sharp è più lenta (~20s per tutti gli asset), è normale.
- I sei temi classici sono definiti in `src/renderer/src/index.css` (`sunset`, `ocean`, `lime`, `violet`, `gold`, `mono`) e cambiano `--color-accent`/`--color-accent2`. `appearance.ts` contiene ID/nomi e i due colori dei selettori; valori persistiti sconosciuti tornano a `sunset`. I pulsanti su accent chiaro possono usare `--color-ink` quando il bianco non basta.
- `tests/appearance.test.ts`: coerenza swatch↔CSS, fallback, persistenza/live. `node scripts/audit-appearance.mjs` dopo `npm run build`: Electron con profilo temporaneo isolato, server/autostart/update disattivati; verifica sei temi, reload, navigazione a 320/390/768/1365px, movimento ridotto e player; screenshot in `release/visual-audit/` (override con `MH_AUDIT_OUT`). Non usa i dati dell’app installata.
- `node scripts/audit-loading.mjs` dopo `npm run build`: audit CDP isolato degli stati di attesa — boot rallentato oltre 900ms, stage dello splash, skeleton libreria/ricerca/stazione, annullamento/ricerca cancellata, errore chunk con recupero. Screenshot in `release/visual-audit/` (override con `MH_AUDIT_OUT`).
- Altezza navigazione mobile condivisa: `--mobile-nav-height` include `safe-area-inset-bottom`; player e notifiche devono rispettarla. Le transizioni Framer usano `MotionConfig` con preferenza utente/sistema, oltre alla regola CSS per movimento ridotto.
- `npm run build:android -- --local` verifica una build firmata senza bump versione e senza copiare APK/feed nella cartella dell’app installata: output separati `release/design-preview/` e `build/apk-preview/` (ignorati da Git). Sono build di verifica, non una nuova release; non attivano aggiornamenti automatici. Il percorso di release normale resta invariato.
- Installer di anteprima: usare l’API `electron-builder.build` con `publish: 'never'`, output `release/design-preview` e hook `beforePack` che cambia SOLO `extraResources.find(r => r.to === 'apk').from` in `build/apk-preview`. Passare un nuovo array `extraResources` nell’override lo concatena al file YAML: doppie copie concorrenti dei binari causano `EBUSY`. L’override CLI `.extraResources.2.from` invece non supera la validazione dello schema.

## Hardening pass (ottobre 2026) — vincoli da non regredire

- **webPreferences**: `will-navigate` in index.ts blocca la navigazione
  interna verso URL esterni (li apre nel browser di sistema) — il renderer
  resta solo su file:///dev-server. `setPermissionRequestHandler` nega
  TUTTE le permission web sul desktop (il QR scanner vive solo sul telefono).
- **Header server remoto**: `X-Content-Type-Options: nosniff` +
  `X-Frame-Options: SAMEORIGIN` su ogni risposta (anti MIME-sniffing e
  anti-clickjacking — la pagina di pairing non deve essere ingabbiabile).
- **CSP index.html**: include `object-src 'none'; base-uri 'self';
  form-action 'none'` — po.html resta same-origin. MAI `frame-ancestors`
  nel `<meta>`: Chromium lo ignora e logga un errore a ogni avvio (l'anti-
  iframe è l'header X-Frame-Options del server remoto).
- **Failover SW proxy**: dopo un cambio di `conf.base` in probeRemoteHealth
  chiamare SEMPRE `swAnnounce()` — senza, /__pc/* resta puntato al base
  morto (media rotti fino al re-pairing).
- **importLocalFile**: "dentro la libreria" = confronto di directory
  normalizzata con separatore, MAI startsWith nudo (falso positivo su
  directory sorelle "MasterHypeExtra").
- **package.json**: solo `electron-updater` + `youtubei.js` in
  `dependencies` (importati dal main, externalizzati da electron-vite);
  tutte le dep del renderer sono `devDependencies` (bundled da vite) —
  un dep spostato in `dependencies` gonfia l'asar senza motivo.
- Root repo: screenshot in `docs/screenshots/`, LICENSE MIT presente,
  `engines.node >= 22.5` (node:sqlite).

## Secondo passaggio (ottobre 2026) — vincoli da non regredire

- **Renderer minificato** (`minify: 'esbuild'` in electron.vite.config.ts):
  electron-vite lo spegne di default, ma questo bundle va anche ai telefoni
  (Wi-Fi + APK). JS totale 3.5MB → 1.7MB, entry 758KB → 290KB. youtubei.js usa
  `constructor.name` solo nei messaggi d'errore: minificazione sicura. Verifica
  dopo ogni cambio di build: `audit-appearance.mjs` + `audit-loading.mjs`.
- **Shuffle a sacchetto** (`src/renderer/src/shuffle.ts`, puro + test): ogni
  brano esce una volta per giro; giro finito → repeat 'all' ne apre un altro,
  altrimenti fine coda (radio o stop). `pickNextIndex` nello store è l'UNICA
  scelta del brano successivo — la usano `store.next` E il crossfade di
  PlayerBar (mai più due random diversi). `onEnded` delega a `next()` dopo
  repeat-one/sleep. Il giro si azzera a ogni NUOVA coda (`newQueueContext`:
  play da altra lista, stazione, radio, ripristino coda).
- **"Indietro" unico** in `store.prev`: >3s ricomincia il brano (via evento
  `mh-media-seek`, gestito da PlayerBar), in shuffle risale `playHist`
  (ordine reale di ascolto). Bottone, tasti media, Ctrl+←, lockscreen e
  notifica Android passano TUTTI da lì. La posizione arriva da
  `notePlaybackPos` (variabile di modulo, non stato zustand: niente re-render).
- **Media Session web**: `seekto/seekbackward/seekforward/stop` +
  `setPositionState` (dentro `pushMs`) — timeline e scrub nell'overlay
  multimediale di Windows e nei controlli del browser.
- **Scritture atomiche** (`src/main/fsAtomic.ts`): settings.json, coda
  download, attese playlist → tmp + fsync + rename. settings.json ha la copia
  `.bak` dell'ultimo avvio riuscito: un file troncato da un blackout ripiega
  lì invece di azzerare cartella libreria/chiavi/codice del PC.
- **Server remoto**: codice admin confrontato con `timingSafeEqual` sugli
  sha256; `/pair` (unica route anonima) legge al massimo 4KB e non minta
  device se il client è sparito; upload omonimi in parallelo → 409.
- **Import locale**: un file già importato (anche nel cestino) non viene
  ricopiato né riconta l'evento 'download' (prima: copia orfana + gusti
  gonfiati a ogni re-drop). `localVideoId(path)` in library.ts.
- **Downloader**: tetto di 200 job finiti in memoria (tray-resident per
  settimane).
- **Android**: `allowBackup="false"` (il backup cloud clonava il device token)
  e `PlaybackService exported="false"` (qualsiasi app poteva avviarlo con
  extras arbitrari). Notifica/tasti media funzionano lo stesso: PendingIntent
  dell'app + MediaSession.Callback.
- **Lint**: `npm run lint` (ESLint 10 flat config, `eslint.config.mjs`) in CI
  insieme a typecheck/test/build e a `npm audit --omit=dev` (prod a 0 vuln).
  `npm run check` = tsc + eslint + vitest. rules-of-hooks è errore;
  exhaustive-deps warning con disable inline motivati.
- **CI**: `permissions: contents: read`, `concurrency` cancel-in-progress,
  timeout 30min. Dependabot settimanale raggruppato (major a mano).

## Passaggio segnali telefono-first (novembre 2026) — vincoli da non regredire

Il telefono è il dispositivo di ascolto primario, il PC la stazione di
masterizzazione: i due si incontrano raramente. Tutti i fix sotto servono a
far sì che i segnali del telefono sopravvivano intatti a settimane di
distacco. Regressione coperta da tests/taste-parity/taste-fold/local-data.

- **Timestamp end-to-end**: ogni play/skip/listen nasce con il suo `ts` vero
  sul telefono e lo CONSERVA attraverso coda → drain → `/api/call` → handler →
  `engine.recordListen`/`library.recordEvent`. Il server SANITIZZA il ts
  (clamp [now−400gg, now]) ma non lo ignora mai: `enrichEvent` calcola
  hour/dow/co-occorrenze dal ts dell'evento, non dal momento del drain.
  Senza questo la raffica del drain falsava il contesto orario (tutto
  all'ora della riconnessione) e creava co-occorrenze spurie tra sessioni
  distanti. MAI reintrodurre destructuring che scarta `ts` nel drain.
- **Annullamento play→skip** (`annulPlaysForSkips` in shared/taste.ts,
  `annulPairedPlay` in library.ts, finestra base `SKIP_ANNUL_WINDOW_MS = 300s`
  estesa a `max(300s, playedS+30s)` dal `playedS` che lo skip porta con sé):
  lo skip cancella il play più recente della stessa traccia nella finestra —
  altrimenti il saldo +1/−1 è zero e lo skip non è un segnale. La finestra
  adattiva copre anche gli skip a metà di brani lunghi (>10min, prima fuori
  portata); il candidato è SEMPRE il play più recente, quindi play completati
  più vecchi non vengono mai toccati. La compensazione sul profilo è quella
  DECADUTA al ts del play (`-decayedWeight(signalWeight('play'), row.ts)`:
  la coppia si annulla esattamente, niente sconto extra su play datati), il
  `play_count` del file viene revertito (le "più ascoltate" non contano gli
  skip) e le co-occorrenze mediate dal play cancellato sono decrementate
  (coppia col predecessore e col successore nella sessione — niente forza
  fantasma sull'artista saltato). Idempotente: il secondo skip non trova il
  play → niente doppia compensazione.
- **Skip rilevato nel flush centralizzato** (PlayerBar.flushListen): lo skip
  si registra quando il brano viene abbandonato prima del 50% (ratio
  played/dur, fallback played<30s se durata ignota) per TUTTI i percorsi —
  bottone, tasti media, scorciatoie, autoplay — non solo il click sul bottone.
  Le cascate di errore (`errOrSkip` per stream morti) NON sono skip: flag
  `autoSkip` le esclude. Il buco 30s−25% (nessun segnale né skip né listen)
  è chiuso per costruzione.
- **Copie telefono → PC** (`src/renderer/src/phoneCopySync.ts` +
  `importPhoneCopy` in downloader.ts): al resync e dopo ogni download sul
  telefono, i blob IndexedDB dei brani phone-only (id<0, videoId noto, non
  già sul PC) salgono via `/api/upload?vid=<videoId>` — dedup per videoId,
  mai doppioni. Dopo l'upload `phoneMigrateId` mappa l'id sintetico negativo
  sull'id reale di libreria: il brano diventa masterizzabile. Solo LAN
  (mai via Tailscale/4G: la banda mobile costa e il CD è comunque a casa).
  **Capability negotiation**: `/api/info` espone `caps.phoneCopyUpload`; il
  telefono nuovo con PC pre-update NON carica (il vecchio server ignorerebbe
  `?vid` e importerebbe copie anonime doppione). `learnCaps`/`serverHasCap`
  in renderer/remote.ts.
- **Salva playlist del CD Builder** (`saveCdPlaylist`): la playlist è sul PC e
  accetta solo id SQLite reali. Prima si risolve per videoId una copia
  phone-only già sincronizzata; righe `phoneOnly`/id≤0 non sincronizzate si
  scartano, mai `addRef` "sperato". Ogni add è isolata: una FK fallita non
  abortisce i brani restanti e il toast riporta added/failed/skipped.
  Regressione in `tests/cd-playlist-save.test.ts`.
- **Evento 'download' anche per i download sul telefono** (store.downloadToPhone):
  scaricare 200 brani sul telefono è il segnale positivo più forte che esista
  (peso 2.5) — prima valeva zero nel profilo. La union dei tipi evento include
  'download' in handlers/library/preload/pendingSync/store.recordRemote.
- **Refresh cache gusti al resync** (App.tsx): dopo un drain che ha inviato
  segnali, taste/affinity/negatives si rileggono dal PC — altrimenti la vista
  gusti locale REGREDIVA allo snapshot pre-drain non appena le code si
  svuotavano (mergeTaste = cache + pending).
- **Cap code con eviction per valore** (pendingSync.capEvents): oltre CAP la
  coda eventi butta prima i `play` (segnale più debole e ridondante), poi i
  `partial`; like/skip/listen-complete/download sopravvivono il più a lungo
  possibile. Mai più evaporazione FIFO indiscriminata dei segnali forti.
- **ytCall ripiega sul diretto anche per errore APPLICATIVO del PC** (non solo
  PC morto): PC vivo con internet morto/YouTube che blocca il suo IP non deve
  più uccidere ricerca/upNext/charts/lyrics sul telefono con il suo 4G
  funzionante — stessa policy che ytCallStream ha sempre avuto. La ricerca è
  l'unica eccezione storicamente rimasta, ora allineata.
- **Motore gusti offline in parità temporale e di genere** (localData.
  foldTasteSignals + collectGenreSignals): i segnali locali si replayano con
  la semantica ESATTA di bumpTaste — decadimento half-life 45/90gg ancorato
  al ts reale del gesto, mai somma grezza. I generi crescono per SPILLOVER
  (TAG_SPILL 0.35 del segnale artista → genere noto), non per conteggio del
  catalogo. La conoscenza artista→genere (spillGenres) è la STESSA cache
  `mh-itunes-genres` del gate: UNICA copia in memoria write-through con
  merge-on-write — mai due mappe parallele (si cancellavano a vicenda).
- **Assistente offline in parità strutturale** (offlineRec.offlineAssistant):
  stesso parser del prompt del PC (shared/promptParse.ts — VIBE_TAGS inclusi,
  fonte unica), seed in testa che bypassano il vibe, esclusioni a parole
  intere, negativi/bloccati fuori, tilt vibe via generi locali, preferiti che
  rispettano il vibe, miscelazione discoveryPct, cap 3/artista, dedupe
  titolo-base, tetto minuti. La differenza residua dal PC è solo il pool di
  partenza (YouTube diretto vs Deezer/Last.fm) — dichiarata in explanation.
- **Stazione per-te offline**: tasteOrder (peso artista × boost contestuale
  ×1+0.6·ctx, affinità brano decaduta) + interleaveExplore con co-ascolti
  locali ogni ~4 posizioni — mai più shuffle cieco.

## Passaggio telefono-device-principale (dicembre 2026) — vincoli da non regredire

- **Artisti placeholder MAI nel profilo gusti (invariante, dicembre 2026)**:
  'Sconosciuto' (fallback ytparse su upload senza artista), 'Importato' (file
  locali senza tag), 'Unknown Artist', 'Various Artists'… NON sono entità
  reali. Il motore li escludeva già dai suggerimenti come candidati ma
  continuava a IMPARARLI: peso gigante in cima ad "Artisti che ami" (nel DB
  reale 'sconosciuto' era 7° con 121 punti) + co-occorrenze fantasma.
  `isPlaceholderArtist`/`PLACEHOLDER_ARTISTS` in shared/taste.ts è l'UNICA
  lista — filtra in applyArtistSignal+recordListen+enrichEvent cooc (PC) e
  pushTaste+collectArtistSignals+cooc compattati (telefono): l'EVENTO resta
  storia d'ascolto (statistiche), il gusto e le coppie no. Migrazione DB
  passo 3 = bonifica delle righe taste_profile/artist_cooc esistenti (gli
  eventi NON si toccano); localAgg si auto-bonifica in lettura (loadAgg).
  Test: engine.test.ts, local-agg.test.ts, taste-parity.test.ts.
- **Vetrina Home: memoria anti-ripetizione SLOT-AWARE (invariante)**:
  `mh-hero-last` salva `{slot, vid}` via writeHeroMemory e l'esclusione vale
  solo da una finestra all'altra (readHeroMemory torna undefined dentro lo
  stesso slot). Mai salvare il vid nudo riletto a ogni render: il brano in
  vetrina si auto-escludeva, il pick rimbalzava sul candidato accanto e
  viceversa — copertina che alterna due brani a ogni re-render. Regressione
  in tests/hero-pick.test.ts.
- **localAgg.ts — memoria compattata permanente**: in modalità senza PC le
  code pendingSync non drenano MAI e i cap (1500 eventi/800 listen) bastano
  per 3-8 settimane di uso intenso: l'eviction cancellava la storia più
  vecchia nel nulla. Ora gli espulsi si COMPATTANO in `mh-local-agg:u<id>`
  (pesi gusto artista/genere, saldi affinità, conteggi skip/play, contesto
  orario, co-ascolti) con matematica ESATTA: il fold gusto è una macchina a
  stati (w,t) — compattare una fetta e riprendere dopo = fold unico; affinità
  idem (half-life unica 40gg); negativi con la macchina a stati decaduta
  (negCountStep/negCountAt, half-life 90gg — compattare non congela i
  conteggi: il perdono temporale funziona anche dentro l'aggregato);
  ctx/cooc con decadimento continuo (60/120gg, approssimazione documentata
  della finestra PC).
  **Nessun doppio conteggio per costruzione**: ogni evento sta in UN solo
  posto — coda (drena al PC), aggregato (espulso: il PC non lo vedrà mai) o
  PC (drenato). L'aggregato migra `:u1→:u<id>` al pairing come le altre
  chiavi namespacizzate. I read path di localData (localTaste/mergeTaste/
  localAffinity/localSkipKeys/localContextBoosts/localCooc) lo fondono
  sempre: MAI leggerli senza — in standalone puro è l'unica storia lunga.
- **Isteresi di eviction** (`EVICT_SLACK=200` in pendingSync): si compatta
  una fetta intera superando CAP+SLACK, non 1-2 voci a play — la riscrittura
  dell'aggregato resta rara. L'eviction per valore (play sacrificati prima)
  resta: per l'utente accoppiato i segnali forti devono restare in coda fino
  al drain del PC; per lo standalone cambia solo l'ordine di compattazione.
- **tasteReset azzera ANCHE l'aggregato** (clearLocalAgg, sia quando la op
  viene accodata sia quando il reset riesce online in Settings.tsx): resetAt
  blinda le compattazioni successive — un segnale pre-reset non risorge mai.
- **mh-aff-cache ora decade** dall'ancora `at` (half-life 40gg): prima i
  saldi cachati restavano congelati nel tempo — divergenza risolta, non
  reintrodurla.
- **Onboarding standalone**: le proposte da classifiche dirette YouTube
  passano per junkTrack (i canali-compilation non sono seed validi) — il PC
  ha il filtro curato/iTunes, il telefono no, ma il filtro è condiviso.
  Il filtro anti-compilation è a strati: parole-tema singole ("jazz",
  "chill", "tv", "gym"…) NON bastano; suffissi solo come parola finale
  separata + whitelist artisti veri; artista verificato da catalogo o peso
  positivo nel profilo (artista/brano) non è mai spam. La durata >13min è
  solo un indizio da combinare con titolo/artista generici, non un veto.
- Test: `tests/local-agg.test.ts` — esattezza del fold incrementale,
  sopravvivenza di gusti/negativi/affinità al cap, wipe su reset, annullamento
  play→skip dentro la compattazione.
