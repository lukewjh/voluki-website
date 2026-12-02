import { aiRequestHeaders } from "./aiClient";
import {
  paragraphLabel, readingInputError, readingLimits, readingQuestionKey, readingTypes, readingWordCount, splitReadingText,
  type ReadingCount, type ReadingGroup, type ReadingMinutes, type ReadingPlanGroup
} from "./reading";
import { displayReadingAnswers, displayReadingOptions, readingButton, readingElement, readingInstruction } from "./readingDom";
import { applyReadingFormat } from "./readingFormatting";
import { setupReadingPractice } from "./readingPractice";

type PlanSlot = ReadingPlanGroup & { group?: ReadingGroup; approved?: boolean; busy?: boolean; open?: boolean; error?: string };
type Mode = "custom" | "direct";

function articleText(content: DocumentFragment) {
  const paragraphs: string[] = [];
  let text = "";
  function flush() {
    const paragraph = text.replace(/\s+/g, " ").trim();
    if (paragraph) paragraphs.push(paragraph);
    text = "";
  }
  function visit(node: Node) {
    if (node instanceof Text) { text += node.data; return; }
    if (!(node instanceof Element) || node.matches("pre, figure, nav, aside, footer, [hidden], [aria-hidden='true']")) return;
    if (node.matches("br")) { text += " "; return; }
    const block = node.matches("p, h1, h2, h3, h4, h5, h6, li, dt, dd, div, section, blockquote, tr");
    if (block) flush();
    node.childNodes.forEach(visit);
    if (node.matches("td, th")) text += " ";
    if (block) flush();
  }
  content.childNodes.forEach(visit);
  flush();
  return paragraphs.join("\n\n");
}

export function setupReading() {
  const root = document.querySelector<HTMLElement>("[data-reading]");
  if (!root) return;
  const setup = root.querySelector<HTMLDetailsElement>("[data-reading-setup]")!;
  const title = root.querySelector<HTMLInputElement>("[data-reading-title]")!;
  const subtitle = root.querySelector<HTMLInputElement>("[data-reading-subtitle]")!;
  const text = root.querySelector<HTMLTextAreaElement>("[data-reading-text]")!;
  const format = root.querySelector<HTMLButtonElement>("[data-reading-format]")!;
  const undoFormat = root.querySelector<HTMLButtonElement>("[data-reading-format-undo]")!;
  const formatStatus = root.querySelector<HTMLElement>("[data-reading-format-status]")!;
  const counts = root.querySelector<HTMLElement>("[data-reading-counts]")!;
  const selection = root.querySelector<HTMLButtonElement>("[data-reading-selection]")!;
  const count = root.querySelector<HTMLSelectElement>("[data-reading-count]")!;
  const minutes = root.querySelector<HTMLSelectElement>("[data-reading-minutes]")!;
  const modeSelect = root.querySelector<HTMLSelectElement>("[data-reading-mode]")!;
  const settingsToggle = root.querySelector<HTMLButtonElement>("[data-reading-settings-toggle]")!;
  const settingsSummary = root.querySelector<HTMLElement>("[data-reading-settings-summary]")!;
  const settingsFields = root.querySelector<HTMLElement>("[data-reading-settings-fields]")!;
  const generate = root.querySelector<HTMLButtonElement>("[data-reading-generate]")!;
  const modeInfo = root.querySelector<HTMLElement>("[data-reading-mode-info]")!;
  const error = root.querySelector<HTMLElement>("[data-reading-error]")!;
  const plan = root.querySelector<HTMLElement>("[data-reading-plan]")!;
  const ready = root.querySelector<HTMLElement>("[data-reading-ready]")!;
  const readyInfo = root.querySelector<HTMLElement>("[data-reading-ready-info]")!;
  const start = root.querySelector<HTMLButtonElement>("[data-reading-start]")!;
  const article = root.querySelector<HTMLTemplateElement>("[data-reading-article]");
  const practice = setupReadingPractice(root);
  if (practice.hasSession()) setup.open = false;
  if (article) text.value = articleText(article.content);

  let mode = modeSelect.value as Mode;
  let slots: PlanSlot[] = [];
  let directPaper: ReadingGroup[] | undefined;
  let busy: Record<Mode, boolean> = { custom: false, direct: false };
  let errors: Record<Mode, string> = { custom: "", direct: "" };
  const requests = new Set<AbortController>();
  let formatRequest: AbortController | undefined;
  let originalFormatting: string | undefined;

  function setupInput() {
    const paragraphs = splitReadingText(text.value);
    const words = readingWordCount(paragraphs.join(" "));
    return { paragraphs, words, count: Number(count.value) as ReadingCount, issue: readingInputError(text.value, paragraphs, words) };
  }

  function activePaper() {
    if (mode === "direct") return busy.direct ? undefined : directPaper;
    return !busy.custom && slots.length && slots.every((slot) => slot.approved && slot.group && !slot.busy)
      ? slots.map((slot) => slot.group!) : undefined;
  }

  function renderActions() {
    const input = setupInput();
    const timeLabel = minutes.selectedOptions[0].text;
    counts.textContent = `${input.words} 词 · ${input.paragraphs.length} 段`;
    settingsSummary.textContent = `${count.selectedOptions[0].text} · ${timeLabel} · ${modeSelect.selectedOptions[0].text}`;
    format.disabled = !input.paragraphs.length || Boolean(formatRequest);
    format.textContent = formatRequest ? "分段中…" : "AI 分段";
    undoFormat.hidden = originalFormatting === undefined;
    undoFormat.disabled = Boolean(formatRequest);
    generate.disabled = Boolean(input.issue) || busy[mode] || (mode === "custom" && slots.some((slot) => slot.busy));
    generate.textContent = (mode === "custom" ? busy.custom ? "正在规划…" : slots.length ? "重新规划题型" : "规划题型"
      : busy.direct ? "正在出题…" : directPaper ? "重新生成练习" : "生成练习");
    modeInfo.textContent = mode === "custom" ? "先规划题型，再逐组生成和审核。" : "一次生成整套题目，交卷后查看答案。";
    const message = errors[mode] || (input.paragraphs.length ? input.issue : "");
    error.textContent = message;
    error.hidden = !message;
    const paper = activePaper();
    ready.hidden = !paper;
    start.textContent = practice.hasSession() ? "开始新练习" : "开始练习";
    if (paper) readyInfo.textContent = `${input.count} 题 · ${paper.length} 组 · ${timeLabel}`;
  }

  function auditContents(slot: PlanSlot) {
    const details = readingElement("details", "reading-audit");
    details.open = slot.open ?? false;
    details.addEventListener("toggle", () => {
      if (details.isConnected) slot.open = details.open;
    });
    const group = slot.group!;
    details.append(readingElement("summary", "", "审核题目和答案"));
    const body = readingElement("div", "reading-audit-body");
    body.append(readingElement("p", "reading-muted", readingInstruction(group)));
    if (group.headings) body.append(readingElement("p", "", displayReadingOptions(group, group.items[0]).join(" · ")));
    const list = readingElement("ol");
    for (const item of group.items) {
      const entry = readingElement("li");
      entry.append(readingElement("p", "", item.prompt));
      if (item.options) entry.append(readingElement("p", "reading-muted", displayReadingOptions(group, item).join(" · ")));
      entry.append(readingElement("p", "", `答案　${displayReadingAnswers(group, item, item.answers)}`), readingElement("p", "", item.explanation));
      for (const citation of item.evidence) entry.append(readingElement("blockquote", "", `${paragraphLabel(citation.paragraph)} · ${citation.quote}`));
      list.append(entry);
    }
    body.append(list);
    details.append(body);
    return details;
  }

  function renderPlan() {
    const active = document.activeElement instanceof HTMLElement && plan.contains(document.activeElement)
      ? document.activeElement.dataset.planAction : undefined;
    plan.hidden = mode !== "custom" || !slots.length;
    if (plan.hidden) { plan.replaceChildren(); return; }
    const label = readingElement("h2", "", `题型列表 · 已审核 ${slots.filter((slot) => slot.approved).length} / ${slots.length} 组`);
    label.setAttribute("aria-live", "polite");
    plan.replaceChildren(label, ...slots.map((slot) => {
      const row = readingElement("section", "reading-plan-row");
      const bar = readingElement("div", "reading-plan-bar");
      const heading = readingElement("h3", "", `${readingTypes[slot.type].label} · ${slot.count} 题`);
      const state = readingElement("span", `reading-plan-status${slot.approved ? " is-approved" : ""}`,
        slot.busy ? "正在生成…" : slot.approved ? "✓ 审核通过" : slot.group ? "待审核" : slot.error ? "生成失败" : "未生成");
      const button = readingButton(slot.error ? "重试" : slot.group ? "重新生成" : "生成", () => void generateGroup(slot));
      button.dataset.planAction = `${slot.type}-generate`;
      button.disabled = Boolean(slot.busy || busy.custom);
      bar.append(heading, state, button);
      row.append(bar);
      if (slot.error) row.append(readingElement("p", "reading-message", slot.error));
      if (slot.group) {
        const reviewRow = readingElement("div", "reading-audit-row");
        const audit = auditContents(slot);
        const approve = readingButton(slot.approved ? "已通过" : "确认通过", () => {
          slot.approved = true;
          render();
          if (activePaper()) start.focus();
        }, "reading-approve");
        approve.dataset.planAction = `${slot.type}-approve`;
        approve.disabled = Boolean(slot.approved || slot.busy || busy.custom);
        reviewRow.append(audit, approve);
        row.append(reviewRow);
      }
      return row;
    }));
    if (active) plan.querySelector<HTMLElement>(`[data-plan-action="${active}"]`)?.focus({ preventScroll: true });
  }

  function render() { renderActions(); renderPlan(); }

  function invalidate() {
    for (const request of requests) request.abort();
    requests.clear();
    slots = [];
    directPaper = undefined;
    busy = { custom: false, direct: false };
    errors = { custom: "", direct: "" };
    render();
  }

  async function request<T>(body: unknown, controller: AbortController): Promise<T> {
    const response = await fetch("/api/ielts/reading", {
      method: "POST", headers: aiRequestHeaders(), signal: controller.signal, body: JSON.stringify(body)
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new Error(result?.error ?? "AI 请求失败，请稍后重试。");
    return result;
  }

  function showFormatStatus(message: string, failed = false) {
    formatStatus.textContent = message;
    formatStatus.classList.toggle("reading-message", failed);
  }

  function setFormattedText(value: string) {
    const previous = splitReadingText(text.value).join("\n\n");
    text.value = value;
    updateSelection();
    if (previous !== splitReadingText(value).join("\n\n")) invalidate();
    else renderActions();
  }

  async function formatPassage() {
    const original = text.value;
    if (formatRequest || !original.trim()) return;
    if (original.length > readingLimits.maxTextLength) {
      showFormatStatus("正文字符过多，请缩短后重试。", true);
      return;
    }
    const controller = new AbortController();
    formatRequest = controller;
    showFormatStatus("");
    renderActions();
    try {
      const result = await request<unknown>({ mode: "format", text: original }, controller);
      if (controller.signal.aborted || text.value !== original) return;
      const formatted = applyReadingFormat(original, result);
      if (formatted.length > readingLimits.maxTextLength) throw new Error("分段后正文字符过多，请缩短后重试。");
      if (formatted === original) {
        showFormatStatus("正文分段无需调整。");
        return;
      }
      originalFormatting = original;
      setFormattedText(formatted);
      showFormatStatus("已整理分段。");
    } catch (failure) {
      if (!controller.signal.aborted) showFormatStatus(failure instanceof Error && !(failure instanceof TypeError)
        ? failure.message : "分段失败，请稍后重试。", true);
    } finally {
      if (formatRequest === controller) {
        formatRequest = undefined;
        renderActions();
      }
    }
  }

  async function generateSelectedMode() {
    const input = setupInput();
    const chosen = mode;
    if (input.issue || busy[chosen] || chosen === "custom" && slots.some((slot) => slot.busy)) return;
    const controller = new AbortController();
    requests.add(controller);
    busy[chosen] = true;
    errors[chosen] = "";
    render();
    const { paragraphs, count } = input;
    try {
      if (chosen === "custom") {
        const { groups } = await request<{ groups: ReadingPlanGroup[] }>({ mode: "plan", paragraphs, count }, controller);
        if (!controller.signal.aborted) slots = groups.map((group) =>
          slots.find((slot) => slot.type === group.type && slot.count === group.count) ?? group);
      } else {
        const { groups } = await request<{ groups: ReadingGroup[] }>({ mode: "direct", paragraphs, count }, controller);
        if (!controller.signal.aborted) directPaper = groups;
      }
    } catch (failure) {
      if (!controller.signal.aborted) errors[chosen] = failure instanceof Error ? failure.message : "生成失败，请重试。";
    } finally {
      requests.delete(controller);
      if (!controller.signal.aborted) {
        busy[chosen] = false;
        render();
        if (chosen === mode && activePaper() && !errors[chosen] && [document.body, generate].includes(document.activeElement as HTMLElement)) {
          ready.scrollIntoView({ block: "nearest" });
          start.focus({ preventScroll: true });
        }
      }
    }
  }

  function otherPrompts(slot: PlanSlot) {
    return slots.filter((other) => other !== slot).flatMap((other) => other.group?.items.map(({ prompt }) => prompt) ?? []);
  }

  async function generateGroup(slot: PlanSlot) {
    const { paragraphs, count, issue } = setupInput();
    if (issue || slot.busy || busy.custom) return;
    const controller = new AbortController();
    requests.add(controller);
    slot.busy = true;
    slot.error = "";
    render();
    try {
      const { group } = await request<{ group: ReadingGroup }>({ mode: "group", paragraphs, count,
        group: { type: slot.type, count: slot.count }, existingPrompts: otherPrompts(slot) }, controller);
      if (controller.signal.aborted) return;
      const taken = new Set(otherPrompts(slot).map(readingQuestionKey));
      if (group.items.some(({ prompt }) => taken.has(readingQuestionKey(prompt)))) throw new Error("题干与另一题组重复，请重新生成这一组。");
      slot.group = group;
      slot.approved = false;
      slot.open = true;
    } catch (failure) {
      if (!controller.signal.aborted) slot.error = failure instanceof Error ? failure.message : "生成失败，请重试这一组。";
    } finally {
      requests.delete(controller);
      if (!controller.signal.aborted) { slot.busy = false; render(); }
    }
  }

  function updateSelection() { selection.disabled = text.selectionStart === text.selectionEnd || !text.value.slice(text.selectionStart, text.selectionEnd).trim(); }
  function editPassage() {
    formatRequest?.abort();
    formatRequest = undefined;
    originalFormatting = undefined;
    showFormatStatus("");
    updateSelection();
    invalidate();
  }

  for (const event of ["select", "keyup", "pointerup", "focus"]) text.addEventListener(event, updateSelection);
  selection.addEventListener("click", () => {
    const selected = text.value.slice(text.selectionStart, text.selectionEnd).trim();
    if (!selected) return;
    text.value = selected;
    text.focus();
    text.setSelectionRange(0, 0);
    editPassage();
  });
  text.addEventListener("input", editPassage);
  format.addEventListener("click", () => void formatPassage());
  undoFormat.addEventListener("click", () => {
    if (originalFormatting === undefined || formatRequest) return;
    const original = originalFormatting;
    originalFormatting = undefined;
    format.focus();
    setFormattedText(original);
    showFormatStatus("已恢复整理前的正文。");
  });
  count.addEventListener("change", invalidate);
  minutes.addEventListener("change", renderActions);
  modeSelect.addEventListener("change", () => { mode = modeSelect.value as Mode; render(); });
  settingsToggle.addEventListener("click", () => {
    settingsFields.hidden = !settingsFields.hidden;
    settingsToggle.setAttribute("aria-expanded", String(!settingsFields.hidden));
  });
  generate.addEventListener("click", () => void generateSelectedMode());
  start.addEventListener("click", () => {
    const paper = activePaper();
    const input = setupInput();
    if (!paper || input.issue || !practice.start(title.value.trim(), subtitle.value.trim(), input.paragraphs, paper, Number(minutes.value) as ReadingMinutes)) return;
    setup.open = false;
    ready.hidden = true;
    root.querySelector<HTMLElement>("[data-reading-practice]")?.scrollIntoView({ block: "start" });
  });
  render();
}
