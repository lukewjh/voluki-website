import { aiRequestHeaders } from "./aiClient";
import { readAiReply } from "./aiChatStream";
import type { RioMaterial } from "./rioMaterials";

type Action = "new" | "continue" | "open" | "hint" | "reply";
type Turn = { role: "assistant" | "user"; content: string };

export function startSmallTalk(
  dialog: HTMLDialogElement, material: RioMaterial, signal: AbortSignal,
  playTone: (index: number, last: boolean) => void
) {
  const panel = dialog.querySelector<HTMLElement>("#rio-talk")!;
  const log = panel.querySelector<HTMLElement>(".messages")!;
  const playback = panel.querySelector<HTMLElement>(".playback")!;
  const next = panel.querySelector<HTMLButtonElement>("[data-next]")!;
  const type = panel.querySelector<HTMLButtonElement>("[data-type]")!;
  const resume = panel.querySelector<HTMLButtonElement>("[data-resume]")!;
  const form = panel.querySelector("form")!;
  const input = form.querySelector("input")!;
  const send = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const hint = form.querySelector<HTMLButtonElement>("[data-hint]")!;
  const retry = panel.querySelector<HTMLButtonElement>("[data-retry]")!;
  const status = panel.querySelector<HTMLElement>('[role="status"]')!;
  const history: Turn[] = [];
  // Only revealed lines belong to history. A manual turn invalidates the rest.
  let script: { lines: string[]; index: number } | undefined;
  let previousTopic = "";
  let manual = false;
  let busy = false;
  let failed: Action | undefined;
  let follow = true;

  function controls() {
    playback.hidden = manual;
    form.hidden = !manual;
    const finished = script && script.index === script.lines.length;
    next.classList.toggle("finished", !!finished || !!failed);
    next.disabled = busy;
    next.style.setProperty("--remaining", String(script ? 100 - 100 * script.index / script.lines.length : 100));
    next.title = busy ? "正在生成对话" : failed ? "重试" : finished ? "换一个场景" : "下一句";
    next.setAttribute("aria-label", next.title);
    const waiting = busy || !history.length || failed === "reply";
    hint.disabled = waiting;
    send.disabled = waiting || !input.value.trim();
    retry.hidden = !failed || !manual;
  }

  function scrollToLatest() {
    if (follow) log.scrollTop = log.scrollHeight;
  }
  function sizeToKeyboard() {
    const viewport = window.visualViewport;
    if (viewport) {
      dialog.style.setProperty("--talk-height", viewport.height + "px");
      dialog.style.setProperty("--talk-top", viewport.offsetTop + "px");
    }
    scrollToLatest();
  }
  function bubble(role: Turn["role"] | "hint", text: string, smooth = false) {
    const message = document.createElement("p");
    message.dataset.role = role;
    message.lang = "en";
    message.textContent = text;
    log.append(message);
    if (smooth && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      log.scrollTo({ top: log.scrollHeight, behavior: "smooth" });
    } else scrollToLatest();
    return message;
  }

  function reveal() {
    if (!script || script.index >= script.lines.length) return;
    const role = history.at(-1)?.role === "assistant" ? "user" : "assistant";
    const content = script.lines[script.index++];
    history.push({ role, content });
    follow = true;
    bubble(role, content, true);
    controls();
  }

  async function respond(action: Action) {
    if (busy) return;
    busy = true;
    failed = undefined;
    controls();
    const dialogue = action === "new" || action === "continue";
    status.textContent = dialogue ? "正在生成对话…" : action === "hint" ? "正在想提示…" : "AI 正在回复…";
    let message: HTMLElement | undefined;
    let answer = "";
    try {
      const response = await fetch("/api/rio/small-talk", {
        method: "POST", signal, headers: { ...aiRequestHeaders(), Accept: dialogue ? "application/json" : "text/event-stream" },
        body: JSON.stringify({
          material, action: dialogue ? "dialogue" : action, previousTopic,
          history: action === "new" ? [] : history.slice(-16)
        })
      });
      if (!response.ok || !response.body) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || `对话请求失败（HTTP ${response.status}）。`);
      }
      if (dialogue) {
        const { lines, topic } = await response.json();
        if (signal.aborted) return;
        script = { lines, index: 0 };
        if (action === "new") {
          previousTopic = topic;
          history.length = 0;
          log.replaceChildren();
          reveal();
        }
        status.textContent = "";
        return;
      }
      await readAiReply(response.body, text => {
        if (signal.aborted || !text) return;
        if (!message) message = bubble(action === "hint" ? "hint" : "assistant", action === "hint" ? "提示 · " : "");
        message.append(text);
        answer += text;
        scrollToLatest();
      });
      if (signal.aborted) return;
      if (!answer.trim()) throw new Error("AI 返回了空回复，请重试。");
      if (action !== "hint") history.push({ role: "assistant", content: answer.trim() });
      status.textContent = "";
    } catch (error) {
      if (signal.aborted) return;
      message?.remove();
      failed = action;
      status.textContent = error instanceof Error ? error.message : "连接失败，请重试。";
    } finally {
      if (!signal.aborted) {
        busy = false;
        controls();
        if (!manual && !failed && !script) void respond("continue");
      }
    }
  }

  log.replaceChildren();
  input.value = "";
  next.classList.remove("pressed");
  sizeToKeyboard();
  window.visualViewport?.addEventListener("resize", sizeToKeyboard, { signal });
  window.visualViewport?.addEventListener("scroll", sizeToKeyboard, { signal });
  log.addEventListener("scroll", () => {
    follow = log.scrollHeight - log.scrollTop - log.clientHeight < 20;
  }, { signal });
  input.addEventListener("input", controls, { signal });
  next.addEventListener("click", () => {
    if (busy || manual) return;
    next.classList.remove("pressed");
    void next.offsetWidth;
    next.classList.add("pressed");
    const index = !failed && script && script.index < script.lines.length ? script.index : 0;
    try {
      playTone(index, index + 1 === script?.lines.length);
    } catch {
      // Audio may be unavailable. The button should still advance the conversation.
    }
    if (failed) void respond(failed);
    else if (script && script.index < script.lines.length) reveal();
    else void respond("new");
  }, { signal });
  type.addEventListener("click", () => {
    manual = true;
    if (!busy && failed && failed !== "reply") {
      status.textContent = "";
      failed = undefined;
    }
    controls();
    input.focus();
    scrollToLatest();
    if (!busy && !history.length) void respond("open");
  }, { signal });
  resume.addEventListener("click", () => {
    manual = false;
    if (failed === "hint") {
      status.textContent = "";
      failed = undefined;
    }
    controls();
    if (!busy && !failed && !script) void respond(history.length ? "continue" : "new");
    next.focus({ preventScroll: true });
    scrollToLatest();
  }, { signal });
  hint.addEventListener("click", () => { follow = true; void respond("hint"); }, { signal });
  retry.addEventListener("click", () => { if (failed) void respond(failed); }, { signal });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (send.disabled) return;
    const content = input.value.trim();
    input.value = "";
    script = undefined;
    history.push({ role: "user", content });
    follow = true;
    bubble("user", content);
    void respond("reply");
  }, { signal });
  void respond("new");
}
