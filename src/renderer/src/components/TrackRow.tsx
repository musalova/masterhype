import { useState } from 'react';
import { Play, Download, Disc3, Heart, ThumbsDown, Trash2, ChevronUp, ChevronDown, Check, Smartphone, Loader2 } from 'lucide-react';
import { motion } from 'framer-motion';
import { useApp } from '../store';
import { isRemote } from '../api';
import { pcGone, isOnline, isStandalone } from '../remote';
import { phoneVidId } from '../phoneLocal';
import { CoverImg } from './CoverImg';
import { TrackMenuButton } from './TrackMenu';
import type { TrackRef, LibraryTrack } from '../../../shared/types';

const fmt = (s?: number) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '—');

export default function TrackRow({ t, index, queue, radio, showAddCd = true, showRemove = false, dangerRemove = false, onRemove, move, checked, onCheck, libraryBadge = false }: {
  t: TrackRef | LibraryTrack;
  index?: number;
  queue?: (TrackRef | LibraryTrack)[];
  radio?: boolean; // la riga vive in una stazione: a fine coda la radio continua
  showAddCd?: boolean;
  showRemove?: boolean;
  dangerRemove?: boolean;
  onRemove?: () => void;
  move?: (dir: -1 | 1) => void;
  checked?: boolean;
  onCheck?: (v: boolean) => void;
  libraryBadge?: boolean; // ricerca globale: rende esplicito "già in libreria" anche sulle righe locali
}) {
  // Selettori mirati: la riga si ridisegna solo quando cambia ciò che la riguarda —
  // non a ogni tick di download, toast o evento store (prima tutte le righe insieme).
  const lib = t as LibraryTrack;
  const play = useApp((s) => s.play);
  const addDownload = useApp((s) => s.addDownload);
  const addToCd = useApp((s) => s.addToCd);
  const downloadToCd = useApp((s) => s.downloadToCd);
  const toggleLike = useApp((s) => s.toggleLike);
  const dislike = useApp((s) => s.dislike);
  const toast = useApp((s) => s.toast);
  const libTrack = useApp((s) => (lib.id != null ? lib : s.library.find((x) => x.videoId === t.videoId)));
  const liked = useApp((s) => (libTrack ? libTrack.liked : (t.videoId ? !!s.remoteLiked[t.videoId] : false)));
  const isCurrent = useApp((s) => s.player.current?.videoId === t.videoId);
  const playingNow = useApp((s) => s.player.playing);
  const buffering = useApp((s) => s.buffering);
  // "Sul telefono" vale anche per brani non in libreria (id sintetico da videoId)
  const pid = lib.id ?? (t.videoId ? phoneVidId(t.videoId) : null);
  const onPhone = useApp((s) => (pid != null && s.phoneIds.has(pid)));
  const phoneBusy = useApp((s) => (pid != null && s.phoneDl.has(pid)));
  const phonePct = useApp((s) => (pid != null ? s.phoneDlPct[pid] : undefined));
  // Riga "solo telefono" (file eliminato sul PC): le azioni che parlano col PC
  // (CD, download, playlist) non hanno senso e fallirebbero.
  const phoneOnly = !!lib.phoneOnly;
  const downloadToPhone = useApp((s) => s.downloadToPhone);
  const removeFromPhone = useApp((s) => s.removeFromPhone);

  // Conferma eliminazione della riga desktop (il menu ⋮ — ora TrackMenuButton —
  // ha la sua copia interna): primo tap arma, secondo entro 3s esegue.
  const [confirming, setConfirming] = useState(false);
  const inLib = lib.id != null || !!libTrack;

  return (
    // Niente `layout`: su liste lunghe framer misurava ogni riga a ogni render.
    // `row-cv` (content-visibility) salta impaginazione/paint delle righe fuori schermo.
    <motion.div initial={(index ?? 0) > 24 ? false : { opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.22, delay: Math.min(index ?? 0, 12) * 0.025, ease: 'easeOut' }}
      data-current={isCurrent}
      className={`track-row row-cv group flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-panel2/70 transition-colors relative ${checked ? 'bg-accent/10' : ''}`}>
      {onCheck != null && (
        <input type="checkbox" checked={!!checked} onChange={(e) => onCheck(e.target.checked)}
          onClick={(e) => e.stopPropagation()}
          className={`w-3.5 h-3.5 accent-accent cursor-pointer shrink-0 transition-opacity ${checked ? '' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 max-md:opacity-60'}`} />
      )}
      <div className="w-6 text-xs text-dim text-center shrink-0 max-md:hidden">
        {isCurrent && buffering
          ? <Loader2 size={13} className="text-accent animate-spin mx-auto" />
          : isCurrent && playingNow ? <div className="eq"><i /><i /><i /></div> : (index != null ? index + 1 : '')}
      </div>
      <button onClick={() => play(t, queue, undefined, radio)} aria-label={`Riproduci ${t.title}`} className="w-10 h-10 rounded-lg bg-panel2 overflow-hidden shrink-0 relative">
        <CoverImg src={t.thumbnail} trackId={pid} videoId={t.videoId} className="w-full h-full object-cover" />
        <div className={`absolute inset-0 bg-black/50 flex items-center justify-center transition-opacity
          ${isCurrent && buffering ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 max-md:opacity-35 max-md:group-active:opacity-100'}`}>
          {isCurrent && buffering ? <Loader2 size={15} className="text-white animate-spin" /> : <Play size={14} className="text-white" />}
        </div>
      </button>
      <div className="flex-1 min-w-0 cursor-pointer" onClick={() => play(t, queue, undefined, radio)} title="Riproduci">
        <div className={`text-sm font-medium truncate ${isCurrent ? 'text-accent' : ''}`}>{t.title}</div>
        <div className="text-xs text-dim truncate">{t.artist}{lib.album ? ` · ${lib.album}` : ''}</div>
      </div>
      <div className="text-xs text-dim w-10 text-right shrink-0 max-md:hidden">{fmt(t.durationS)}</div>

      <div className="flex items-center gap-1 shrink-0">
        {/* Indicatori di stato (non azioni): restano sempre, sono informativi
            e piccoli — "già in libreria" e avanzamento download sul telefono */}
        {inLib && (!lib.id || libraryBadge) && (
          <span className="flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-accent/10 border border-accent/20 text-accent text-[9px] font-semibold uppercase tracking-wide"
            title="Già in libreria">
            <Check size={10} strokeWidth={3} />
            <span className="max-md:hidden">in libreria</span>
          </span>
        )}
        {isRemote() && pid != null && phoneBusy && (
          <span className="flex items-center gap-0.5 text-accent" title="Download sul telefono in corso">
            <Loader2 size={15} className="p-1 animate-spin" />
            {phonePct != null && <span className="text-[9px] font-medium w-7">{Math.round(phonePct * 100)}%</span>}
          </span>
        )}
        {/* Azioni di riga: solo desktop. Su mobile (<768px) il titolo ha la
            priorità — Cuore+⋮ bastano, tutto il resto vive nel menu
            (bottom-sheet). CD e libreria del PC: senza PC (standalone) non
            esistono — il download utile è quello sul telefono */}
        <div className="hidden md:flex items-center gap-1">
          {showAddCd && !phoneOnly && !isStandalone() && (
            <button
              onClick={() => (libTrack ? addToCd(libTrack) : void downloadToCd(t))}
              className="p-1 text-dim hover:text-accent"
              title={libTrack ? 'Aggiungi al CD' : 'Scarica e aggiungi al CD'}>
              <Disc3 size={15} />
            </button>
          )}
          {!inLib && !isStandalone() && (
            // addDownload accoda da sé quando il PC è giù: chi arriva nel catch
            // ha un errore applicativo a PC vivo — non può dare la colpa al PC.
            <button onClick={() => { void addDownload(t).catch(() => toast(`Download sul PC non avviato — ${isRemote() && !isOnline() ? pcGone() : 'riprova'}`, 'info')); }}
              className="p-1 text-dim hover:text-txt" title="Scarica in libreria (sul PC)">
              <Download size={15} />
            </button>
          )}
          {/* Copia fisica sul telefono: riproducibile anche senza rete/PC.
              Vale per QUALSIASI brano — risultati di ricerca compresi (download diretto) */}
          {isRemote() && pid != null && !phoneBusy && (
            <button
              onClick={() => (onPhone ? void removeFromPhone(pid) : void downloadToPhone(t).catch(() => {}))}
              className={`p-1 ${onPhone ? 'text-accent' : 'text-dim hover:text-txt'}`}
              title={onPhone ? 'Sul telefono — tocca per rimuovere' : 'Scarica sul telefono (offline)'}>
              <Smartphone size={15} fill={onPhone ? 'currentColor' : 'none'} />
            </button>
          )}
        </div>
        {/* Like universale: funziona anche su brani non scaricati. Se è già
            "mi piace" resta SEMPRE visibile (come la spunta verde di Spotify) */}
        <button onClick={() => toggleLike(t)}
          className={`p-1 transition-opacity ${liked ? 'text-accent' : 'text-dim hover:text-accent opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 max-md:opacity-100'}`}
          title={liked ? 'Togli dai preferiti' : 'Mi piace'}>
          <Heart size={15} fill={liked ? 'currentColor' : 'none'} />
        </button>
        {/* Azioni secondarie solo desktop on hover — su mobile sono nel menu */}
        <div className="hidden md:flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
          {move && (
            <>
              <button onClick={() => move(-1)} className="p-1 text-dim hover:text-txt" title="Su"><ChevronUp size={15} /></button>
              <button onClick={() => move(1)} className="p-1 text-dim hover:text-txt" title="Giù"><ChevronDown size={15} /></button>
            </>
          )}
          <button onClick={() => dislike(t)}
            className="p-1 text-dim hover:text-orange-400" title="Meno così — il motore impara">
            <ThumbsDown size={14} />
          </button>
        </div>
        {/* ⋮ sempre visibile: su mobile è l'unico accesso alle azioni.
            Componente condiviso TrackMenuButton (estratto — prima la copia
            inline di questo menu viveva qui, duplicata nei poster) */}
        <TrackMenuButton t={t} showAddCd={showAddCd} showRemove={showRemove}
          dangerRemove={dangerRemove} onRemove={onRemove} move={move} />
        {showRemove && (
          <button
            onClick={() => {
              if (!dangerRemove || confirming) { setConfirming(false); onRemove?.(); }
              else { setConfirming(true); setTimeout(() => setConfirming(false), 3000); }
            }}
            className={`hidden md:block p-1 ${confirming ? 'text-red-400' : 'text-dim hover:text-red-400'}`}
            title={confirming ? 'Conferma: elimina anche il file' : 'Rimuovi'}>
            {confirming ? <span className="text-[10px] font-bold whitespace-nowrap">Sicuro?</span> : <Trash2 size={15} />}
          </button>
        )}
      </div>
    </motion.div>
  );
}
