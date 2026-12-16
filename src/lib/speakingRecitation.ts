import { recordAnswer, transcribeAnswer } from "./recitationAudio";
import { compareRecitation, recitationParts, type Fragment } from "./recitationDiff";
import { answerVersion, readScores, saveScore } from "./recitationHistory";

function answer(card: HTMLElement) {
  const version = card.querySelector<HTMLSelectElement>("[data-rec-version]")?.value === "upgraded" ? "upgraded" : "basic";
  const text = [...card.querySelectorAll(`[data-answer="${version}"]`)].map(p => p.textContent!.trim()).join("\n\n");
  const id = card.dataset.speakingQuestion!;
  const key = version + "-" + answerVersion(text);
  return { text, key, id, score: readScores(id).find(s => s.version === key) };
}

export function enableRecitation(card: HTMLElement) {
  const entry = card.querySelector<HTMLElement>(".rec-entry");
  if (!entry) return;
  const { score } = answer(card);
  entry.hidden = false;
  entry.querySelector("[data-rec-history]")!.textContent = score
    ? `上次${score.kind} ${score.latest}% · 最佳 ${score.best}%` : "";
}

function highlight(container: Element, parts: Fragment[]) {
  for (const { text, change } of parts) {
    if (!change) { container.append(text); continue; }
    const mark = document.createElement("mark");
    mark.className = change;
    mark.textContent = text;
    container.append(mark);
  }
}

const clock = (seconds: number) => [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");

export function mountRecitation(root: HTMLElement, stopAudio: () => void, onScore: (id: string) => void) {
  const template = root.querySelector<HTMLTemplateElement>("[data-rec-template]")!;
  let active: AbortController | undefined;
  const close = () => active?.abort();

  function start(card: HTMLElement, voice: boolean, part = -1) {
    close();
    stopAudio();
    const { id, key, text, score } = answer(card);
    const all = recitationParts(text);
    const target = part < 0 ? all : [all[part]];
    const panel = template.content.querySelector("section")!.cloneNode(true) as HTMLElement;
    const get = <T extends HTMLElement = HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
    const button = (name: string) => get<HTMLButtonElement>(`[data-rec="${name}"]`);
    const input = get<HTMLTextAreaElement>("textarea");
    const player = get<HTMLAudioElement>("audio");
    const status = get(".rec-status");
    const questionPlayers = root.querySelectorAll<HTMLButtonElement>("[data-question-audio]");
    const title = part < 0 ? "整篇" : `第 ${part + 1} 段`;
    const session = new AbortController();
    active = session;
    const { signal } = session;
    const job = new AbortController();
    let clip: Blob | undefined;
    let elapsed = 0, current = 0, hint = 0, weakest = 0;
    let timer: number | undefined;
    let complete: (() => void) | undefined;
    let screen = "";
    let transcript = "";
    let resultActions: string[] | undefined;

    card.dataset.reciting = "";
    card.append(panel);
    signal.addEventListener("abort", () => {
      clearInterval(timer);
      job.abort();
      player.pause();
      if (player.src) {
        URL.revokeObjectURL(player.src);
        player.removeAttribute("src");
        player.load();
      }
      questionPlayers.forEach(button => { button.disabled = false; });
      delete card.dataset.reciting;
      panel.remove();
      active = undefined;
    }, { once: true });
    player.addEventListener("play", stopAudio);

    function show(next: string, actions: string[]) {
      screen = next;
      status.textContent = "";
      for (const section of panel.querySelectorAll<HTMLElement>("[data-screen]")) section.hidden = section.dataset.screen !== next;
      for (const control of panel.querySelectorAll<HTMLButtonElement>(".rec-actions button")) {
        control.hidden = !actions.includes(control.dataset.rec!);
      }
      button("exit").textContent = next === "write" && resultActions ? "取消编辑" : "返回题卡";
      questionPlayers.forEach(button => { button.disabled = next === "mic"; });
      const reader = card.closest(".reader-content");
      if (reader) reader.scrollTop = 0;
      else card.scrollIntoView({ block: next === "result" ? "start" : "nearest" });
    }

    function hints() {
      const line = target[current];
      get("[data-part-number]").textContent = part < 0 ? `第 ${current + 1} / ${all.length} 段` : "";
      button("segment").hidden = target.length < 2;
      button("segment").textContent = current === target.length - 1 ? "回到首段" : "下一段";
      button("hint").textContent = ["给我提示", "多看两个词", "显示整段", "隐藏提示"][hint];
      get(".rec-hint").textContent = hint === 0 ? "" : hint === 3 ? line : line.split(/\s+/).slice(0, hint === 1 ? 1 : 3).join(" ") + " …";
    }

    function edit() {
      clearInterval(timer);
      job.abort();
      voice = Boolean(clip);
      show("write", ["compare"]);
      get("[data-editor-label]").textContent = clip ? "校正转写" : part < 0 ? "默写答案" : "默写" + title;
      input.value = transcript;
      const peek = get("[data-peek]");
      peek.hidden = true;
      peek.textContent = target.join("\n\n");
      button("peek").textContent = "看一眼原文";
      button("peek").setAttribute("aria-expanded", "false");
      button("compare").disabled = !input.value.trim();
      input.focus({ preventScroll: true });
    }

    function compare(value: string, edited = false) {
      const report = compareRecitation(target, value);
      const { counts, rates } = report;
      weakest = report.weakest;
      transcript = value;
      resultActions = ["again"];
      if (part >= 0) resultActions.push("whole");
      else if (all.length > 1 && report.score < 100) resultActions.push("weak");
      button("weak").textContent = `单练第 ${weakest + 1} 段`;
      button("again").textContent = voice ? "再背一次" : "重新默写";
      get("[data-score]").textContent = report.score + "%";
      get("[data-missing]").textContent = "漏词 " + counts.missing;
      get("[data-changed]").textContent = "替换 " + counts.changed;
      get("[data-extra]").textContent = "多说 " + counts.extra;
      get("[data-duration]").textContent = clip ? clock(elapsed) : "";
      const rail = get(".rec-rail");
      rail.replaceChildren();
      for (const rate of rates) {
        const bar = document.createElement("i");
        bar.style.setProperty("--rate", rate * 100 + "%");
        rail.append(bar);
      }
      get("[data-reference-label]").textContent = part < 0 ? "参考答案" : title + "原文";
      const ref = get("[data-reference]");
      ref.replaceChildren();
      report.reference.forEach((fragments, i) => {
        if (i) ref.append(text.includes("\n\n") ? "\n\n" : " ");
        highlight(ref, fragments);
      });
      const spoken = get("[data-spoken]");
      spoken.replaceChildren();
      highlight(spoken, report.spoken);
      get("[data-transcript-label]").textContent = clip ? edited ? "校正后的转写" : "本地转写" : "你的默写";
      get("[data-score-note]").textContent = clip ? "转写可能有误，可回听并编辑。还原度只衡量用词差异。" : "忽略大小写、标点和常见缩写差异。";
      show("result", resultActions);
      if (part < 0) {
        saveScore(id, key, report.score, clip ? edited ? "校正" : "背诵" : "默写", score?.best ?? 0);
        root.querySelectorAll<HTMLElement>("[data-speaking-question]").forEach(item => {
          if (item.dataset.speakingQuestion === id) enableRecitation(item);
        });
        onScore(id);
      }
    }

    function failed(error: unknown) {
      if (signal.aborted || job.signal.aborted) return;
      show("error", clip ? ["retry", "restart", "write"] : ["restart", "write"]);
      status.textContent = error instanceof Error ? error.message : "录音处理失败，请重试。";
    }

    async function transcribe() {
      if (!clip) return;
      show("loading", ["write"]);
      status.textContent = "正在准备本机转写，首次加载约 65 MB…";
      const task = job.signal;
      try {
        const value = await transcribeAnswer(clip, task, message => { status.textContent = message; });
        if (!task.aborted) compare(value);
      } catch (error) { failed(error); }
    }

    function finish() {
      clearInterval(timer);
      button("finish").disabled = true;
      complete?.();
    }

    async function record() {
      show("mic", ["restart", "write"]);
      get("[data-part-label]").textContent = title + "背诵";
      status.textContent = "正在打开麦克风…";
      hints();
      try {
        complete = await recordAnswer(job.signal, get<HTMLCanvasElement>("canvas"), blob => {
          clearInterval(timer);
          if (!blob.size) return failed(new Error("没有录到声音，请重试。"));
          clip = blob;
          player.src = URL.createObjectURL(blob);
          player.hidden = false;
          void transcribe();
        });
        if (job.signal.aborted) return;
        status.textContent = "";
        button("finish").disabled = false;
        button("finish").focus({ preventScroll: true });
        const started = performance.now();
        timer = window.setInterval(() => {
          elapsed = Math.floor((performance.now() - started) / 1000);
          get("[data-time]").textContent = clock(elapsed);
          if (elapsed >= 240) finish();
        }, 250);
      } catch (error) { failed(error); }
    }

    input.addEventListener("input", () => { button("compare").disabled = !input.value.trim(); });
    panel.addEventListener("click", event => {
      const action = (event.target as Element).closest<HTMLButtonElement>("button")?.dataset.rec;
      switch (action) {
        case "exit":
          if (screen === "write" && resultActions) { show("result", resultActions); break; }
          close();
          card.querySelector<HTMLButtonElement>(voice ? '[data-rec="start"]' : '[data-rec="write"]')?.focus({ preventScroll: true });
          break;
        case "hint": hint = (hint + 1) % 4; hints(); break;
        case "segment": current = (current + 1) % target.length; hint = 0; hints(); break;
        case "finish": finish(); break;
        case "restart": start(card, true, part); break;
        case "retry": void transcribe(); break;
        case "write": case "edit": edit(); break;
        case "peek": {
          const peek = get("[data-peek]");
          peek.hidden = !peek.hidden;
          button("peek").setAttribute("aria-expanded", String(!peek.hidden));
          button("peek").textContent = peek.hidden ? "看一眼原文" : "隐藏原文";
          break;
        }
        case "compare":
          try { compare(input.value.trim(), true); }
          catch (error) { status.textContent = (error as Error).message; }
          break;
        case "weak": start(card, voice, weakest); break;
        case "whole": start(card, voice); break;
        case "again": start(card, voice, part); break;
      }
    });
    if (voice) void record();
    else edit();
  }

  root.querySelectorAll<HTMLElement>("[data-speaking-question]").forEach(enableRecitation);
  root.addEventListener("change", event => {
    const target = event.target as Element;
    if (target.matches("[data-rec-version]")) enableRecitation(target.closest<HTMLElement>("[data-speaking-question]")!);
  });
  root.addEventListener("click", event => {
    const trigger = (event.target as Element).closest<HTMLButtonElement>(".rec-entry button");
    if (trigger) start(trigger.closest<HTMLElement>("[data-speaking-question]")!, trigger.dataset.rec === "start");
  });
  window.addEventListener("pagehide", close);
  return close;
}
