import { paragraphLabel } from "./reading";
import { readingButton } from "./readingDom";
import { setupReadingReviewChat } from "./readingReviewChat";
import type { ReadingSession } from "./readingSession";

export function setupCloseReading(practice: HTMLElement, persist: () => void) {
  const trigger = practice.querySelector<HTMLButtonElement>("[data-close-reading-open]")!;
  const dialog = practice.querySelector<HTMLDialogElement>("[data-close-reading-window]")!;
  const bar = dialog.querySelector<HTMLElement>("[data-close-reading-drag]")!;
  const close = dialog.querySelector<HTMLButtonElement>("[data-close-reading-close]")!;
  const tabs = dialog.querySelector<HTMLElement>("[data-close-reading-tabs]")!;
  const section = dialog.querySelector<HTMLElement>("[data-close-reading-section]")!;
  const label = dialog.querySelector<HTMLElement>("[data-close-reading-label]")!;
  const passage = dialog.querySelector<HTMLElement>("[data-close-reading-passage]")!;
  let session: ReadingSession | undefined;
  const chat = setupReadingReviewChat(dialog, section, () => session, persist);
  let buttons: HTMLButtonElement[] = [];
  let drag: { pointerId: number; startX: number; startY: number; bounds: DOMRect } | undefined;
  const compactLayout = window.matchMedia("(max-width: 640px)");
  const viewport = window.visualViewport;

  function fitMobileViewport() {
    if (!dialog.open || !compactLayout.matches || !viewport) return;
    dialog.style.setProperty("--reading-dialog-visible-height", `${viewport.height}px`);
    dialog.style.setProperty("--reading-dialog-keyboard-offset", `${Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)}px`);
  }

  function stopDrag(pointerId: number) {
    if (drag?.pointerId !== pointerId) return;
    drag = undefined;
    bar.classList.remove("is-dragging");
    if (bar.hasPointerCapture(pointerId)) bar.releasePointerCapture(pointerId);
  }

  bar.addEventListener("pointerdown", (event) => {
    if (compactLayout.matches || drag || event.button !== 0 || (event.target instanceof Element && event.target.closest("button"))) return;
    const bounds = dialog.getBoundingClientRect();
    drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, bounds };
    dialog.style.width = `${bounds.width}px`;
    dialog.style.height = `${bounds.height}px`;
    bar.classList.add("is-dragging");
    bar.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  bar.addEventListener("pointermove", (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const { bounds, startX, startY } = drag;
    const { clientWidth, clientHeight } = document.documentElement;
    const left = Math.max(8, Math.min(bounds.left + event.clientX - startX, clientWidth - bounds.width - 16));
    const top = Math.max(8, Math.min(bounds.top + event.clientY - startY, clientHeight - bounds.height - 16));
    dialog.style.setProperty("--reading-dialog-drag-left", `${left}px`);
    dialog.style.setProperty("--reading-dialog-drag-top", `${top}px`);
  });
  bar.addEventListener("lostpointercapture", (event) => stopDrag(event.pointerId));

  function showParagraph(index: number) {
    if (!session || index < 0 || index >= session.paragraphs.length) return;
    const state = session.closeReading ??= { paragraph: 0, drafts: {} };
    state.paragraph = index;
    label.textContent = `${paragraphLabel(index + 1)} 段原文`;
    passage.textContent = session.paragraphs[index];
    buttons.forEach((button, position) => {
      button.tabIndex = position === index ? 0 : -1;
      button.setAttribute("aria-selected", String(position === index));
    });
    section.setAttribute("aria-labelledby", buttons[index].id);
    chat.render();
    section.scrollTop = 0;
  }

  function selectParagraph(index: number) {
    if (session?.closeReading?.paragraph !== index) {
      showParagraph(index);
      persist();
    }
    buttons[index].focus();
  }

  function dismiss(restoreFocus = true) {
    if (!dialog.open) return false;
    if (drag) stopDrag(drag.pointerId);
    dialog.close();
    trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) trigger.focus({ preventScroll: true });
    return true;
  }

  trigger.addEventListener("click", () => {
    if (!session || session.submittedAt === null || !session.paragraphs.length) return;
    if (!buttons.length) {
      buttons = session.paragraphs.map((_, index) => {
        const label = paragraphLabel(index + 1);
        const button = readingButton(label, () => selectParagraph(index));
        button.id = `reading-close-reading-tab-${index + 1}`;
        button.setAttribute("role", "tab");
        button.setAttribute("aria-label", `${label} 段`);
        button.setAttribute("aria-controls", section.id);
        return button;
      });
      tabs.replaceChildren(...buttons);
    }
    const selected = session.closeReading?.paragraph ?? 0;
    const index = Number.isInteger(selected) && selected >= 0 && selected < buttons.length ? selected : 0;
    showParagraph(index);
    if (!dialog.open) dialog.show();
    fitMobileViewport();
    trigger.setAttribute("aria-expanded", "true");
    buttons[index].focus();
  });
  close.addEventListener("click", () => dismiss());
  viewport?.addEventListener("resize", fitMobileViewport);
  viewport?.addEventListener("scroll", fitMobileViewport);
  tabs.addEventListener("keydown", (event) => {
    const index = buttons.findIndex((button) => button === event.target);
    if (index < 0) return;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index - 1 + buttons.length) % buttons.length; break;
      case "ArrowRight": next = (index + 1) % buttons.length; break;
      case "Home": next = 0; break;
      case "End": next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    selectParagraph(next);
  });

  return {
    setSession(next: ReadingSession) {
      if (next.id !== session?.id) {
        chat.cancel();
        dismiss(false);
        buttons = [];
        tabs.replaceChildren();
      }
      session = next;
    },
    dismiss
  };
}
