import { aiRequestHeaders } from "./aiClient";
import { AI_SETTINGS_HEADER } from "./aiSettings";
import { formatRioDay, type RioDictationEntry, type RioDictationType } from "./rioLibrary";
import type { RioMaterial } from "./rioMaterials";
import type { initRioPronunciation } from "./rioPronunciation";
import { createRioPrefetch } from "./rioPrefetch";
import { loadChunkExample, quizKey, rememberChunk } from "./rioQuiz";
import { readVocabularyMeanings } from "./rioVocabulary";

const groupSize = 10;
const correctFeedbackMs = 350;
const arrivalMs = 150;
const normalize = (text: string, isSentence: boolean) => {
  const normalized = text.normalize("NFKC").toLowerCase().replace(/’/g, "'");
  return (isSentence ? normalized.replace(/(?!['-])\p{P}/gu, " ") : normalized).trim().replace(/\s+/g, " ");
};

type SpokenExample = Awaited<ReturnType<typeof loadChunkExample>>;

export function initRioDictation(
  type: RioDictationType,
  getEntries: () => RioDictationEntry[],
  speech: ReturnType<typeof initRioPronunciation>,
  shuffle: (entries: RioDictationEntry[]) => RioDictationEntry[]
) {
  const isSentence = type === "chunk";
  const itemUnit = { vocabulary: "个词", chunk: "句", idiom: "条习语" }[type];
  const hiddenHint = isSentence ? "显示中文翻译" : "显示词性与释义";
  const trigger = document.querySelector<HTMLButtonElement>(`[data-rio-dictation="${type}"]`)!;
  const dialog = document.querySelector<HTMLDialogElement>(`#rio-dictation-${type}`)!;
  const groupsPage = dialog.querySelector<HTMLElement>("[data-dictation-groups]")!;
  const groupList = dialog.querySelector<HTMLElement>("[data-dictation-group-list]")!;
  const dayTemplate = dialog.querySelector<HTMLTemplateElement>("[data-dictation-day-template]")!;
  const groupTemplate = dialog.querySelector<HTMLTemplateElement>("[data-dictation-group-template]")!;
  const questionForm = dialog.querySelector<HTMLFormElement>("[data-dictation-question]")!;
  const card = questionForm.querySelector<HTMLElement>("[data-dictation-card]")!;
  const slide = card.querySelector<HTMLElement>("[data-dictation-slide]")!;
  const progress = dialog.querySelector<HTMLElement>("[data-dictation-progress]")!;
  const input = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>("[data-dictation-input]")!;
  const feedback = dialog.querySelector<HTMLElement>("[data-dictation-feedback]")!;
  const audioStatus = dialog.querySelector<HTMLElement>("[data-dictation-audio-status]")!;
  const speaker = dialog.querySelector<HTMLButtonElement>("[data-dictation-replay]")!;
  const hint = dialog.querySelector<HTMLButtonElement>("[data-dictation-hint]")!;
  const meaning = dialog.querySelector<HTMLElement>("[data-dictation-meaning]")!;
  const submit = dialog.querySelector<HTMLButtonElement>("[data-dictation-submit]")!;
  const resultPage = dialog.querySelector<HTMLElement>("[data-dictation-result]")!;
  const summary = dialog.querySelector<HTMLElement>("[data-dictation-summary]")!;
  const score = summary.querySelector<HTMLElement>("[data-dictation-score]")!;
  const retry = dialog.querySelector<HTMLButtonElement>("[data-dictation-retry]")!;
  const nextGroup = dialog.querySelector<HTMLButtonElement>("[data-dictation-next-group]")!;

  const completed = new Set<number>();
  let pool: RioDictationEntry[] = [];
  let groups: RioDictationEntry[][] = [];
  let timeline: { day: string; groupIndexes: number[] }[] = [];
  let run: { group: number; entries: RioDictationEntry[]; index: number; attempts: ("correct" | "missed" | undefined)[] } | undefined;
  const nextExample = createRioPrefetch<SpokenExample>();
  let question: {
    material: RioMaterial;
    answer: string;
    translation?: string;
    loading?: boolean;
    controller?: AbortController;
    prepared?: Promise<SpokenExample>;
  } | undefined;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let correctTimer: number | undefined;
  let arrival: { animation: Animation; timer: number } | undefined;
  const meanings = new Map<string, Promise<string[]>>();
  let configuration: string | undefined;

  async function getMeaning(word: string) {
    const headers = aiRequestHeaders();
    if (headers[AI_SETTINGS_HEADER] !== configuration) {
      configuration = headers[AI_SETTINGS_HEADER];
      meanings.clear();
    }
    const cached = meanings.get(word);
    if (cached) return cached;

    const pending = fetch("/api/rio/dictation-meaning", { method: "POST", headers, body: JSON.stringify({ text: word }) })
      .then(async (response) => {
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.error || "暂时无法获取释义，请重试。");
        const labels = readVocabularyMeanings(body?.meanings);
        if (!labels) throw new Error("释义返回不完整，请重试。");
        return labels;
      });
    meanings.set(word, pending);
    if (meanings.size > 100) meanings.delete(meanings.keys().next().value!);
    void pending.catch(() => { if (meanings.get(word) === pending) meanings.delete(word); });
    return pending;
  }

  async function playQuestion() {
    const current = question;
    if (!current || !dialog.open || correctTimer !== undefined || current.loading) return;
    clearArrival();
    const isCurrent = () => dialog.open && question === current;
    const setStatus = (message: string) => { if (isCurrent()) audioStatus.textContent = message; };
    if (isSentence && !current.answer) {
      current.loading = true;
      speech.stop();
      setStatus("正在生成口语例句…");
      // Unlock media playback during the click, while the example is still being generated.
      void speech.prepare().catch(() => {});
      try {
        current.controller ??= new AbortController();
        const example = await (current.prepared ?? loadChunkExample(current.material, current.controller.signal));
        if (!isCurrent()) return;
        rememberChunk(current.material, example.card);
        current.answer = example.text;
        current.translation = example.card.translation;
        hint.disabled = false;
        submit.disabled = !input.value.trim();
        const upcoming = run && run.entries[run.index + 1]?.material;
        if (upcoming && upcoming.id !== current.material.id) {
          nextExample.start(quizKey(upcoming), signal => loadChunkExample(upcoming, signal));
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "口语例句生成失败。";
        setStatus(message + " 请点喇叭重试。");
        return;
      } finally {
        current.prepared = undefined;
        current.loading = false;
      }
    }
    if (current.answer) void speech.play(current.answer, setStatus, isCurrent);
  }

  function clearArrival() {
    if (!arrival) return;
    window.clearTimeout(arrival.timer);
    arrival.animation.cancel();
    arrival = undefined;
  }

  function clearTransition() {
    window.clearTimeout(correctTimer);
    correctTimer = undefined;
    delete card.dataset.correct;
    clearArrival();
  }

  function stopQuestions() {
    clearTransition();
    speech.stop();
    question?.controller?.abort();
    question = undefined;
    nextExample.clear();
  }

  function showQuestion(animate = false) {
    if (!run) return;
    clearTransition();
    const { material } = run.entries[run.index];
    question?.controller?.abort();
    // Claim the request before the arrival animation, so retries stop on navigation.
    const prepared = isSentence ? nextExample.take(quizKey(material)) : undefined;
    question = {
      material,
      answer: isSentence ? "" : material.text,
      controller: prepared?.controller,
      prepared: prepared?.promise
    };
    progress.textContent = `第 ${run.group + 1} 组 · ${run.index + 1} / ${run.entries.length}`;
    groupsPage.hidden = resultPage.hidden = true;
    questionForm.hidden = false;
    input.value = "";
    input.removeAttribute("aria-invalid");
    feedback.textContent = "";
    hint.setAttribute("aria-expanded", "false");
    hint.disabled = isSentence;
    meaning.textContent = hiddenHint;
    submit.disabled = true;
    audioStatus.textContent = "";
    if (animate && !reducedMotion.matches && typeof slide.animate === "function") {
      const animation = slide.animate([
        { opacity: 0.65, transform: "translateX(12px)" },
        { opacity: 1, transform: "translateX(0)" }
      ], { duration: arrivalMs, easing: "ease-out" });
      const timer = window.setTimeout(playQuestion, arrivalMs);
      arrival = { animation, timer };
    } else {
      void playQuestion();
    }
    if (!isSentence) {
      void getMeaning(material.text).catch(() => {});
      const upcoming = run.entries[run.index + 1]?.material.text;
      if (upcoming) {
        void speech.preload(upcoming).catch(() => {});
        void getMeaning(upcoming).catch(() => {});
      }
    }
    input.focus({ preventScroll: animate });
  }

  function startGroup(group: number, entries = groups[group]) {
    if (!entries?.length) return;
    run = { group, entries: shuffle(entries), index: 0, attempts: [] };
    showQuestion();
  }

  function regroup(entries: RioDictationEntry[]) {
    const byDay = new Map<string, RioDictationEntry[]>();
    for (const entry of entries) {
      const dayEntries = byDay.get(entry.day);
      if (dayEntries) dayEntries.push(entry);
      else byDay.set(entry.day, [entry]);
    }
    groups = [];
    timeline = Array.from(byDay.entries()).sort(([a], [b]) => b.localeCompare(a)).map(([day, entries]) => {
      const groupIndexes: number[] = [];
      for (let offset = 0; offset < entries.length; offset += groupSize) {
        groupIndexes.push(groups.length);
        groups.push(entries.slice(offset, offset + groupSize));
      }
      return { day, groupIndexes };
    });
  }

  function showGroups() {
    stopQuestions();
    run = undefined;
    progress.textContent = `${pool.length} ${itemUnit} · ${groups.length} 组`;
    questionForm.hidden = resultPage.hidden = true;
    groupsPage.hidden = false;
    const rows = document.createDocumentFragment();
    const today = new Date();
    for (const { day, groupIndexes } of timeline) {
      const section = dayTemplate.content.cloneNode(true) as DocumentFragment;
      section.querySelector("h3")!.textContent = day ? formatRioDay(day, today) : "日期未知";
      const cards = section.querySelector(".dictation-groups")!;
      for (const index of groupIndexes) {
        const button = groupTemplate.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
        button.firstElementChild!.textContent = `第 ${index + 1} 组`;
        button.lastElementChild!.textContent = `${groups[index].length} ${itemUnit}${completed.has(index) ? " · 已完成" : ""}`;
        button.addEventListener("click", () => startGroup(index));
        cards.append(button);
      }
      rows.append(section);
    }
    groupList.replaceChildren(rows);
    if (!dialog.open) dialog.showModal();
    const buttons = groupList.querySelectorAll("button");
    (buttons[groups.findIndex((_, index) => !completed.has(index))] ?? buttons[0])?.focus();
  }

  function finishGroup() {
    if (!run) return;
    stopQuestions();
    completed.add(run.group);
    progress.textContent = `第 ${run.group + 1} 组`;
    questionForm.hidden = true;
    resultPage.hidden = false;
    const correct = run.attempts.filter(attempt => attempt === "correct").length;
    score.textContent = `${isSentence ? "首次写对" : "首次拼对"} ${correct} / ${run.entries.length}`;
    retry.hidden = correct === run.entries.length;
    nextGroup.hidden = run.group + 1 >= groups.length;
    summary.focus();
  }

  function turn(step: -1 | 1, animate = false) {
    if (!run || !question || run.index + step < 0) return;
    if (step === 1) run.attempts[run.index] ??= "missed";
    run.index += step;
    if (run.index < run.entries.length) showQuestion(animate);
    else finishGroup();
  }

  function showCorrect() {
    const current = question;
    if (!run || !current) return;
    run.attempts[run.index] ??= "correct";
    speech.stop();
    audioStatus.textContent = "";
    card.dataset.correct = "";
    input.value = current.answer;
    input.removeAttribute("aria-invalid");
    feedback.textContent = isSentence ? "听写正确" : "拼写正确";
    input.focus({ preventScroll: true });
    submit.disabled = true;
    correctTimer = window.setTimeout(() => {
      if (dialog.open && question === current) turn(1, true);
    }, correctFeedbackMs);
  }

  function showAnswer() {
    if (!question || !run) return;
    run.attempts[run.index] ??= "missed";
    const answer = document.createElement("b");
    answer.lang = "en";
    answer.textContent = question.answer;
    feedback.replaceChildren(isSentence ? "正确句子 · " : "正确拼写 · ", answer);
    input.setAttribute("aria-invalid", "true");
    input.focus();
    input.select();
  }

  trigger.addEventListener("click", () => {
    const entries = getEntries();
    if (!entries.length) return;
    if (entries.length !== pool.length || entries.some(({ material, day }, index) => material.text !== pool[index].material.text || day !== pool[index].day)) {
      completed.clear();
      pool = entries;
      regroup(entries);
    }
    showGroups();
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    stopQuestions();
    run = undefined;
  });
  dialog.querySelectorAll("[data-dictation-back]").forEach(button => button.addEventListener("click", showGroups));
  speaker.addEventListener("click", playQuestion);
  retry.addEventListener("click", () => {
    if (!run) return;
    const { group, entries, attempts } = run;
    startGroup(group, entries.filter((_, index) => attempts[index] !== "correct"));
  });
  nextGroup.addEventListener("click", () => { if (run) startGroup(run.group + 1); });

  hint.addEventListener("click", async () => {
    const current = question;
    if (!current || correctTimer !== undefined) return;
    const expanded = hint.getAttribute("aria-expanded") !== "true";
    hint.setAttribute("aria-expanded", String(expanded));
    if (!expanded) {
      meaning.textContent = hiddenHint;
      return;
    }
    if (isSentence) {
      meaning.textContent = current.translation ?? "";
      return;
    }
    meaning.textContent = "正在获取释义…";
    let text: string;
    try {
      text = (await getMeaning(current.answer)).join("\n");
    } catch (error) {
      text = error instanceof Error ? error.message : "暂时无法获取释义，请重试。";
    }
    if (dialog.open && question === current && hint.getAttribute("aria-expanded") === "true") {
      meaning.textContent = text;
    }
  });

  input.addEventListener("beforeinput", (event) => {
    if (correctTimer !== undefined) event.preventDefault();
  });
  input.addEventListener("input", () => {
    if (correctTimer !== undefined && question) {
      input.value = question.answer;
      return;
    }
    submit.disabled = !question?.answer || !input.value.trim();
    input.removeAttribute("aria-invalid");
    feedback.textContent = "";
  });
  submit.addEventListener("mousedown", (event) => {
    if (document.activeElement === input) event.preventDefault();
  });
  questionForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!question?.answer || correctTimer !== undefined || !input.value.trim()) return;
    if (normalize(input.value, isSentence) === normalize(question.answer, isSentence)) showCorrect();
    else showAnswer();
  });

  dialog.addEventListener("keydown", (event) => {
    if (!dialog.open || event.defaultPrevented || event.isComposing ||
        event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;

    const { key, code } = event;
    if (event.target === summary && !resultPage.hidden) {
      const action = key === "Tab" ? retry : key === "Enter" ? nextGroup : undefined;
      if (action && !action.hidden) {
        event.preventDefault();
        if (!event.repeat) action.click();
      }
      return;
    }
    if (!question) return;
    if (key === "Tab" && event.target === input) {
      event.preventDefault();
      if (!event.repeat) void playQuestion();
    } else if (isSentence && key === "Enter" && event.target === input) {
      event.preventDefault();
      if (!event.repeat && !submit.disabled) questionForm.requestSubmit();
    } else if (code === "Backquote" || key === "`" || key === "·") {
      event.preventDefault();
      if (!event.repeat) hint.click();
    } else if (key === "ArrowLeft" || key === "ArrowRight") {
      if (isSentence && event.target === input && input.value) return;
      event.preventDefault();
      if (!event.repeat) turn(key === "ArrowLeft" ? -1 : 1);
    }
  });

  let swipeStart: Touch | undefined;
  card.addEventListener("touchstart", (event) => {
    swipeStart = event.touches.length === 1 && event.target !== input ? event.touches[0] : undefined;
  }, { passive: true });
  card.addEventListener("touchcancel", () => { swipeStart = undefined; });
  card.addEventListener("touchend", (event) => {
    const start = swipeStart;
    swipeStart = undefined;
    const end = Array.from(event.changedTouches).find(touch => touch.identifier === start?.identifier);
    if (!start || !end) return;
    const dx = end.clientX - start.clientX;
    const dy = end.clientY - start.clientY;
    if (Math.abs(dx) < 32 || Math.abs(dx) <= 1.3 * Math.abs(dy)) return;
    event.preventDefault();
    turn(dx < 0 ? 1 : -1);
  });
}
