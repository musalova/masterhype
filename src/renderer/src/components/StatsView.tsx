import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, Clock, Music2, SkipForward, Heart, Flame, BarChart3, Share2, Play } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../store';
import { CoverImg } from './CoverImg';
import { SectionTitle, Empty, LoadingState } from './common';
import { pushBack } from '../backStack';
import { renderWrappedCard, wrappedFileName, canvasToBase64 } from '../wrappedCard';
import { saveBinaryFile } from '../files';
import type { ListenStats, TrackRef } from '../../../shared/types';

const PERIODS: { days: number; label: string }[] = [
  { days: 7, label: '7 giorni' },
  { days: 30, label: '30 giorni' },
  { days: 90, label: '90 giorni' },
  { days: 365, label: '1 anno' },
  { days: 0, label: 'Da sempre' },
];

const fmtMin = (m: number): string =>
  m >= 600 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)} min`;

// Vista "le tue statistiche": lo storico degli ascolti veri (complete/partial)
// aggregato sul PC per finestra — stile Spotify Wrapped ma sempre disponibile.
// A PC spento si aggrega il log locale del telefono fuso con l'ultima snapshot
// del PC (stats.partial): la UI lo dichiara, niente numeri muti né doppi conteggi.
export default function StatsView({ onClose }: { onClose: () => void }) {
  const play = useApp((s) => s.play);
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<ListenStats>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setFailed(false);
    void api().library.listenStats(days)
      .then((s) => { if (!dead) { setStats(s); setLoading(false); } })
      .catch(() => { if (!dead) { setFailed(true); setLoading(false); } });
    return () => { dead = true; };
  }, [days]);

  // Tasto indietro Android: chiude la vista come il bottone ←
  useEffect(() => pushBack(() => { onClose(); return true; }), [onClose]);

  const [sharing, setSharing] = useState(false);
  const toast = useApp((s) => s.toast);
  const shareCard = async () => {
    if (!stats || sharing) return;
    setSharing(true);
    try {
      const saved = await saveBinaryFile(wrappedFileName(stats), canvasToBase64(renderWrappedCard(stats)), 'image/png');
      if (saved) toast(`Card salvata in ${saved} — pronta da condividere`, 'ok');
    } catch { toast('Impossibile creare la card', 'err'); }
    finally { setSharing(false); }
  };

  const maxArtist = stats?.topArtists[0]?.count ?? 1;
  const maxHour = Math.max(1, ...(stats?.hourHist ?? [1]));
  const queue: TrackRef[] = (stats?.topTracks ?? [])
    .filter((t) => t.videoId)
    .map((t) => ({ videoId: t.videoId!, title: t.title, artist: t.artist, thumbnail: t.thumbnail, source: 'library' as const }));

  return (
    <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
      className="fixed inset-x-0 top-0 bottom-20 max-md:bottom-[calc(5rem+var(--mobile-nav-height))] z-50 bg-bg overflow-y-auto">
      <div className="p-4 md:p-8 max-w-3xl mx-auto pb-24">
        <div className="flex items-center justify-between mb-4">
          <button onClick={onClose} className="flex items-center gap-1.5 text-xs text-dim hover:text-txt">
            <ArrowLeft size={14} /> Indietro
          </button>
          {stats && stats.plays > 0 && (
            <button onClick={() => void shareCard()} disabled={sharing}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full bg-panel2 text-dim hover:text-txt disabled:opacity-50 transition-colors">
              <Share2 size={13} /> {sharing ? 'Creo la card…' : 'Condividi il riepilogo'}
            </button>
          )}
        </div>
        <div className="flex items-end justify-between flex-wrap gap-3 mb-5">
          <div>
            <h1 className="text-2xl md:text-3xl font-black tracking-tight">
              <span className="bg-gradient-to-r from-accent to-accent2 bg-clip-text text-transparent">Le tue statistiche</span>
            </h1>
            <p className="text-dim mt-1 text-sm">
              {stats?.partial
                ? "PC non raggiungibile — conteggi da questo telefono e dall'ultima copia del PC, storia completa al prossimo contatto."
                : stats?.sinceTs
                ? `Con te dal ${new Date(stats.sinceTs).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })} — solo ascolti veri, non avvii.`
                : 'Quello che ascolti davvero, non solo quello che avvii.'}
            </p>
          </div>
          <div className="flex gap-1.5 flex-wrap">
            {PERIODS.map((p) => (
              <button key={p.days} onClick={() => setDays(p.days)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors
                  ${days === p.days ? 'bg-accent text-white shadow-lg shadow-accent/25' : 'bg-panel2 text-dim hover:text-txt'}`}>
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? <LoadingState label="Conto i tuoi ascolti…" n={5} />
          : failed || !stats ? (
            <Empty icon={<BarChart3 size={30} />} title="Statistiche non disponibili"
              sub="Lo storico degli ascolti vive sul PC — torna quando è raggiungibile." />
          ) : stats.plays === 0 ? (
            <Empty icon={<Music2 size={30} />} title="Nessun ascolto nel periodo"
              sub="Ascolta qualcosa e torna qui: trovi artisti, brani e orari dei tuoi ascolti." />
          ) : (
            <div className="space-y-8">
              {/* Totali — con confronto rispetto al periodo precedente */}

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {(() => {
                  const delta = (cur: number, prev?: number): string | null => {
                    if (prev == null || days === 0) return null;
                    if (!prev) return cur ? '+∞' : null;
                    const d = Math.round(((cur - prev) / prev) * 100);
                    return d === 0 ? '=' : `${d > 0 ? '+' : ''}${d}%`;
                  };
                  return [
                    { icon: Clock, label: 'minuti ascoltati', value: fmtMin(stats.minutes), d: delta(stats.minutes, stats.prevMinutes) },
                    { icon: Music2, label: 'brani riprodotti', value: stats.plays, d: delta(stats.plays, stats.prevPlays) },
                    { icon: SkipForward, label: 'saltati', value: stats.skips, d: null },
                    { icon: Heart, label: 'preferiti nuovi', value: stats.likes, d: null },
                  ].map(({ icon: Icon, label, value, d }) => (
                    <div key={label} className="bg-panel border border-line rounded-xl p-4">
                      <Icon size={16} className="text-accent mb-2" />
                      <div className="text-xl font-black tabular-nums flex items-baseline gap-1.5">
                        {value}
                        {d && <span className={`text-[10px] font-bold ${d.startsWith('-') ? 'text-red-400/80' : d === '=' ? 'text-dim' : 'text-emerald-400/90'}`}
                          title="Rispetto al periodo precedente">{d}</span>}
                      </div>
                      <div className="text-[11px] text-dim mt-0.5">{label}</div>
                    </div>
                  ));
                })()}
              </div>

              {/* Ritmo della giornata */}
              {stats.hourHist.some((m) => m > 0) && (
                <section>
                  <SectionTitle title="Quando ascolti" sub="Minuti per ora del giorno" />
                  <div className="bg-panel border border-line rounded-xl p-4">
                    <div className="flex items-end gap-1 h-24">
                      {stats.hourHist.map((m, h) => (
                        <div key={h} className="flex-1 flex flex-col items-center justify-end h-full" title={`${h}:00 — ${m} min`}>
                          <div className={`w-full rounded-sm ${m > 0 ? 'bg-gradient-to-t from-accent to-accent2' : 'bg-panel2'}`}
                            style={{ height: `${Math.max(m > 0 ? 6 : 2, (m / maxHour) * 100)}%` }} />
                        </div>
                      ))}
                    </div>
                    <div className="flex justify-between text-[9px] text-dim mt-1.5 px-0.5">
                      <span>0</span><span>6</span><span>12</span><span>18</span><span>23</span>
                    </div>
                  </div>
                </section>
              )}

              {/* Top artisti */}
              {stats.topArtists.length > 0 && (
                <section>
                  <SectionTitle title="I tuoi artisti" sub="Per ascolti completati nel periodo" />
                  <div className="bg-panel border border-line rounded-xl divide-y divide-line/50">
                    {stats.topArtists.map((a, i) => (
                      <div key={a.artist} className="flex items-center gap-3 px-4 py-2.5">
                        <span className="w-5 text-xs font-bold text-dim tabular-nums">{i + 1}</span>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium truncate">{a.artist}</div>
                          <div className="mt-1 h-1 rounded-full bg-panel2 overflow-hidden">
                            <div className="h-full rounded-full bg-gradient-to-r from-accent to-accent2"
                              style={{ width: `${(a.count / maxArtist) * 100}%` }} />
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-xs font-bold tabular-nums flex items-center gap-1 justify-end"><Flame size={11} className="text-accent" />{a.count}</div>
                          <div className="text-[10px] text-dim tabular-nums">{fmtMin(a.minutes)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Top brani — suonabili */}
              {stats.topTracks.length > 0 && (
                <section>
                  <div className="flex items-center justify-between gap-2">
                    <SectionTitle title="I tuoi brani" sub="Tocca per riascoltarli" />
                    {queue.length > 1 && (
                      <button onClick={() => play(queue[0], queue)}
                        className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full bg-accent/15 text-accent hover:bg-accent/25 transition-colors shrink-0">
                        <Play size={12} /> Riascolta tutto
                      </button>
                    )}
                  </div>
                  <div className="bg-panel border border-line rounded-xl divide-y divide-line/50">
                    {stats.topTracks.map((t, i) => {
                      const ref = queue.find((q) => q.videoId === t.videoId);
                      return (
                        <button key={t.title + t.artist} disabled={!ref}
                          onClick={() => ref && play(ref, queue)}
                          className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-panel2/50 transition-colors disabled:cursor-default">
                          <span className="w-5 text-xs font-bold text-dim tabular-nums">{i + 1}</span>
                          <div className="w-10 h-10 rounded-md overflow-hidden bg-panel2 shrink-0">
                            <CoverImg src={t.thumbnail} className="w-full h-full object-cover" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-medium truncate">{t.title}</div>
                            <div className="text-[11px] text-dim truncate">{t.artist}</div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-xs font-bold tabular-nums">{t.count}×</div>
                            <div className="text-[10px] text-dim tabular-nums">{fmtMin(t.minutes)}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Generi */}
              {stats.topGenres.length > 0 && (
                <section>
                  <SectionTitle title="I tuoi generi" sub="Dalle etichette dei brani in libreria" />
                  <div className="flex flex-wrap gap-2">
                    {stats.topGenres.map((g) => (
                      <span key={g.genre} className="px-3 py-1.5 rounded-full bg-panel border border-line text-xs capitalize">
                        {g.genre} <span className="text-dim">· {g.count}</span>
                      </span>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
      </div>
    </motion.div>
  );
}
