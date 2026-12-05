// Card "Wrapped" condivisibile: canvas tipografico (niente immagini esterne —
// i thumbnail YouTube senza crossOrigin avvelenerebbero la canvas e toDataURL
// fallirebbe). Stile bold tipografico, gradiente del brand.
import type { ListenStats } from '../../shared/types';

const PERIOD_LABEL: Record<number, string> = {
  7: 'gli ultimi 7 giorni', 30: 'gli ultimi 30 giorni', 90: 'gli ultimi 90 giorni',
  365: "l'ultimo anno", 0: 'da sempre',
};

const fmtMin = (m: number): string =>
  m >= 600 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)} min`;

function truncate(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t + '…';
}

export function renderWrappedCard(stats: ListenStats): HTMLCanvasElement {
  const W = 1080, H = 1350;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d')!;

  // Sfondo: gradiente scuro viola come il tema
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#17102b');
  bg.addColorStop(0.55, '#0c0a10');
  bg.addColorStop(1, '#1a0f2e');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  // Alone luminoso in alto a destra
  const glow = ctx.createRadialGradient(W * 0.85, H * 0.08, 0, W * 0.85, H * 0.08, W * 0.7);
  glow.addColorStop(0, 'rgba(139,92,246,0.5)');
  glow.addColorStop(1, 'rgba(139,92,246,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  const glow2 = ctx.createRadialGradient(W * 0.1, H * 0.95, 0, W * 0.1, H * 0.95, W * 0.6);
  glow2.addColorStop(0, 'rgba(236,72,153,0.35)');
  glow2.addColorStop(1, 'rgba(236,72,153,0)');
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);

  const pad = 90;
  const accent = '#a78bfa';
  const pink = '#ec4899';
  let y = 110;

  // Header brand + periodo
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = accent;
  ctx.font = 'bold 44px system-ui, sans-serif';
  ctx.fillText('MASTERHYPE', pad, y);
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.font = '500 38px system-ui, sans-serif';
  const period = PERIOD_LABEL[stats.days] ?? `gli ultimi ${stats.days} giorni`;
  ctx.textAlign = 'right';
  ctx.fillText(period, W - pad, y);
  ctx.textAlign = 'left';
  y += 130;

  // Numero gigante: i minuti
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = '500 36px system-ui, sans-serif';
  ctx.fillText('hai ascoltato davvero', pad, y);
  y += 150;
  const grad = ctx.createLinearGradient(pad, y - 100, pad + 500, y);
  grad.addColorStop(0, accent);
  grad.addColorStop(1, pink);
  ctx.fillStyle = grad;
  ctx.font = '900 150px system-ui, sans-serif';
  ctx.fillText(fmtMin(stats.minutes), pad, y);
  y += 80;
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = '500 36px system-ui, sans-serif';
  ctx.fillText(`${stats.plays} brani · ${stats.topArtists.length ? '' : ''}${stats.completes} interi`, pad, y);
  y += 110;

  // Top artisti
  if (stats.topArtists.length) {
    ctx.fillStyle = accent;
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.fillText('I TUOI ARTISTI', pad, y);
    y += 34;
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(W - pad, y); ctx.stroke();
    y += 58;
    ctx.font = '600 44px system-ui, sans-serif';
    for (const [i, a] of stats.topArtists.slice(0, 5).entries()) {
      ctx.fillStyle = pink;
      ctx.fillText(`${i + 1}`, pad, y);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fillText(truncate(ctx, a.artist, W - pad * 2 - 220), pad + 80, y);
      y += 62;
    }
    y += 55;
  }

  // Top brani
  if (stats.topTracks.length) {
    ctx.fillStyle = accent;
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.fillText('I TUOI BRANI', pad, y);
    y += 34;
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(W - pad, y); ctx.stroke();
    y += 58;
    for (const [i, t] of stats.topTracks.slice(0, 3).entries()) {
      ctx.fillStyle = pink;
      ctx.font = '600 44px system-ui, sans-serif';
      ctx.fillText(`${i + 1}`, pad, y);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fillText(truncate(ctx, t.title, W - pad * 2 - 120), pad + 80, y);
      y += 48;
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.font = '400 34px system-ui, sans-serif';
      ctx.fillText(truncate(ctx, `${t.artist} · ${t.count} ascolti`, W - pad * 2 - 120), pad + 80, y);
      y += 62;
    }
  }

  // Footer
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.font = '500 30px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('solo ascolti veri, non avvii — masterhype', W / 2, H - 60);
  ctx.textAlign = 'left';
  return cv;
}

export function wrappedFileName(stats: ListenStats): string {
  return `masterhype-wrapped-${stats.days || 'sempre'}g.png`;
}

export function canvasToBase64(cv: HTMLCanvasElement): string {
  return cv.toDataURL('image/png').split(',')[1];
}
