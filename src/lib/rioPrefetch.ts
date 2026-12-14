const retryDelays = [1000, 3000, 6000];

export class QuizRequestError extends Error {
  readonly retryAfterMs: number;
  readonly retryable: boolean;

  constructor(message: string, status: number, retryAfter: string | null = null) {
    super(message);
    this.retryable = (status === 408 || status === 429 || status >= 500) &&
      !/insufficient[_ ](?:quota|balance|credits)|invalid[_ ]api[_ ]key|余额不足|额度已用完|DEEPSEEK_API_KEY/i.test(message);
    const delay = Number(retryAfter) * 1000;
    this.retryAfterMs = Number.isFinite(delay) ? delay : Date.parse(retryAfter ?? "") - Date.now() || 0;
  }
}

type Pending<T> = {
  key: string;
  controller: AbortController;
  promise: Promise<T>;
  timer?: ReturnType<typeof setTimeout>;
};

// One slot per practice dialog. Taking it transfers the in-flight request to the
// foreground, including any failure encountered while waiting to retry.
export function createRioPrefetch<T>() {
  let next: Pending<T> | undefined;

  function clear() {
    if (!next) return;
    clearTimeout(next.timer);
    next.controller.abort();
    next = undefined;
  }

  function start(key: string, load: (signal: AbortSignal) => Promise<T>) {
    if (next?.key === key) return;
    clear();
    const controller = new AbortController();
    const entry: Pending<T> = { key, controller, promise: load(controller.signal) };
    next = entry;

    function watch(attempt: number) {
      void entry.promise.catch(error => {
        if (next !== entry || attempt >= retryDelays.length || error?.name === "AbortError") return;
        if (error instanceof QuizRequestError && !error.retryable) return;
        const delay = Math.max(retryDelays[attempt], error instanceof QuizRequestError ? error.retryAfterMs : 0);
        if (delay > 2_147_483_647) return; // Avoid timer overflow causing an immediate retry.
        entry.timer = setTimeout(() => {
          if (next !== entry) return;
          entry.promise = load(controller.signal);
          watch(attempt + 1);
        }, delay);
      });
    }
    watch(0);
  }

  function take(key: string) {
    if (!next || next.key !== key) {
      clear();
      return;
    }
    const entry = next;
    next = undefined;
    clearTimeout(entry.timer);
    return entry;
  }

  return { start, take, clear };
}
