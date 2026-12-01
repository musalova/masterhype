// Logo MasterHype — la stessa icona dell'app (src/renderer/public/icon-512.png,
// generata da scripts/make-icon.mjs dal logo sorgente in logo/).
// Servita come asset statico: funziona in Electron, APK e client remoto.
// Il marchio è un vinile: la maschera circolare mostra il disco com'è —
// la cornice scura attorno è parte del tile e fonde sul fondo dell'app.
export default function Logo({ size = 26 }: { size?: number }) {
  return (
    <img
      src="./icon-512.png"
      width={size}
      height={size}
      alt="MasterHype"
      draggable={false}
      style={{ borderRadius: '50%', display: 'block', flexShrink: 0 }}
    />
  );
}
