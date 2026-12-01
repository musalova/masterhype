import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Download, Disc3, ListPlus, ThumbsDown, Trash2, ChevronUp, ChevronDown, Smartphone, Loader2, MoreHorizontal, ListEnd, ListStart, Radio } from 'lucide-react';
import { motion } from 'framer-motion';
import { useApp } from '../store';
import { api, isRemote } from '../api';
import { pcGone, isOnline, syncNote, isStandalone } from '../remote';
import { phoneVidId } from '../phoneLocal';
import { pushBack } from '../backStack';
import { CoverImg } from './CoverImg';
import type { TrackRef, LibraryTrack, Playlist } from '../../../shared/types';

// Menu ⋮ di un brano: desktop = popover ancorato al bottone (rovesciato in su
// se lo spazio sotto non basta), mobile = bottom-sheet con intestazione brano.
// Estratto da TrackRow per essere riusabile anche dai poster della vista
// griglia — stesse azioni, stesso comportamento, un solo posto da mantenere.
// TODO(unify): migrare anche TrackRow a questo componente ed eliminare la copia inline.
export function TrackMenuButton({ t, showAddCd = true, showRemove = false, dangerRemove = false, onRemove, move, btnClassName }: {
  t: TrackRef | LibraryTrack;
  showAddCd?: boolean;
  showRemove?: boolean;
  dangerRemove?: boolean;
  onRemove?: () => void;
  move?: (dir: -1 | 1) => void;
  btnClassName?: string;
}) {
  const lib = t as LibraryTrack;
  const addDownload = useApp((s) => s.addDownload);
  const addToCd = useApp((s) => s.addToCd);
  const downloadToCd = useApp((s) => s.downloadToCd);
  const dislike = useApp((s) => s.dislike);
  const toast = useApp((s) => s.toast);
  const nav = useApp((s) => s.nav);
  const libTrack = useApp((s) => (lib.id != null ? lib : s.library.find((x) => x.videoId === t.videoId)));
  const pid = lib.id ?? (t.videoId ? phoneVidId(t.videoId) : null);
  const onPhone = useApp((s) => (pid != null && s.phoneIds.has(pid)));
  const phoneBusy = useApp((s) => (pid != null && s.phoneDl.has(pid)));
  const phoneOnly = !!lib.phoneOnly;
  const downloadToPhone = useApp((s) => s.downloadToPhone);
  const removeFromPhone = useApp((s) => s.removeFromPhone);

  const [menu, setMenu] = useState(false);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<CSSProperties>({});
  const [confirming, setConfirming] = useState(false);
  const [pls, setPls] = useState<Playlist[]>([]);
  const [plsLoading, setPlsLoading] = useState(false);
  const inLib = lib.id != null || !!libTrack;

  // Il menu si apre subito: la lista playlist arriva un attimo dopo —
  // su remoto la fetch può durare e un click "muto" sembra un bug
  const openMenu = () => {
    setMenu(true);
    if (t.videoId && !pls.length && !plsLoading) {
      setPlsLoading(true);
      void api().playlists.list()
        .then(setPls)
        .catch(() => setPls([]))
        .finally(() => setPlsLoading(false));
    }
  };

  // Il menu vive in un portal su <body> (content-visibility/contain:paint dei
  // contenitori taglierebbe qualsiasi figlio, anche fixed). Chiusura: scroll
  // esterno, resize, Esc, click sull'overlay, tasto indietro Android.
  useEffect(() => {
    if (!menu) return;
    const onScroll = (e: Event) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    const popBack = pushBack(() => { setMenu(false); return true; });
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    document.addEventListener('keydown', onKey);
    return () => {
      popBack();
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  // <768px il menu diventa bottom-sheet e accoglie anche le azioni di riga
  // (nascoste su mobile). Il flag si valuta all'apertura — la vista è effimera.
  const mobile = window.innerWidth < 768;
  const mi = mobile
    ? 'w-full flex items-center gap-3 px-4 py-3 text-sm hover:bg-line/60 active:bg-line/80'
    : 'w-full flex items-center gap-2 px-3 py-1.5 text-[13px] hover:bg-line/60';
  const isz = mobile ? 16 : 14;

  const menuBody = (
    <>
      {mobile && (
        <>
          {/* Intestazione brano: contesto dello sheet (come Spotify) */}
          <div className="px-4 pt-1 pb-2.5 flex items-center gap-3 border-b border-line/60 mb-1">
            <div className="w-10 h-10 rounded-lg bg-panel overflow-hidden shrink-0">
              <CoverImg src={t.thumbnail} trackId={pid} videoId={t.videoId} className="w-full h-full object-cover" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold truncate">{t.title}</div>
              <div className="text-xs text-dim truncate">{t.artist}</div>
            </div>
          </div>
          {/* Azioni di riga: su mobile la riga mostra solo Cuore+⋮, il resto è qui */}
          {showAddCd && !phoneOnly && !isStandalone() && (
            <button onClick={() => { setMenu(false); if (libTrack) addToCd(libTrack); else void downloadToCd(t); }} className={mi}>
              <Disc3 size={isz} className="text-dim" /> {libTrack ? 'Aggiungi al CD' : 'Scarica e aggiungi al CD'}
            </button>
          )}
          {!inLib && !isStandalone() && (
            <button onClick={() => { setMenu(false); void addDownload(t).catch(() => toast(`Download sul PC non avviato — ${isRemote() && !isOnline() ? pcGone() : 'riprova'}`, 'info')); }} className={mi}>
              <Download size={isz} className="text-dim" /> Scarica in libreria (sul PC)
            </button>
          )}
          {isRemote() && pid != null && !phoneBusy && (
            <button onClick={() => { setMenu(false); if (onPhone) void removeFromPhone(pid); else void downloadToPhone(t).catch(() => {}); }} className={mi}>
              <Smartphone size={isz} className={onPhone ? 'text-accent' : 'text-dim'} fill={onPhone ? 'currentColor' : 'none'} />
              {onPhone ? 'Rimuovi dal telefono' : 'Scarica sul telefono (offline)'}
            </button>
          )}
          {move && (
            <>
              <button onClick={() => { setMenu(false); move(-1); }} className={mi}><ChevronUp size={isz} className="text-dim" /> Sposta su</button>
              <button onClick={() => { setMenu(false); move(1); }} className={mi}><ChevronDown size={isz} className="text-dim" /> Sposta giù</button>
            </>
          )}
          <button onClick={() => { setMenu(false); dislike(t); }} className={mi}>
            <ThumbsDown size={isz - 1} className="text-dim" /> Meno così — il motore impara
          </button>
          {showRemove && (
            <button
              onClick={() => {
                if (!dangerRemove || confirming) { setConfirming(false); setMenu(false); onRemove?.(); }
                else { setConfirming(true); setTimeout(() => setConfirming(false), 3000); }
              }}
              className={`${mi} ${confirming ? 'text-red-400' : ''}`}>
              <Trash2 size={isz} className={confirming ? 'text-red-400' : 'text-dim'} />
              {confirming ? 'Sicuro? Elimina anche il file' : 'Rimuovi'}
            </button>
          )}
          <div className="border-t border-line/60 my-1" />
        </>
      )}
      {/* Azioni rapide stile Spotify: coda e radio valgono per ogni brano */}
      <button onClick={() => { setMenu(false); useApp.getState().playNext(t); }} className={mi}>
        <ListStart size={isz} className="text-dim" /> Riproduci dopo
      </button>
      <button onClick={() => { setMenu(false); useApp.getState().enqueue(t); }} className={mi}>
        <ListEnd size={isz} className="text-dim" /> Aggiungi in coda
      </button>
      <button onClick={() => { setMenu(false); useApp.getState().openStation({ kind: 'radio', radioKind: 'artist', value: t.artist }); }} className={mi}>
        <Radio size={isz} className="text-dim" /> Radio di {t.artist}
      </button>
      {/* Qualsiasi brano, anche non scaricato (stile Spotify): se non è in
          libreria il PC lo scarica e lo aggiunge appena pronto; senza PC
          la playlist si aggiorna subito sul telefono e si sincronizza dopo */}
      {!!t.videoId && (
        <>
          <div className={`${mobile ? 'px-4 py-2' : 'px-3 py-1.5'} text-[11px] text-dim uppercase tracking-wide border-t border-line/60 mt-1`}>Aggiungi a playlist</div>
          {plsLoading && <div className={`${mobile ? 'px-4 py-3' : 'px-3 py-2'} text-xs text-dim flex items-center gap-2`}><Loader2 size={12} className="animate-spin" /> Carico le playlist…</div>}
          {!plsLoading && pls.length === 0 && <div className={`${mobile ? 'px-4 py-3' : 'px-3 py-2'} text-xs text-dim`}>Nessuna playlist — creala in Playlist</div>}
          {pls.map((p) => (
            <button key={p.id}
              onClick={async () => {
                setMenu(false);
                try {
                  const r = await api().playlists.addRef(p.id, libTrack ?? t);
                  toast(r.queued ? `"${t.title}" in download — lo aggiungo a "${p.name}" appena pronto` : `Aggiunto a "${p.name}"${syncNote()}`, r.queued ? 'info' : 'ok');
                } catch (e) {
                  toast(`Non aggiunto a "${p.name}": ${e instanceof Error ? e.message : e}`, 'err');
                }
              }}
              className={mi}>
              <ListPlus size={isz} className="text-dim" /> {p.name}
            </button>
          ))}
          <button onClick={() => { setMenu(false); nav('playlists'); }}
            className={`${mi} ${mobile ? '' : 'text-xs'} text-accent`}>Gestisci playlist →</button>
        </>
      )}
    </>
  );

  // Ancorato al pulsante ⋮: sotto di default, rovesciato in su se lo spazio
  // sotto non basta; l'altezza è comunque limitata allo spazio in viewport.
  useLayoutEffect(() => {
    if (!menu || mobile) return;
    const btn = menuBtnRef.current, el = menuRef.current;
    if (!btn || !el) return;
    const r = btn.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const flip = h > below && above > below;
    setMenuPos({
      top: flip ? Math.max(8, r.top - h - 4) : r.bottom + 4,
      left: Math.min(Math.max(8, r.right - w), Math.max(8, window.innerWidth - w - 8)),
      maxHeight: Math.max(120, Math.min(420, flip ? above : below)),
    });
  }, [menu, pls, plsLoading, mobile]);

  return (
    <>
      <button ref={menuBtnRef}
        onClick={(e) => { e.stopPropagation(); if (menu) setMenu(false); else void openMenu(); }}
        className={btnClassName ?? 'p-1 text-dim hover:text-txt'} title="Altre opzioni" aria-label={`Altre opzioni per ${t.title}`}>
        <MoreHorizontal size={15} />
      </button>
      {menu && createPortal(
        <>
          <div className={`fixed inset-0 z-[80] ${mobile ? 'bg-black/60' : ''}`} onClick={() => setMenu(false)} />
          {mobile ? (
            // Bottom-sheet: su touch il popover ancorato è piccolo e sotto il
            // dito — la lista intera scorre, i target restano da ~44px.
            <motion.div ref={menuRef} initial={{ y: '100%' }} animate={{ y: 0 }}
              transition={{ type: 'spring', damping: 32, stiffness: 380 }}
              className="fixed z-[90] inset-x-0 bottom-0 rounded-t-2xl bg-panel2 border-t border-line shadow-2xl max-h-[78vh] overflow-y-auto pb-[max(env(safe-area-inset-bottom),12px)]">
              <div className="sticky top-0 pt-2 pb-1 bg-panel2 rounded-t-2xl z-10">
                <div className="w-10 h-1 rounded-full bg-line mx-auto" />
              </div>
              {menuBody}
            </motion.div>
          ) : (
            <div ref={menuRef} style={menuPos}
              className="fixed z-[90] w-52 bg-panel2 border border-line rounded-lg shadow-2xl py-1 overflow-y-auto">
              {menuBody}
            </div>
          )}
        </>,
        document.body)}
    </>
  );
}
