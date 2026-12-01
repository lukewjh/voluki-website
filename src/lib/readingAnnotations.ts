import { readingButton, readingElement } from "./readingDom";

export type ReadingRange = { block: string; start: number; end: number };
export type ReadingAnnotation = { id: string; type: "highlight" | "note"; ranges: ReadingRange[]; note?: string };
type TextBlock = { element: HTMLElement; text: string };

export function setupReadingAnnotations(
  workspace: HTMLElement,
  popup: HTMLElement,
  annotations: () => ReadingAnnotation[],
  save: (next: ReadingAnnotation[]) => void
) {
  const blocks = new Map<string, TextBlock>();
  let evidence: ReadingRange | undefined;
  let preview: ReadingAnnotation | undefined;
  let selectionFrame = 0;
  let touchSelectionTimer: number | undefined;

  function renderBlock(id: string, { element, text }: TextBlock) {
    const ranges = [...annotations(), ...(preview ? [preview] : [])].flatMap((entry) =>
      entry.ranges.filter(({ block, start, end }) => block === id && start >= 0 && end <= text.length && start < end)
        .map((range) => ({ ...range, entry, pin: entry.ranges.at(-1) === range && entry !== preview })));
    const citation = evidence?.block === id ? evidence : undefined;
    const edges = Array.from(new Set([0, text.length, ...ranges.flatMap(({ start, end }) => [start, end]),
      ...(citation ? [citation.start, citation.end] : [])])).sort((a, b) => a - b);
    const fragment = document.createDocumentFragment();
    edges.slice(1).forEach((end, index) => {
      const start = edges[index];
      const active = ranges.filter((range) => range.start <= start && range.end >= end);
      const highlight = active.findLast(({ entry }) => entry.type === "highlight");
      const note = active.some(({ entry }) => entry.type === "note");
      const cited = citation && citation.start <= start && citation.end >= end;
      const value = text.slice(start, end);
      if (highlight || note || cited) {
        const mark = readingElement("mark", "reading-mark", value);
        if (highlight) mark.dataset.highlight = highlight.entry.id;
        if (note) mark.classList.add("reading-mark-note");
        if (cited) mark.classList.add("reading-mark-evidence");
        fragment.append(mark);
      } else {
        fragment.append(value);
      }
      for (const { entry } of active.filter((range) => range.entry.type === "note" && range.pin && range.end === end)) {
        const pin = readingButton("", () => editNote(entry, rectOf(pin)), "reading-note-pin");
        pin.setAttribute("aria-label", "Open note");
        pin.title = "Open note";
        fragment.append(pin);
      }
    });
    element.replaceChildren(fragment);
  }

  function renderRanges(ranges: ReadingRange[]) {
    for (const id of new Set(ranges.map(({ block }) => block))) {
      const block = blocks.get(id);
      if (block) renderBlock(id, block);
    }
  }

  function register(id: string, text: string) {
    const element = readingElement("span", "reading-text-block");
    const block = { element, text };
    blocks.set(id, block);
    renderBlock(id, block);
    return element;
  }

  function rectOf(element: HTMLElement) {
    const { left, bottom } = element.getBoundingClientRect();
    return { left, bottom };
  }

  function showPopup(anchor: { left: number; bottom: number }, content: HTMLElement[]) {
    popup.replaceChildren(...content);
    popup.hidden = false;
    popup.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - popup.offsetWidth - 8))}px`;
    popup.style.top = `${Math.max(8, Math.min(anchor.bottom + 8, window.innerHeight - popup.offsetHeight - 8))}px`;
  }

  function dismiss() {
    popup.hidden = true;
    if (!preview) return;
    const { ranges } = preview;
    preview = undefined;
    renderRanges(ranges);
  }

  function editNote(entry: ReadingAnnotation, anchor: { left: number; bottom: number }, isNew = false) {
    dismiss();
    if (isNew) {
      preview = entry;
      renderRanges(entry.ranges);
    }
    const field = readingElement("textarea", "reading-note-field");
    field.value = entry.note ?? "";
    field.placeholder = "Write a note…";
    field.setAttribute("aria-label", "Note");
    field.rows = 3;
    field.maxLength = 1000;
    const actions = readingElement("div", "reading-selection-actions");
    const store = readingButton("Save", () => {
      if (!field.value.trim()) return;
      const note = { ...entry, note: field.value.trim() };
      save(isNew ? [...annotations(), note] : annotations().map((current) => current.id === note.id ? note : current));
      dismiss();
      renderRanges(entry.ranges);
    }, "reading-primary");
    store.disabled = !field.value.trim();
    field.addEventListener("input", () => { store.disabled = !field.value.trim(); });
    actions.append(store, readingButton("Cancel", dismiss));
    if (!isNew) actions.append(readingButton("Delete", () => remove(entry)));
    showPopup(anchor, [field, actions]);
    field.focus();
  }

  function remove(chosen: ReadingAnnotation) {
    save(annotations().filter(({ id }) => id !== chosen.id));
    dismiss();
    renderRanges(chosen.ranges);
  }

  function clearPassageHighlights() {
    const isPassage = ({ block }: ReadingRange) => block.startsWith("paragraph-");
    const cleaned = annotations().flatMap((entry) => {
      if (entry.type !== "highlight") return [entry];
      const ranges = entry.ranges.filter((range) => !isPassage(range));
      return ranges.length ? [{ ...entry, ranges }] : [];
    });
    const updated = annotations().filter(({ type }) => type === "highlight").flatMap(({ ranges }) => ranges.filter(isPassage));
    save(cleaned);
    dismiss();
    renderRanges(updated);
  }

  function selectedRanges(range: Range): ReadingRange[] {
    const selected: ReadingRange[] = [];
    for (const [id, { element, text }] of blocks) {
      if (!range.intersectsNode(element) || !element.getClientRects().length) continue;
      const offsetInBlock = (node: Node, offset: number) => {
        const prefix = document.createRange();
        prefix.selectNodeContents(element);
        prefix.setEnd(node, offset);
        return prefix.toString().length;
      };
      const start = element.contains(range.startContainer) ? offsetInBlock(range.startContainer, range.startOffset) : 0;
      const end = element.contains(range.endContainer) ? offsetInBlock(range.endContainer, range.endOffset) : text.length;
      if (end > start && text.slice(start, end).trim()) selected.push({ block: id, start, end });
    }
    return selected.sort((left, right) => {
      const a = blocks.get(left.block)!.element;
      const b = blocks.get(right.block)!.element;
      return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });
  }

  function showSelection() {
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!workspace.contains(range.commonAncestorContainer)) return;
    const ranges = selectedRanges(range);
    if (!ranges.length) return;
    dismiss();
    const anchor = range.getBoundingClientRect();
    const highlight = readingButton("Highlight", () => {
      selection.removeAllRanges();
      save([...annotations(), { id: crypto.randomUUID(), type: "highlight", ranges }]);
      dismiss();
      renderRanges(ranges);
    });
    const notes = readingButton("Notes", () => {
      selection.removeAllRanges();
      editNote({ id: crypto.randomUUID(), type: "note", ranges }, anchor, true);
    });
    const actions = readingElement("div", "reading-selection-actions");
    actions.append(highlight, notes);
    showPopup(anchor, [actions]);
  }

  workspace.addEventListener("pointerup", () => {
    cancelAnimationFrame(selectionFrame);
    selectionFrame = requestAnimationFrame(showSelection);
  });
  workspace.addEventListener("keyup", (event) => {
    if (event.shiftKey && event.key.startsWith("Arrow")) showSelection();
  });
  if (window.matchMedia("(pointer: coarse)").matches) {
    document.addEventListener("selectionchange", () => {
      window.clearTimeout(touchSelectionTimer);
      touchSelectionTimer = window.setTimeout(showSelection, 180);
    });
  }
  workspace.addEventListener("click", (event) => {
    const mark = (event.target as Element).closest<HTMLElement>("[data-highlight]");
    if (!mark || !window.getSelection()?.isCollapsed) return;
    const highlight = annotations().find(({ id }) => id === mark.dataset.highlight);
    if (highlight) showPopup(rectOf(mark), [readingButton("Remove highlight", () => remove(highlight))]);
  });
  document.addEventListener("pointerdown", (event) => {
    if (!popup.hidden && !(event.target instanceof Element && (popup.contains(event.target) || event.target.closest("[data-highlight], .reading-note-pin")))) dismiss();
  });

  return {
    register, dismiss, clearPassageHighlights,
    reset() { dismiss(); blocks.clear(); evidence = undefined; },
    setEvidence(range: ReadingRange) {
      const updated = evidence ? [range, evidence] : [range];
      evidence = range;
      renderRanges(updated);
      return blocks.get(range.block)?.element.querySelector(".reading-mark-evidence");
    }
  };
}
