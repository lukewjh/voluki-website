import { hasReadingAnswer, scoreReadingItem, type ReadingAnswer, type ReadingGroup, type ReadingMinutes } from "./reading";
import type { ReadingAnnotation } from "./readingAnnotations";
import type { ReadingReviewState } from "./readingReview";

export type ReadingSession = {
  id: string;
  title: string;
  subtitle?: string;
  paragraphs: string[];
  groups: ReadingGroup[];
  minutes: ReadingMinutes;
  startedAt: number;
  submittedAt: number | null;
  answers: Record<number, ReadingAnswer>;
  flagged: number[];
  current: number;
  width: number;
  focused: boolean;
  annotations: ReadingAnnotation[];
  closeReading?: ReadingReviewState;
};

export function createReadingSession(id: string, title: string, paragraphs: string[], groups: ReadingGroup[], minutes: ReadingMinutes, now: number, subtitle = ""): ReadingSession {
  return { id, title, ...(subtitle && { subtitle }), paragraphs, groups, minutes, startedAt: now, submittedAt: null, answers: {}, flagged: [], current: 1, width: 50, focused: false, annotations: [] };
}

export function readReadingSession(storage: Pick<Storage, "getItem">, key: string): ReadingSession | undefined {
  const saved = storage.getItem(key);
  if (!saved) return;
  const value = JSON.parse(saved) as ReadingSession;
  if (!value?.id || !Number.isFinite(value.startedAt) || !Array.isArray(value.groups) || !value.groups.length ||
    !Array.isArray(value.paragraphs) || !Array.isArray(value.annotations) || !Array.isArray(value.flagged) || !value.answers) return;
  return value;
}

export function saveReadingSession(storage: Pick<Storage, "setItem">, key: string, session: ReadingSession) {
  storage.setItem(key, JSON.stringify(session));
}

export function sessionQuestions(session: ReadingSession) {
  return session.groups.flatMap((group) => group.items.map((item) => ({ group, item })))
    .map((entry, index) => ({ ...entry, number: index + 1 }));
}

export function readingTiming(session: ReadingSession, now: number) {
  const deadline = session.minutes ? session.startedAt + session.minutes * 60_000 : null;
  const currentTime = session.submittedAt ?? now;
  return {
    deadline,
    expired: deadline !== null && currentTime >= deadline,
    elapsed: Math.max(0, Math.floor((currentTime - session.startedAt) / 1000)),
    remaining: deadline === null ? null : Math.max(0, Math.ceil((deadline - currentTime) / 1000))
  };
}

export function readingResults(session: ReadingSession) {
  const questions = sessionQuestions(session);
  return {
    total: questions.length,
    unanswered: questions.filter(({ number }) => !hasReadingAnswer(session.answers[number])).length,
    correct: questions.filter(({ group, item, number }) => scoreReadingItem(group, item, session.answers[number])).length
  };
}
