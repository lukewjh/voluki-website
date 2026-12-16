type Score = { version: string; latest: number; best: number; kind: string };
const key = (id: string) => "voluki.recite.v1." + id;

export function answerVersion(text: string) {
  let hash = 2166136261;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash.toString(36);
}

export function readScores(id: string): Score[] {
  try {
    const values = JSON.parse(localStorage.getItem(key(id)) ?? "[]");
    if (Array.isArray(values)) return values.filter(s => s && typeof s.version === "string" &&
      ["默写", "背诵", "校正"].includes(s.kind) &&
      Number.isInteger(s.latest) && s.latest >= 0 && s.latest <= 100 &&
      Number.isInteger(s.best) && s.best >= s.latest && s.best <= 100);
  } catch { /* Storage can be unavailable in private browsing. */ }
  return [];
}

export function saveScore(id: string, version: string, latest: number, kind: string, previousBest: number) {
  const others = readScores(id).filter(s => s.version !== version);
  const score = { version, latest, best: Math.max(previousBest, latest), kind };
  try {
    localStorage.setItem(key(id), JSON.stringify([score, ...others.slice(0, 3)]));
  } catch { /* Comparison and playback don't depend on storage. */ }
}
