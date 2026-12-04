// Soppressione dello skip di abbandono quando il brano ha già un segnale
// forte appena registrato. Caso reale: "meno così" (dislike/hide, −2) sul
// brano in riproduzione — il cambio traccia innesca flushListen, che leggendo
// l'abbandono aggiungerebbe ANCHE uno skip (−1): il gesto documentato da −2
// diventava −3. Il marker consuma una sola volta e scade in 10s: un vecchio
// hide non può sopprimere uno skip legittimo futuro sullo stesso brano.

interface Mark { vid: string; ts: number }
const marks: Mark[] = [];
const EXPIRY_MS = 10_000;

export function markStrongSignal(vid: string): void {
  if (!vid) return;
  marks.push({ vid, ts: Date.now() });
  if (marks.length > 20) marks.splice(0, marks.length - 20);
}

export function consumeStrongSignal(vid: string): boolean {
  const now = Date.now();
  for (let i = marks.length - 1; i >= 0; i--) {
    if (now - marks[i].ts > EXPIRY_MS) { marks.splice(i, 1); continue; }
    if (marks[i].vid === vid) { marks.splice(i, 1); return true; }
  }
  return false;
}
