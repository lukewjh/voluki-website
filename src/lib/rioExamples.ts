export const spokenExampleCount = 3;

// A different number, punctuation or emphasis alone doesn't make a new example.
export function distinctExampleTexts(texts: string[]) {
  const keys = texts.map(text => text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s\d]/gu, ""));
  return !keys.includes("") && new Set(keys).size === texts.length;
}
