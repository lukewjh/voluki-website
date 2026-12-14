type Usage = { expression: string; note: string };
export const chunkExampleCount = 3;
export type ChunkSentence = { example: string; translation: string };
export type ChunkCard = {
  chunk: string;
  forms: Usage[];
  alternatives: Usage[];
  examples: (ChunkSentence & { formIndex: number })[];
};

function readUsages(value: unknown, min: number, max: number): Usage[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > max) return null;
  const usages: Usage[] = [];
  for (const item of value) {
    if (typeof item?.expression !== "string" || typeof item?.note !== "string") return null;
    const expression = item.expression.trim();
    const note = item.note.trim();
    // Never filter or reorder forms: each example references its original index.
    if (!expression || !note || usages.some(row => row.expression === expression)) return null;
    usages.push({ expression, note });
  }
  return usages;
}

export function readChunkSentence(value: unknown): ChunkSentence | null {
  if (!value || typeof value !== "object") return null;
  const { example, translation } = value as Partial<ChunkSentence>;
  if (typeof example !== "string" || !example.trim() ||
      typeof translation !== "string" || !translation.trim()) return null;
  const sentence = example.trim().replace(/\s+/g, " ");
  const plain = sentence.replaceAll("**", "").trim();
  if (!plain || plain.length > 500) return null;
  return { example: sentence, translation: translation.trim() };
}

const comparisonKey = (text: string) => text.normalize("NFKC").toLowerCase()
  .replace(/[\p{P}\p{S}\s\d]/gu, "");

export function readChunkCard(value: unknown): ChunkCard | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<ChunkCard>;
  if (typeof raw.chunk !== "string" || !raw.chunk.trim() ||
      !Array.isArray(raw.examples) || raw.examples.length !== chunkExampleCount) return null;

  const forms = readUsages(raw.forms, 1, chunkExampleCount);
  const alternatives = readUsages(raw.alternatives, 2, 3);
  if (!forms || !alternatives) return null;
  const examples: ChunkCard["examples"] = [];
  const english = new Set<string>();
  const chinese = new Set<string>();
  for (const item of raw.examples) {
    const sentence = readChunkSentence(item);
    if (!sentence || !Number.isInteger(item.formIndex) || !forms[item.formIndex]) return null;
    const en = comparisonKey(sentence.example);
    const zh = comparisonKey(sentence.translation);
    if (!en || !zh || english.has(en) || chinese.has(zh)) return null;
    english.add(en);
    chinese.add(zh);
    examples.push({ ...sentence, formIndex: item.formIndex });
  }
  if (new Set(examples.map(item => item.formIndex)).size !== forms.length) return null;
  return { chunk: raw.chunk.trim(), forms, alternatives, examples };
}
