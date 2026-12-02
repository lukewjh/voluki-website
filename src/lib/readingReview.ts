export const readingReviewLabels = {
  grammar: "语法解析",
  extract: "提取",
  understand: "段落理解",
  question: "自由提问"
} as const;

export type ReadingReviewAction = keyof typeof readingReviewLabels;
export type ReadingReviewTurn = { role: "user" | "assistant"; content: string };
export type ReadingReviewExchange = {
  action: ReadingReviewAction;
  question?: string;
  answer: string;
  status: "pending" | "complete" | "error";
  error?: string;
};
export type ReadingReviewConversation = {
  exchanges: ReadingReviewExchange[];
  grammar?: boolean;
  sentence?: string;
};
export type ReadingReviewState = {
  paragraph: number;
  drafts: Record<number, string>;
  conversations?: Record<number, ReadingReviewConversation>;
};
