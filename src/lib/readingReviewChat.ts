import type MarkdownIt from "markdown-it";
import { aiRequestHeaders } from "./aiClient";
import { readAiReply } from "./aiChatStream";
import { readingButton, readingElement } from "./readingDom";
import { readingReviewLabels, type ReadingReviewAction, type ReadingReviewExchange, type ReadingReviewState, type ReadingReviewTurn } from "./readingReview";
import { renderReadingReviewAnswer } from "./readingReviewFormat";
import type { ReadingSession } from "./readingSession";

let markdownRenderer: Promise<MarkdownIt | undefined> | undefined;

function historyFor(exchanges: ReadingReviewExchange[]): ReadingReviewTurn[] {
  return exchanges.filter(({ status }) => status === "complete").slice(-6).flatMap<ReadingReviewTurn>(({ action, question, answer }) => [
    { role: "user", content: question && action === "question" ? question : [readingReviewLabels[action], question].filter(Boolean).join("\n") },
    { role: "assistant", content: answer.slice(0, 6000) }
  ]);
}

export function setupReadingReviewChat(dialog: HTMLDialogElement, section: HTMLElement, getSession: () => ReadingSession | undefined, persist: () => void) {
  const log = dialog.querySelector<HTMLElement>("[data-close-reading-messages]")!;
  const empty = dialog.querySelector<HTMLElement>("[data-close-reading-empty]")!;
  const form = dialog.querySelector<HTMLFormElement>("[data-close-reading-compose]")!;
  const grammar = form.querySelector<HTMLButtonElement>("[data-close-reading-grammar]")!;
  const extract = form.querySelector<HTMLButtonElement>("[data-close-reading-extract]")!;
  const understand = form.querySelector<HTMLButtonElement>("[data-close-reading-understand]")!;
  const label = form.querySelector<HTMLElement>("[data-close-reading-input-label]")!;
  const draft = form.querySelector<HTMLTextAreaElement>("[data-close-reading-draft]")!;
  const send = form.querySelector<HTMLButtonElement>("[data-close-reading-send]")!;
  const status = form.querySelector<HTMLElement>("[data-close-reading-status]")!;
  const running = new Map<number, AbortController>();
  let streamedReply: { element: HTMLElement; exchange: ReadingReviewExchange } | undefined;
  let streamFrame: number | undefined;

  function conversation(state: ReadingReviewState) {
    return (state.conversations ??= {})[state.paragraph] ??= { exchanges: [] };
  }

  function renderControls(updateDraft = false) {
    const state = getSession()?.closeReading;
    if (!state) return;
    const active = state.conversations?.[state.paragraph];
    const sentenceMode = Boolean(active?.grammar);
    const busy = running.has(state.paragraph);
    if (updateDraft) draft.value = (sentenceMode ? active?.sentence : state.drafts[state.paragraph]) ?? "";
    draft.placeholder = sentenceMode ? "粘贴你想解析的句子" : "输入关于本段的问题";
    label.textContent = sentenceMode ? "待解析句子" : "自由提问";
    grammar.setAttribute("aria-pressed", String(sentenceMode));
    extract.disabled = understand.disabled = busy;
    send.disabled = busy || !draft.value.trim();
    status.textContent = busy ? "AI 正在回复…" : "";
  }

  function renderThread() {
    const state = getSession()?.closeReading;
    if (!state) return;
    const exchanges = state.conversations?.[state.paragraph]?.exchanges ?? [];
    const last = exchanges.at(-1);
    const busy = running.has(state.paragraph);
    streamedReply = undefined;
    empty.hidden = Boolean(exchanges.length);
    log.replaceChildren(...exchanges.map((exchange) => {
      const row = readingElement("div", "reading-close-reading-exchange");
      const user = readingElement("div", "reading-close-reading-question");
      user.append(readingElement("strong", "", exchange.action === "question" ? "你" : readingReviewLabels[exchange.action]));
      if (exchange.question) user.append(readingElement("p", "", exchange.question));
      row.append(user);
      const reply = readingElement("div", "reading-close-reading-answer");
      const streaming = exchange === last && busy;
      if (streaming) {
        streamedReply = { element: reply, exchange };
        renderReadingReviewAnswer(reply, exchange.answer);
      } else if (exchange.answer) {
        renderAnswer(reply, exchange);
      }
      row.append(reply);
      if (exchange.status !== "complete" && !streaming) {
        const feedback = readingElement("div", "reading-close-reading-error");
        feedback.append(readingElement("p", "reading-message", exchange.error ?? "回复已中断。"));
        if (exchange === last && !busy) feedback.append(readingButton("重试", () => void ask(exchange.action, exchange.question, exchange)));
        row.append(feedback);
      }
      return row;
    }));
  }

  function atLatest() {
    return section.scrollHeight - section.clientHeight - section.scrollTop < 32;
  }

  function scrollToLatest() {
    section.scrollTop = section.scrollHeight;
  }

  function renderAnswer(reply: HTMLElement, { action, answer }: ReadingReviewExchange) {
    renderReadingReviewAnswer(reply, answer);
    if (action !== "question") return;
    markdownRenderer ??= import("markdown-it")
      .then(({ default: Markdown }) => new Markdown({ html: false }).disable(["image", "link", "autolink"]))
      .catch(() => undefined);
    void markdownRenderer.then((markdown) => {
      if (!markdown || !reply.isConnected) return;
      const follow = atLatest();
      reply.innerHTML = markdown.render(answer);
      if (follow) scrollToLatest();
    });
  }

  function streamAnswer() {
    streamFrame = undefined;
    if (!dialog.open || !streamedReply) return;
    const follow = atLatest();
    renderReadingReviewAnswer(streamedReply.element, streamedReply.exchange.answer);
    if (follow) scrollToLatest();
  }

  async function ask(action: ReadingReviewAction, question?: string, retry?: ReadingReviewExchange) {
    const session = getSession();
    const state = session?.closeReading;
    if (!session || !state || session.submittedAt === null || running.has(state.paragraph)) return;
    const index = state.paragraph;
    const thread = conversation(state);
    const controller = new AbortController();
    const exchange: ReadingReviewExchange = retry ?? { action, question, answer: "", status: "pending" };
    if (!retry) thread.exchanges.push(exchange);
    const previousAnswer = exchange.answer;
    exchange.answer = "";
    exchange.status = "pending";
    delete exchange.error;
    running.set(index, controller);
    const visible = () => dialog.open && state.paragraph === index;
    const earlier = thread.exchanges.slice(0, -1);
    const paragraph = session.paragraphs[index];
    const request = action === "understand" ? { action, paragraphs: session.paragraphs, index }
      : { action, paragraph, question, ...(action === "question" && { history: historyFor(earlier) }) };

    persist();
    renderThread();
    renderControls(true);
    scrollToLatest();
    try {
      const response = await fetch("/api/ielts/reading-review", {
        method: "POST", headers: { ...aiRequestHeaders(), Accept: "text/event-stream" },
        signal: controller.signal, body: JSON.stringify(request)
      });
      if (!response.ok || !response.body) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error ?? "精读请求失败，请重试。");
      }
      await readAiReply(response.body, (text) => {
        if (controller.signal.aborted) return;
        exchange.answer += text;
        if (visible() && streamFrame === undefined) streamFrame = requestAnimationFrame(streamAnswer);
      });
      if (controller.signal.aborted) return;
      exchange.answer = exchange.answer.trim();
      if (!exchange.answer) throw new Error("AI 返回了空回复，请重试。");
      exchange.status = "complete";
    } catch (error) {
      if (controller.signal.aborted) return;
      exchange.answer = exchange.answer.trim() || previousAnswer;
      exchange.status = "error";
      exchange.error = error instanceof Error && !(error instanceof SyntaxError) && !(error instanceof TypeError) ? error.message : "连接中断，请重试。";
    } finally {
      if (!controller.signal.aborted) {
        running.delete(index);
        persist();
        if (visible()) {
          const follow = atLatest();
          renderThread();
          renderControls();
          if (follow) scrollToLatest();
        }
      }
    }
  }

  grammar.addEventListener("click", () => {
    const state = getSession()?.closeReading;
    if (!state) return;
    const thread = conversation(state);
    thread.grammar = !thread.grammar;
    persist();
    renderControls(true);
    draft.focus();
  });
  extract.addEventListener("click", () => void ask("extract"));
  understand.addEventListener("click", () => void ask("understand"));
  draft.addEventListener("input", () => {
    const state = getSession()?.closeReading;
    if (!state) return;
    const thread = state.conversations?.[state.paragraph];
    if (thread?.grammar) thread.sentence = draft.value;
    else if (draft.value) state.drafts[state.paragraph] = draft.value;
    else delete state.drafts[state.paragraph];
    persist();
    renderControls();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const state = getSession()?.closeReading;
    const question = draft.value.trim();
    if (!state || running.has(state.paragraph) || !question) return;
    const thread = conversation(state);
    if (thread.grammar) {
      thread.grammar = false;
      delete thread.sentence;
      void ask("grammar", question);
    } else {
      delete state.drafts[state.paragraph];
      void ask("question", question);
    }
    draft.focus({ preventScroll: true });
  });

  return {
    render() { renderControls(true); renderThread(); },
    cancel() {
      running.forEach((controller) => controller.abort());
      running.clear();
    }
  };
}
