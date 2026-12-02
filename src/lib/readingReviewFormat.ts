import { readingElement } from "./readingDom";

type ReviewBlock =
  | { kind: "heading" | "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] };

export function readingReviewBlocks(answer: string): ReviewBlock[] {
  const blocks: ReviewBlock[] = [];
  for (const line of answer.split(/\r?\n/)) {
    const text = line.trim();
    if (!text || /^(?:#{1,6}|[-*_]{3,}|```[a-z]*)$/i.test(text)) continue;
    const heading = text.match(/^#{1,6}\s+(.+)$/) ?? text.match(/^\*\*([^*：:]{1,20})[:：]?\*\*\s*[:：]?$/);
    if (heading) {
      blocks.push({ kind: "heading", text: heading[1] });
      continue;
    }
    const item = text.match(/^([-*+]|\d{1,3}[.)])\s+(.+)$/);
    if (item) {
      const ordered = /^\d/.test(item[1]);
      const last = blocks.at(-1);
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[2]);
      else blocks.push({ kind: "list", ordered, items: [item[2]] });
    } else {
      blocks.push({ kind: "paragraph", text });
    }
  }
  return blocks;
}

function appendInline(element: HTMLElement, text: string) {
  const tokens = /\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`|(?<!\*)\*([^*]+)\*(?!\*)/g;
  let start = 0;
  for (const match of text.matchAll(tokens)) {
    element.append(text.slice(start, match.index));
    element.append(readingElement(match[3] ? "code" : match[4] ? "em" : "strong", "", (match[1] ?? match[2] ?? match[3] ?? match[4]).trim()));
    start = match.index + match[0].length;
  }
  // When a stream is mid-token, show the words without the unfinished marker.
  element.append(text.slice(start).replace(/\*\*|__|`/g, ""));
}

export function renderReadingReviewAnswer(reply: HTMLElement, answer: string) {
  const content = document.createDocumentFragment();
  let section: HTMLElement | undefined;
  for (const block of readingReviewBlocks(answer)) {
    if (block.kind === "heading") {
      section = readingElement("section", "reading-close-reading-result");
      const heading = readingElement("h4");
      appendInline(heading, block.text);
      section.append(heading);
      content.append(section);
      continue;
    }
    const target = section ?? content;
    if (block.kind === "list") {
      const list = readingElement(block.ordered ? "ol" : "ul");
      for (const text of block.items) {
        const item = readingElement("li");
        appendInline(item, text);
        list.append(item);
      }
      target.append(list);
    } else {
      const paragraph = readingElement("p");
      appendInline(paragraph, block.text);
      target.append(paragraph);
    }
  }
  reply.replaceChildren(content);
}
