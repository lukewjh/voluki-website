import { aiRequestHeaders } from "./aiClient";
import { readChunkCard, type ChunkCard } from "./rioChunk";
import type { RioMaterial } from "./rioMaterials";
import { readPatternCard } from "./rioPattern";
import { QuizRequestError } from "./rioPrefetch";
import { readVocabularyRound, vocabularyExampleCounts } from "./rioVocabulary";

type VocabularyStyle = keyof typeof vocabularyExampleCounts;

export function quizKey(material: RioMaterial, style?: VocabularyStyle) {
  return JSON.stringify([material.type, material.id, material.text, material.type === "vocabulary" ? style : null]);
}

async function requestQuiz(material: RioMaterial, batchIndex: number, signal: AbortSignal, vocabularyStyle?: VocabularyStyle) {
  let headers;
  try {
    headers = aiRequestHeaders();
  } catch (error) {
    throw new QuizRequestError(error instanceof Error ? error.message : "无法读取 AI 配置。", 400);
  }
  const response = await fetch("/api/rio/generate-quiz", {
    method: "POST",
    headers: { ...headers, Accept: "application/json" },
    signal,
    body: JSON.stringify({ material, batchIndex, vocabularyStyle })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const ray = response.headers.get("cf-ray");
    const message = data?.error ?? `Quiz 请求失败（HTTP ${response.status}${ray ? `，Ray ID ${ray}` : ""}），请稍后重试。`;
    throw new QuizRequestError(message, response.status, response.headers.get("Retry-After"));
  }
  return data;
}

export async function requestQuizBatch(material: RioMaterial, batchIndex: number, signal: AbortSignal) {
  const data = await requestQuiz(material, batchIndex, signal);
  const cards = Array.isArray(data?.cards) ? data.cards : [];
  const expected = material.type === "idiom" ? 6 : material.type === "sentence_pattern" && batchIndex > 0 ? 1 : 3;
  if (cards.length !== expected) throw new Error(`AI 没有返回完整的 ${expected} 张 Quiz 卡片。`);
  return { cards, batch: data.batch ?? {} };
}

async function loadChunk(material: RioMaterial, signal: AbortSignal) {
  const card = readChunkCard(await requestQuiz(material, 0, signal));
  if (!card) throw new Error("词组卡内容不完整，请重新生成。");
  return card;
}

// Validate before caching, so malformed AI responses can be retried in the background.
export async function loadQuiz(material: RioMaterial, style: VocabularyStyle, signal: AbortSignal) {
  switch (material.type) {
    case "sentence_pattern": {
      const card = readPatternCard(await requestQuiz(material, 0, signal));
      if (!card) throw new Error("句型卡内容不完整，请重新生成。");
      return { kind: "pattern", card } as const;
    }
    case "chunk":
      return { kind: "chunk", card: await loadChunk(material, signal) } as const;
    case "vocabulary": {
      const data = await requestQuiz(material, 0, signal, style);
      const round = readVocabularyRound(data, vocabularyExampleCounts[style]);
      if (!round) throw new Error("这组例句的格式不完整，请重新生成。");
      return { kind: "vocabulary", round } as const;
    }
    default:
      return { kind: "batch", ...await requestQuizBatch(material, 0, signal) } as const;
  }
}

// Keep previously studied examples for dictation and wrong-answer review.
// Unseen, speculative results stay in the single prefetch slot.
const studiedChunks = new Map<string, ChunkCard>();

export function rememberChunk(material: RioMaterial, card: ChunkCard) {
  studiedChunks.set(material.text, card);
}

export async function loadChunkExample(material: RioMaterial, signal: AbortSignal) {
  const card = studiedChunks.get(material.text) ?? await loadChunk(material, signal);
  const text = card.example.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\s+/g, " ").trim();
  if (!text || text.length > 500) {
    if (studiedChunks.get(material.text) === card) studiedChunks.delete(material.text);
    throw new Error("口语例句为空或过长。");
  }
  return { text, card };
}
