export const readingTypes = {
  choice: { label: "Multiple choice", instruction: "Choose the correct letter, A, B, C or D." },
  multiple: { label: "Multiple selection", instruction: "Choose the required number of letters for each question." },
  facts: { label: "True / False / Not Given", instruction: "Do the following statements agree with the information given in the passage?" },
  views: { label: "Yes / No / Not Given", instruction: "Do the following statements agree with the views of the writer?" },
  information: { label: "Matching information", instruction: "Which paragraph contains the following information? You may use a letter more than once." },
  headings: { label: "Matching headings", instruction: "Choose the correct heading for each paragraph from the list below. Use each heading only once." },
  sentence: { label: "Sentence completion", instruction: "Complete the sentences using words from the passage." },
  summary: { label: "Summary completion", instruction: "Complete the summary using words from the passage." },
  short: { label: "Short-answer questions", instruction: "Answer the questions using words from the passage." }
} as const;

export type ReadingType = keyof typeof readingTypes;
export type ReadingCount = 8 | 10 | 12;
export type ReadingMinutes = 0 | 12 | 18;
export type ReadingPlanGroup = { type: ReadingType; count: number };
export type ReadingEvidence = { paragraph: number; quote: string };
export type ReadingItem = {
  prompt: string;
  answers: string[];
  explanation: string;
  evidence: ReadingEvidence[];
  options?: string[];
  paragraph?: number;
};
export type ReadingGroup = {
  type: ReadingType;
  items: ReadingItem[];
  headings?: string[];
  wordLimit?: number;
  allowNumber?: boolean;
};
export type ReadingAnswer = string | string[];

export const readingTag = "reading";
export const readingLimits = { minWords: 150, maxWords: 2000, maxParagraphs: 40, maxTextLength: 40000 } as const;
const readingWordRange = `${readingLimits.minWords}–${readingLimits.maxWords}`;
export const readingSetupText = `文章须有 ${readingWordRange} 个英文词，最多 ${readingLimits.maxParagraphs} 段。`;
export const blankMarker = "[[blank]]";
export const factsOptions = ["True", "False", "Not Given"];
export const viewsOptions = ["Yes", "No", "Not Given"];

export function isReadingArticle(tags: string[]) {
  return tags.some((tag) => tag.trim().toLowerCase() === readingTag);
}

export function splitReadingText(text: string) {
  return text.trim().split(/\r?\n(?:[^\S\r\n]*\r?\n)+/).map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean);
}

function answerTokens(text: string) {
  return text.match(/\d+(?:[.,:/–-]\d+)*(?:%|[a-z]+)?|\p{L}+(?:['’‑-][\p{L}\p{N}]+)*/giu) ?? [];
}

export function readingWordCount(text: string) {
  return answerTokens(text).length;
}

export function readingInputError(text: string, paragraphs: string[], words: number) {
  if (text.length > readingLimits.maxTextLength) return "正文字符过多，请缩短后重试。";
  if (paragraphs.length > readingLimits.maxParagraphs) return `正文最多可以有 ${readingLimits.maxParagraphs} 段。`;
  if (words < readingLimits.minWords || words > readingLimits.maxWords) return `正文须有 ${readingWordRange} 个词。`;
  if (paragraphs.some((paragraph) => !paragraph.trim() || /[\r\n]/.test(paragraph))) return "正文段落格式有误。";
  return "";
}

export function isTextReadingType(type: ReadingType) {
  return type === "sentence" || type === "summary" || type === "short";
}

export function normalizeReadingAnswer(text: string) {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

export function readingQuestionKey(prompt: string) {
  return normalizeReadingAnswer(prompt).replace(/[\p{P}\p{S}]/gu, "").replace(/\s+/g, " ").trim();
}

export function fitsReadingLimit(text: string, limit: number, allowNumber: boolean) {
  const tokens = answerTokens(text);
  const numbers = tokens.filter((token) => /^\d/.test(token)).length;
  return tokens.length > 0 && numbers <= Number(allowNumber) && tokens.length - numbers <= limit;
}

export function optionLetter(index: number) {
  return String.fromCharCode(65 + index);
}

export function paragraphLabel(paragraph: number) {
  const index = paragraph - 1;
  return (index >= 26 ? optionLetter(Math.floor(index / 26) - 1) : "") + optionLetter(index % 26);
}

export function headingLabel(index: number) {
  return ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv"][index];
}

export function readingLimitInstruction(limit: number, allowNumber: boolean) {
  const words = ["", "ONE WORD", "TWO WORDS", "THREE WORDS", "FOUR WORDS"];
  return `Write NO MORE THAN ${words[limit]}${allowNumber ? " AND/OR A NUMBER" : ""} for each answer.`;
}

export function readingQuoteRange(text: string, quote: string) {
  const start = text.indexOf(quote);
  return start === -1 || !quote ? null : { start, end: start + quote.length };
}

export function hasReadingAnswer(answer: ReadingAnswer | undefined) {
  return Array.isArray(answer) ? answer.length > 0 : Boolean(answer?.trim());
}

export function scoreReadingItem(group: ReadingGroup, item: ReadingItem, answer: ReadingAnswer | undefined) {
  if (Array.isArray(answer)) {
    return group.type === "multiple" && new Set(answer).size === item.answers.length &&
      answer.length === item.answers.length && answer.every((choice) => item.answers.includes(choice));
  }
  if (!answer?.trim() || group.type === "multiple") return false;
  if (isTextReadingType(group.type) && !fitsReadingLimit(answer, group.wordLimit!, Boolean(group.allowNumber))) return false;
  return item.answers.some((expected) => normalizeReadingAnswer(expected) === normalizeReadingAnswer(answer));
}
