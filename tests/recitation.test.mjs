import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { build } from "esbuild";

const bundle = await build({
  stdin: { contents: 'export * from "./src/lib/recitationDiff"; export * from "./src/lib/recitationHistory";', resolveDir: process.cwd() },
  write: false, bundle: true, format: "esm", platform: "node"
});
const { compareRecitation, recitationParts, answerVersion, saveScore, readScores } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));

test("speech and typed equivalents align without altering the displayed answer", () => {
  const original = "I’m 21. I don't work full-time. It's my favourite job!";
  const report = compareRecitation(recitationParts(original), "i am twenty-one i do not work full time it is my favorite job");
  assert.equal(report.score, 100);
  assert.equal(report.reference.map(line => line.map(f => f.text).join("")).join(" "), original);
});

test("word alignment attributes missing, replaced and extra words to the right sentence", () => {
  const result = compareRecitation(["I work full-time.", "I also coach badminton.", "We meet after work."],
    "I work. I also teach badminton. We meet up after work.");
  assert.deepEqual(result.counts, { missing: 2, changed: 1, extra: 1 });
  assert.equal(result.weakest, 0);
  assert.equal(result.score, 67);
  assert.equal(result.reference[1].find(part => part.change)?.text, "coach");
  assert.equal(result.spoken.find(part => part.change === "changed")?.text, "teach");
  assert.equal(result.spoken.find(part => part.change === "extra")?.text, "up");
});

test("long answers keep paragraphs, empty and unbounded transcriptions are rejected", () => {
  assert.deepEqual(recitationParts("First. Still here.\n\nAnother paragraph."), ["First. Still here.", "Another paragraph."]);
  for (const input of [" ", "...", "hello ".repeat(2050)]) assert.throws(() => compareRecitation(["Hello."], input));
  assert.equal(compareRecitation(["Hello."], "hello hello hello").score, 0);
  const longAnswer = "word ".repeat(220);
  assert.equal(compareRecitation([longAnswer + "end"], longAnswer).score, 99);
});

test("all published answer variants match themselves", () => {
  for (const file of readdirSync("tiku-answer/2026-sep-dec").filter(f => f.endsWith(".json"))) {
    const topic = JSON.parse(readFileSync("tiku-answer/2026-sep-dec/" + file, "utf8"));
    for (const q of topic.sections.flatMap(section => section.questions)) {
      for (const answer of Object.values(q.answers).filter(Boolean)) {
        const parts = recitationParts(answer);
        assert.ok(parts.every(part => /[a-z]/i.test(part)), q.id);
        assert.equal(compareRecitation(parts, answer).score, 100, q.id);
      }
    }
  }
});

test("scores are versioned and storing them does not retain the reference or transcript", () => {
  const store = new Map();
  const existing = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value)
  } });
  try {
    const version = answerVersion("My original text.");
    saveScore("question", version, 92, "默写", 0);
    saveScore("question", version, 60, "背诵", 92);
    saveScore("question", answerVersion("Updated text."), 76, "背诵", 0);
    assert.deepEqual(readScores("question").map(s => [s.latest, s.best]), [[76, 76], [60, 92]]);
    assert.equal(readScores("other").length, 0);
    assert.doesNotMatch([...store.values()].join(""), /original|text/);
  } finally {
    if (existing) Object.defineProperty(globalThis, "localStorage", existing);
    else delete globalThis.localStorage;
  }
});
