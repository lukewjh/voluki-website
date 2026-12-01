import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

async function load(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, platform: "node", format: "esm",
    define: { "import.meta.env": "{}" }, logLevel: "silent" });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
}

const { POST } = await load("src/pages/api/ielts/reading.ts");
const { fitsReadingLimit, paragraphLabel, scoreReadingItem, splitReadingText } = await load("src/lib/reading.ts");
const { createReadingSession, readingResults, readingTiming, readReadingSession, saveReadingSession } = await load("src/lib/readingSession.ts");
const paragraphs = [
  "The library lends a carpet cleaner. Each member may borrow a tool for two days. The workshop opens at 10 a.m. The collection started with three sewing machines.",
  "The library lends camping gear. A staff member tests every electrical item before it goes back on the shelf. A written checklist helps show whether any parts are missing. Some items can be returned to another branch.",
  "Borrowers who work late prefer a branch near the bus stop so that they can carry smaller objects home. Bulky equipment is sometimes difficult to move. Many households use the paper guide to find tools that are suitable for small repairs.",
  "The organisers recorded only requests that could be filled in the first three months. The report notes that members travelled farther to collect specialised equipment. It suggests tracking the number of items people would otherwise have purchased to estimate the savings. Researchers also suggested comparing weekends with weekdays to understand how opening hours affect demand."
];
const cite = (paragraph, quote) => ({ paragraph, quote });
const facts = ["True", "False", "Not Given", "True"].map((answer, index) => ({
  prompt: ["A cleaner can be borrowed.", "Loans are limited to one day.", "Members pay an annual fee.", "Camping equipment is available."][index],
  answers: [answer], explanation: "解析：根据原文对照题干。",
  evidence: [[cite(1, "The library lends a carpet cleaner.")], [cite(1, "Each member may borrow a tool for two days.")], [], [cite(2, "The library lends camping gear.")]][index]
}));
const sentence = [
  ["The library lends a [[blank]].", "carpet cleaner", 1], ["The library started with three [[blank]].", "sewing machines", 1],
  ["A written [[blank]] helps staff find missing parts.", "checklist", 2], ["Some items may be returned to another [[blank]].", "branch", 2]
].map(([prompt, answer, paragraph]) => ({ prompt, answers: [answer], explanation: "此处填写原文给出的名词。", evidence: [cite(paragraph, paragraphs[paragraph - 1])] }));
const locals = { runtime: { env: { DEEPSEEK_API_KEY: "reading-test-secret", OPENAI_MODEL: "test-model", AI_BASE_URL: "https://api.deepseek.com" } } };
const send = (mode, extra = {}) => POST({ locals,
  request: new Request("https://voluki.test/api/ielts/reading", { method: "POST", body: JSON.stringify({ mode, count: 8, paragraphs, ...extra }) })
});
const modelResponse = (content, finishReason = "stop") => Response.json({ choices: [{ finish_reason: finishReason,
  message: { content: typeof content === "string" ? content : JSON.stringify(content) } }] });

test("mock AI validates plan, an independent group retry and a complete paper", async () => {
  const plan = [{ type: "facts", count: 4 }, { type: "sentence", count: 4 }];
  const sentenceGroup = { items: sentence, wordLimit: 2, allowNumber: false };
  const paper = { groups: [{ type: "facts", items: facts }, { type: "sentence", ...sentenceGroup }] };
  const responses = [modelResponse({ groups: plan }), modelResponse({ items: facts }),
    modelResponse({ ...sentenceGroup, items: [{ ...sentence[0], evidence: [cite(1, "A quote that does not exist")] }, ...sentence.slice(1)] }),
    modelResponse(sentenceGroup), modelResponse(paper)];
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer reading-test-secret");
    const payload = JSON.parse(options.body);
    assert.equal(payload.response_format.type, "json_object");
    assert.equal(payload.messages[1].role, "user");
    calls.push(payload);
    return responses.shift();
  };
  try {
    assert.deepEqual(await (await send("plan")).json(), { groups: plan });
    assert.equal((await send("group", { group: plan[0] })).status, 200);
    const request = { group: plan[1], existingPrompts: facts.map(({ prompt }) => prompt) };
    const failed = await send("group", request);
    assert.equal(failed.status, 502);
    assert.match((await failed.json()).error, /Sentence completion.*第 1 题.*段落 A/);
    assert.deepEqual((await (await send("group", request)).json()).group.items, sentence);
    const direct = await send("direct");
    assert.equal(direct.status, 200);
    assert.equal(direct.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await direct.json(), paper);
    assert.match(calls[2].messages[0].content, /exactly 4 sentence questions/);
    assert.deepEqual(JSON.parse(calls[2].messages[1].content).existingPrompts, request.existingPrompts);
    assert.equal(calls.length, 5);
  } finally { globalThis.fetch = original; }
});

test("matching derives letters from unique quotes and validates remaining question types", async () => {
  const item = (prompt, answers, options) => ({ prompt, answers, options, explanation: "原文支持这个答案。",
    evidence: [cite(1, "The library lends a carpet cleaner.")] });
  const headingItem = (paragraph, answer) => ({ paragraph, answers: [answer], explanation: "这段解释了原因。", evidence: [cite(paragraph, paragraphs[paragraph - 1])] });
  const information = [{ prompt: "A time when members can visit a workshop", matchQuote: "The workshop opens at 10 a.m.", explanation: "说明开放时间。" },
    { prompt: "A record used to look for missing parts", matchQuote: "A written checklist helps show whether any parts are missing.", explanation: "说明清单用途。" }];
  const cases = [
    ["information", { items: information }],
    ["choice", { items: [item("Which device is cited?", ["A"], ["Cleaner", "Oven", "Drill", "Hose"]), item("Which other item could be listed?", ["A"], ["Gear", "Oven", "Drill", "Hose"])] }],
    ["multiple", { items: [item("Which items are described?", ["A", "C"], ["Cleaner", "Oven", "Tools", "Hose", "Lawn mower"]), item("What can borrowers find?", ["A", "C", "E"], ["Gear", "Oven", "Tools", "Hose", "Cleaners"])] }],
    ["views", { items: [item("The writer supports lending cleaners.", ["Yes"]), item("The writer rejects lending tools.", ["No"])] }],
    ["headings", { headings: ["Items and opening hours", "Checks and return places", "Training new participants"], items: [headingItem(1, "i"), headingItem(2, "ii")] }],
    ["summary", { wordLimit: 2, allowNumber: false, items: sentence.slice(0, 2) }],
    ["short", { wordLimit: 2, allowNumber: false, items: [
      { ...sentence[0], prompt: "Which cleaning machine is offered?" }, { ...sentence[1], prompt: "What did the library start with?" }
    ] }]
  ];
  const original = globalThis.fetch;
  try {
    for (const [type, value] of cases) {
      globalThis.fetch = async () => modelResponse(value);
      const response = await send("group", { group: { type, count: 2 } });
      const result = await response.json();
      assert.equal(response.status, 200, `${type}: ${result.error}`);
      if (type === "information") assert.deepEqual(result.group.items.map(({ answers }) => answers), [["A"], ["B"]]);
      if (type === "headings") assert.equal(result.group.items[1].prompt, "Paragraph B");
    }
    globalThis.fetch = async () => modelResponse({ items: [{ ...information[0], matchQuote: "The library lends" }, information[1]] });
    const ambiguous = await send("group", { group: { type: "information", count: 2 } });
    assert.match((await ambiguous.json()).error, /多个段落/);
    assert.equal(paragraphLabel(27), "AA");
  } finally { globalThis.fetch = original; }
});

test("malformed output, response truncation and bad evidence get retryable messages without leaking the key", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => modelResponse({ groups: [{ type: "facts", count: 4 }, { type: "facts", count: 4 }] });
    assert.match((await (await send("plan")).json()).error, /不同的题型/);
    globalThis.fetch = async () => modelResponse("{", "length");
    assert.match((await (await send("direct")).json()).error, /截断/);
    globalThis.fetch = async () => new Response("reading-test-secret", { status: 401 });
    const rejected = await send("direct");
    assert.equal(rejected.status, 502);
    const error = (await rejected.json()).error;
    assert.match(error, /鉴权失败/);
    assert.doesNotMatch(error, /reading-test-secret/);
    globalThis.fetch = async () => modelResponse({ items: [{ ...sentence[0], answers: ["clean"] }, sentence[1]], wordLimit: 2, allowNumber: false });
    assert.match((await (await send("group", { group: { type: "sentence", count: 2 } })).json()).error, /答案未出现在引用/);
    assert.equal((await send("plan", { paragraphs: ["Too short."] })).status, 400);
  } finally { globalThis.fetch = original; }
});

test("the Reading API accepts 2000 words and rejects 2001 before calling AI", async () => {
  const fullPassage = [Array(2000).fill("documentation").join(" ")];
  const tooLong = [fullPassage[0] + " documentation"];
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return modelResponse({ groups: [{ type: "facts", count: 4 }, { type: "sentence", count: 4 }] });
  };
  try {
    assert.equal((await send("plan", { paragraphs: fullPassage })).status, 200);
    const rejected = await send("plan", { paragraphs: tooLong });
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).error, /150–2000/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test("session restores answers, annotations, timer and pane settings while scoring precisely", () => {
  const alternate = { ...sentence[0], answers: ["carpet cleaner"] };
  const paper = [{ type: "sentence", items: [alternate], wordLimit: 2, allowNumber: false },
    { type: "multiple", items: [{ ...facts[0], answers: ["A", "C"] }] }];
  const session = createReadingSession("reading-round", "Reading", paragraphs, paper, 12, 1000);
  Object.assign(session, { answers: { 1: " CARPET   CLEANER ", 2: ["C", "A"] }, flagged: [2], width: 62, focused: true,
    annotations: [{ id: "note", type: "note", ranges: [{ block: "paragraph-1", start: 0, end: 3 }], note: "The article’s opening." }] });
  const saved = new Map();
  const storage = { getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  saveReadingSession(storage, "active", session);
  const restored = readReadingSession(storage, "active");
  assert.deepEqual(restored, session);
  assert.deepEqual(readingResults(restored), { total: 2, unanswered: 0, correct: 2 });
  assert.equal(readingTiming(restored, 61_000).remaining, 660);
  assert.equal(readingTiming(restored, 721_000).expired, true);
  assert.equal(readingTiming({ ...restored, submittedAt: 721_000 }, 900_000).elapsed, 720);
  assert.equal(readingTiming({ ...restored, minutes: 0 }, 61_000).elapsed, 60);
  assert.equal(scoreReadingItem(paper[1], paper[1].items[0], ["A"]), false);
  assert.equal(scoreReadingItem(paper[1], paper[1].items[0], ["A", "A"]), false);
  assert.equal(fitsReadingLimit("12 small tools", 2, true), true);
  assert.equal(fitsReadingLimit("12 small tools", 2, false), false);
  assert.deepEqual(splitReadingText(" Testing\r\n text\r\n\r\n Second paragraph."), ["Testing text", "Second paragraph."]);
});
