import { distinctExampleTexts, spokenExampleCount } from "./rioExamples";

type PatternExample = { en: string; zh: string; highlight: string; note: string };
export type PatternCard = {
  formula: string;
  usage_tag: string;
  grammar_tip: string;
  examples: PatternExample[];
};

const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";

export function readPatternCard(value: unknown): PatternCard | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<PatternCard>;
  const formula = clean(raw.formula);
  const usage_tag = clean(raw.usage_tag);
  const grammar_tip = clean(raw.grammar_tip);
  if (!formula || !usage_tag || !grammar_tip ||
      !Array.isArray(raw.examples) || raw.examples.length !== spokenExampleCount) return null;

  const examples = raw.examples.map(item => ({
    en: clean(item?.en), zh: clean(item?.zh), highlight: clean(item?.highlight), note: clean(item?.note)
  }));
  if (examples.some(({ en, highlight, note }) => !note || !highlight || !en.includes(highlight)) ||
      !distinctExampleTexts(examples.map(item => item.en)) ||
      !distinctExampleTexts(examples.map(item => item.zh))) return null;
  return { formula, usage_tag, grammar_tip, examples };
}
