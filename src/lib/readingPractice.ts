import {
  blankMarker, factsOptions, fitsReadingLimit, hasReadingAnswer, headingLabel, isTextReadingType, optionLetter, paragraphLabel,
  readingQuoteRange, readingTypes, scoreReadingItem, viewsOptions, type ReadingAnswer, type ReadingGroup, type ReadingItem, type ReadingMinutes
} from "./reading";
import { setupReadingAnnotations } from "./readingAnnotations";
import { displayReadingAnswers, readingButton, readingElement, readingInstruction } from "./readingDom";
import { setupCloseReading } from "./readingCloseReading";
import { createReadingSession, readingResults, readingTiming, readReadingSession, saveReadingSession, sessionQuestions, type ReadingSession } from "./readingSession";

function formatTime(seconds: number) {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function setupReadingPractice(root: HTMLElement) {
  const practice = root.querySelector<HTMLElement>("[data-reading-practice]")!;
  const results = practice.querySelector<HTMLElement>("[data-practice-results]")!;
  const summary = practice.querySelector<HTMLElement>("[data-practice-summary]")!;
  const timer = practice.querySelector<HTMLTimeElement>("[data-practice-timer]")!;
  const focus = practice.querySelector<HTMLButtonElement>("[data-practice-focus]")!;
  const submit = practice.querySelector<HTMLButtonElement>("[data-practice-submit]")!;
  const workspace = practice.querySelector<HTMLElement>("[data-practice-workspace]")!;
  const passageHeading = practice.querySelector<HTMLElement>("[data-practice-passage-heading]")!;
  const passageTitle = practice.querySelector<HTMLElement>("[data-practice-passage-title]")!;
  const passageSubtitle = practice.querySelector<HTMLElement>("[data-practice-passage-subtitle]")!;
  const passage = practice.querySelector<HTMLElement>("[data-practice-paragraphs]")!;
  const groups = practice.querySelector<HTMLElement>("[data-practice-groups]")!;
  const navigation = practice.querySelector<HTMLElement>("[data-practice-navigation]")!;
  const separator = practice.querySelector<HTMLElement>("[data-practice-separator]")!;
  const clear = practice.querySelector<HTMLButtonElement>("[data-practice-clear]")!;
  const next = practice.querySelector<HTMLButtonElement>("[data-practice-next]")!;
  const storageNotice = practice.querySelector<HTMLElement>("[data-practice-storage]")!;
  const otherContent = [...root.querySelectorAll<HTMLElement>("[data-reading-background]"),
    ...document.querySelectorAll<HTMLElement>(".site-header, .site-footer")];
  const storageKey = `voluki.reading.v1:${root.dataset.article ? `article:${root.dataset.article}` : "paste"}`;
  const controls = new Map<number, { question: HTMLElement; nav: HTMLButtonElement; flag: HTMLButtonElement }>();
  let session: ReadingSession | undefined;
  let interval: number | undefined;

  function storageUnavailable() {
    storageNotice.hidden = false;
    storageNotice.textContent = "浏览器无法保存练习进度，刷新将清除本次作答。";
  }

  function persist() {
    if (!session) return;
    try { saveReadingSession(sessionStorage, storageKey, session); }
    catch { storageUnavailable(); }
  }

  const closeReading = setupCloseReading(practice, persist);

  const annotation = setupReadingAnnotations(workspace, practice.querySelector<HTMLElement>("[data-practice-selection-menu]")!,
    () => session?.annotations ?? [], (nextAnnotations) => {
      if (!session) return;
      session.annotations = nextAnnotations;
      updateClearButton();
      persist();
    });

  function updateClearButton() {
    clear.hidden = !session?.annotations.some(({ type, ranges }) => type === "highlight" && ranges.some(({ block }) => block.startsWith("paragraph-")));
  }

  function updateNavigation() {
    const current = session!;
    controls.forEach(({ nav, flag }, number) => {
      const answered = hasReadingAnswer(current.answers[number]);
      const flagged = current.flagged.includes(number);
      nav.classList.toggle("is-answered", answered);
      nav.classList.toggle("is-flagged", flagged);
      if (current.current === number) nav.setAttribute("aria-current", "true");
      else nav.removeAttribute("aria-current");
      nav.setAttribute("aria-label", `第 ${number} 题，${answered ? "已答" : "未答"}${flagged ? "，待复查" : ""}`);
      nav.title = nav.getAttribute("aria-label")!;
      flag.setAttribute("aria-pressed", String(flagged));
      flag.textContent = flagged ? "已标记" : "待复查";
    });
    next.disabled = [...controls.keys()].every((number) => hasReadingAnswer(current.answers[number]));
  }

  function selectQuestion(number: number, jump = false) {
    if (!session || !controls.has(number)) return;
    if (session.current !== number) {
      session.current = number;
      updateNavigation();
      persist();
    }
    if (jump) {
      const question = controls.get(number)!.question;
      question.focus({ preventScroll: true });
      question.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  function record(number: number, answer: ReadingAnswer) {
    if (!session || session.submittedAt !== null) return;
    const { deadline, expired } = readingTiming(session, Date.now());
    if (expired) { finish(deadline!); return; }
    session.current = number;
    session.answers[number] = answer;
    updateNavigation();
    persist();
  }

  function toggleFlag(number: number) {
    if (!session) return;
    const index = session.flagged.indexOf(number);
    if (index === -1) session.flagged.push(number);
    else session.flagged.splice(index, 1);
    session.current = number;
    updateNavigation();
    persist();
  }

  function makeTextInput(group: ReadingGroup, number: number) {
    const input = readingElement("input", "reading-answer-input");
    input.type = "text";
    input.maxLength = 150;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("autocapitalize", "none");
    input.setAttribute("aria-label", `Answer to question ${number}`);
    input.setAttribute("aria-describedby", `reading-instruction-${group.type}`);
    const saved = session!.answers[number];
    if (typeof saved === "string") input.value = saved;
    function validateLength() {
      if (input.value.trim() && !fitsReadingLimit(input.value, group.wordLimit!, Boolean(group.allowNumber))) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
    validateLength();
    input.addEventListener("input", () => {
      validateLength();
      record(number, input.value);
    });
    return input;
  }

  function labeledSelect(group: ReadingGroup, number: number) {
    const select = readingElement("select", "reading-answer-select");
    select.setAttribute("aria-label", `Answer to question ${number}`);
    select.append(new Option(group.type === "headings" ? "Choose a heading" : "Choose a paragraph", ""));
    const values = group.headings?.map((_, index) => headingLabel(index)) ?? session!.paragraphs.map((_, index) => paragraphLabel(index + 1));
    values.forEach((value) => select.append(new Option(value, value)));
    const answer = session!.answers[number];
    if (typeof answer === "string") select.value = answer;
    select.addEventListener("change", () => record(number, select.value));
    return select;
  }

  function optionsFor(group: ReadingGroup, item: ReadingItem, number: number) {
    const options = item.options ?? (group.type === "facts" ? factsOptions : viewsOptions);
    const field = readingElement("div", "reading-options");
    field.setAttribute("role", group.type === "multiple" ? "group" : "radiogroup");
    field.setAttribute("aria-label", `Options for question ${number}`);
    const multi = group.type === "multiple";
    const limit = item.answers.length;
    const previous = session!.answers[number];
    const inputs: HTMLInputElement[] = [];
    if (multi) field.append(readingElement("p", "reading-muted", `Choose ${limit} letters.`));
    options.forEach((option, index) => {
      const value = item.options ? optionLetter(index) : option;
      const row = readingElement("div", "reading-option");
      const input = readingElement("input");
      input.type = multi ? "checkbox" : "radio";
      input.name = `reading-answer-${number}`;
      input.id = `reading-answer-${number}-${index}`;
      input.value = value;
      input.checked = Array.isArray(previous) ? previous.includes(value) : previous === value;
      const optionText = item.options ? `${value}. ${option}` : option;
      input.setAttribute("aria-label", optionText);
      const label = readingElement("span", "reading-option-label");
      label.append(annotation.register(`question-${number}-option-${index}`, optionText));
      label.addEventListener("click", (event) => {
        if (event.target instanceof Element && !event.target.closest("[data-highlight], .reading-note-pin") && window.getSelection()?.isCollapsed) input.click();
      });
      input.addEventListener("change", () => {
        if (!multi) { record(number, value); return; }
        const answers = inputs.filter((optionInput) => optionInput.checked).map((optionInput) => optionInput.value);
        record(number, answers);
        updateLimit();
      });
      inputs.push(input);
      row.append(input, label);
      field.append(row);
    });
    function updateLimit() {
      if (!multi) return;
      const atLimit = inputs.filter((input) => input.checked).length >= limit;
      inputs.forEach((input) => { input.disabled = atLimit && !input.checked; });
    }
    updateLimit();
    return field;
  }

  function showEvidence(paragraph: number, quote: string) {
    const range = readingQuoteRange(session!.paragraphs[paragraph - 1], quote);
    if (!range) return;
    const block = `paragraph-${paragraph}`;
    const mark = annotation.setEvidence({ block, ...range });
    mark?.scrollIntoView({ block: "center" });
    const row = passage.querySelector<HTMLElement>(`[data-paragraph="${paragraph}"]`);
    row?.focus({ preventScroll: true });
  }

  function renderReview(group: ReadingGroup, item: ReadingItem, number: number) {
    const value = session!.answers[number];
    const answers = Array.isArray(value) ? value : value?.trim() ? [value.trim()] : [];
    const right = scoreReadingItem(group, item, value);
    const review = readingElement("div", `reading-review ${right ? "is-correct" : "is-incorrect"}`);
    const result = readingElement("strong", "", right ? "正确" : answers.length ? "答错" : "未答");
    review.lang = "zh-CN";
    review.append(result, readingElement("p", "", `你的答案　${answers.length ? displayReadingAnswers(group, item, answers) : "—"}`),
      readingElement("p", "", `标准答案　${displayReadingAnswers(group, item, item.answers)}`), readingElement("p", "", item.explanation));
    for (const { paragraph, quote } of item.evidence) {
      const citation = readingElement("div", "reading-citation");
      const evidence = readingElement("blockquote", "", quote);
      evidence.lang = "en";
      citation.append(evidence, readingButton(`定位段落 ${paragraphLabel(paragraph)}`, () => showEvidence(paragraph, quote)));
      review.append(citation);
    }
    return review;
  }

  function renderQuestion(group: ReadingGroup, item: ReadingItem, number: number, locked: boolean) {
    const question = readingElement("div", `reading-question${group.type === "summary" ? " reading-summary-item" : ""}`);
    question.tabIndex = -1;
    question.setAttribute("aria-label", `Question ${number}`);
    question.addEventListener("focusin", () => selectQuestion(number));
    question.addEventListener("pointerdown", () => selectQuestion(number));
    const prompt = readingElement("div", "reading-prompt");
    const qNumber = readingElement("strong", "reading-number", String(number));
    prompt.append(qNumber, " ");
    const [before, after] = item.prompt.split(blankMarker);
    if (after !== undefined) {
      const blank = makeTextInput(group, number);
      blank.disabled = locked;
      prompt.append(annotation.register(`question-${number}-prompt-a`, before), blank,
        annotation.register(`question-${number}-prompt-b`, after));
    } else {
      prompt.append(annotation.register(`question-${number}-prompt`, item.prompt));
    }
    const flag = readingButton("待复查", () => toggleFlag(number), "reading-flag");
    flag.lang = "zh-CN";
    flag.title = `标记第 ${number} 题待复查`;
    flag.hidden = locked;
    const nav = readingButton(String(number), () => selectQuestion(number, true));
    controls.set(number, { question, nav, flag });
    navigation.append(nav);
    question.append(prompt, flag);
    if (group.type === "information" || group.type === "headings") question.append(labeledSelect(group, number));
    else if (group.type === "short") question.append(makeTextInput(group, number));
    else if (!isTextReadingType(group.type)) question.append(optionsFor(group, item, number));
    if (locked) {
      question.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select").forEach((input) => { input.disabled = true; });
      question.append(renderReview(group, item, number));
    }
    return question;
  }

  function renderGroups(locked: boolean) {
    controls.clear();
    navigation.replaceChildren();
    let number = 0;
    groups.replaceChildren(...session!.groups.map((group) => {
      const section = readingElement("section", "reading-group");
      const range = group.items.length;
      const heading = readingElement("h4", "", `Questions ${number + 1}–${number + range} · ${readingTypes[group.type].label}`);
      const instruction = readingElement("p", "reading-muted");
      instruction.id = `reading-instruction-${group.type}`;
      instruction.append(annotation.register(`group-${group.type}-instruction`, readingInstruction(group)));
      section.append(heading, instruction);
      if (group.headings) {
        const headings = readingElement("ul", "reading-headings");
        group.headings.forEach((label, index) => {
          const row = readingElement("li");
          row.append(annotation.register(`group-${group.type}-heading-${index}`, `${headingLabel(index)}. ${label}`));
          headings.append(row);
        });
        section.append(headings);
      }
      const items = readingElement("div", group.type === "summary" && !locked ? "reading-summary-copy" : "reading-group-items");
      group.items.forEach((item) => items.append(renderQuestion(group, item, ++number, locked), " "));
      section.append(items);
      return section;
    }));
  }

  function applyWidth(value: number) {
    const width = Math.max(32, Math.min(68, Math.round(value)));
    workspace.style.setProperty("--reading-passage-width", `${width}%`);
    separator.setAttribute("aria-valuenow", String(width));
    return width;
  }

  function applyFocus() {
    const focused = Boolean(session?.focused);
    practice.classList.toggle("is-focused", focused);
    focus.textContent = focused ? "退出专注" : "专注模式";
    focus.setAttribute("aria-pressed", String(focused));
    otherContent.forEach((element) => { element.inert = focused; });
    annotation.dismiss();
  }

  function render() {
    if (!session) return;
    const locked = session.submittedAt !== null;
    annotation.reset();
    passageTitle.textContent = session.title;
    passageTitle.hidden = !session.title;
    passageSubtitle.textContent = session.subtitle ?? "";
    passageSubtitle.hidden = !session.subtitle;
    passageHeading.hidden = passageTitle.hidden && passageSubtitle.hidden;
    practice.hidden = false;
    submit.hidden = locked;
    next.hidden = locked;
    results.hidden = !locked;
    closeReading.setSession(session);
    if (locked) {
      const { total, correct } = readingResults(session);
      const elapsed = readingTiming(session, Date.now()).elapsed;
      summary.textContent = `答对 ${correct} / ${total} 题 · 正确率 ${Math.round(correct * 100 / total)}% · 用时 ${formatTime(elapsed)}`;
    }
    passage.replaceChildren(...session.paragraphs.map((text, index) => {
      const row = readingElement("div", "reading-paragraph");
      row.dataset.paragraph = String(index + 1);
      row.tabIndex = -1;
      const badge = readingElement("span", "reading-paragraph-label", paragraphLabel(index + 1));
      const paragraph = readingElement("p");
      paragraph.append(annotation.register(`paragraph-${index + 1}`, text));
      row.append(badge, paragraph);
      return row;
    }));
    renderGroups(locked);
    updateNavigation();
    updateClearButton();
    applyWidth(session.width);
    applyFocus();
  }

  function finish(at: number) {
    if (!session || session.submittedAt !== null) return;
    session.submittedAt = at;
    persist();
    render();
    updateTimer();
    practice.focus({ preventScroll: true });
  }

  function updateTimer() {
    if (!session) return;
    const { deadline, expired, remaining, elapsed } = readingTiming(session, Date.now());
    if (session.submittedAt === null && expired) { finish(deadline!); return; }
    const done = session.submittedAt !== null;
    timer.textContent = done ? "已交卷" : `${remaining === null ? "已用" : "剩余"} ${formatTime(remaining ?? elapsed)}`;
    timer.dateTime = `PT${done ? elapsed : remaining ?? elapsed}S`;
    timer.classList.toggle("is-urgent", !done && remaining !== null && remaining <= 60);
    if (done) window.clearInterval(interval);
  }

  function toggleFocus() {
    if (!session) return;
    session.focused = !session.focused;
    applyFocus();
    persist();
    if (!session.focused) practice.scrollIntoView({ block: "nearest" });
    focus.focus({ preventScroll: true });
  }

  function startClock() {
    window.clearInterval(interval);
    if (session?.submittedAt === null) interval = window.setInterval(updateTimer, 500);
    updateTimer();
  }

  focus.addEventListener("click", toggleFocus);
  clear.addEventListener("click", annotation.clearPassageHighlights);
  submit.addEventListener("click", () => {
    if (!session) return;
    const { unanswered } = readingResults(session);
    if (window.confirm(unanswered ? `还有 ${unanswered} 题未作答。现在交卷？` : "全部题目已作答。现在交卷？")) {
      const now = Date.now();
      finish(Math.min(now, readingTiming(session, now).deadline ?? now));
    }
  });
  next.addEventListener("click", () => {
    if (!session) return;
    const unanswered = sessionQuestions(session).filter(({ number }) => !hasReadingAnswer(session!.answers[number]));
    const target = unanswered.find(({ number }) => number > session!.current) ?? unanswered[0];
    if (target) selectQuestion(target.number, true);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.target instanceof Element && event.target.closest("dialog:modal")) return;
    if (closeReading.dismiss()) {
      event.preventDefault();
      return;
    }
    const menu = practice.querySelector<HTMLElement>("[data-practice-selection-menu]");
    if (menu && !menu.hidden) annotation.dismiss();
    else if (session?.focused) toggleFocus();
  });
  separator.addEventListener("keydown", (event) => {
    if (!session || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    session.width = applyWidth(session.width + (event.key === "ArrowLeft" ? -2 : 2));
    persist();
  });
  separator.addEventListener("pointerdown", (event) => {
    if (!session || event.button !== 0) return;
    separator.setPointerCapture(event.pointerId);
    separator.classList.add("is-dragging");
  });
  separator.addEventListener("pointermove", (event) => {
    if (!session || !separator.hasPointerCapture(event.pointerId)) return;
    const { left, width } = workspace.getBoundingClientRect();
    session.width = applyWidth((event.clientX - left) * 100 / width);
  });
  separator.addEventListener("lostpointercapture", () => { separator.classList.remove("is-dragging"); persist(); });
  document.addEventListener("visibilitychange", updateTimer);
  window.addEventListener("pagehide", persist);

  try { session = readReadingSession(sessionStorage, storageKey); }
  catch { storageUnavailable(); }
  if (session) { render(); startClock(); }

  return {
    hasSession: () => Boolean(session),
    start(title: string, subtitle: string, paragraphs: string[], paper: ReadingGroup[], minutes: ReadingMinutes) {
      if (session?.submittedAt === null && !window.confirm("当前练习尚未交卷。要开始新练习吗？")) return false;
      session = createReadingSession(crypto.randomUUID(), title, paragraphs, paper, minutes, Date.now(), subtitle);
      persist();
      render();
      startClock();
      practice.scrollIntoView({ block: "start" });
      practice.focus({ preventScroll: true });
      return true;
    }
  };
}
