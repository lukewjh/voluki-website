import { headingLabel, optionLetter, readingLimitInstruction, readingTypes, type ReadingGroup, type ReadingItem } from "./reading";

export function readingElement<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function readingButton(label: string, onClick: () => void, className = "") {
  const button = readingElement("button", className, label);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

export function readingInstruction(group: ReadingGroup) {
  return readingTypes[group.type].instruction + (group.wordLimit ? ` ${readingLimitInstruction(group.wordLimit, Boolean(group.allowNumber))}` : "");
}

export function displayReadingAnswers(group: ReadingGroup, item: ReadingItem, answers: string[]) {
  if (item.options) return answers.map((answer) => `${answer}. ${item.options?.[answer.charCodeAt(0) - 65] ?? ""}`).join(" / ");
  if (group.headings) return answers.map((answer) => `${answer}. ${group.headings?.find((_, index) => headingLabel(index) === answer) ?? ""}`).join(" / ");
  return answers.join(" / ");
}

export function displayReadingOptions(group: ReadingGroup, item: ReadingItem) {
  if (item.options) return item.options.map((choice, index) => `${optionLetter(index)}. ${choice}`);
  return group.headings?.map((choice, index) => `${headingLabel(index)}. ${choice}`) ?? [];
}
