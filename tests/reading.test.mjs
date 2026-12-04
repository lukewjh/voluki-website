import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

async function load(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, platform: "node", format: "esm",
    define: { "import.meta.env": "{}" }, logLevel: "silent" });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
}

const { POST } = await load("src/pages/api/ielts/reading.ts");
const { POST: reviewPost } = await load("src/pages/api/ielts/reading-review.ts");
const { readAiReply } = await load("src/lib/aiChatStream.ts");
const { readingReviewBlocks } = await load("src/lib/readingReviewFormat.ts");
const { fitsReadingLimit, paragraphLabel, readingWordCount, scoreReadingItem, splitReadingText } = await load("src/lib/reading.ts");
const { displayReadingAnswers, displayReadingOptions } = await load("src/lib/readingDom.ts");
const { applyReadingFormat } = await load("src/lib/readingFormatting.ts");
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
const send = (mode, extra = {}, aiLocals = locals) => POST({ locals: aiLocals,
  request: new Request("https://voluki.test/api/ielts/reading", { method: "POST", body: JSON.stringify({ mode, count: 8, paragraphs, ...extra }) })
});
const modelResponse = (content, finishReason = "stop") => Response.json({ choices: [{ finish_reason: finishReason,
  message: { content: typeof content === "string" ? content : JSON.stringify(content) } }] });

test("close reading sends only the context required for each task and streams the answer", async () => {
  const previous = [{ role: "user", content: "这里讲的是谁？" }, { role: "assistant", content: "图书馆的工作人员。" }];
  const cases = [
    [{ action: "grammar", paragraph: paragraphs[0], question: "The library lends a carpet cleaner.", paragraphs }, /requested English sentence/],
    [{ action: "extract", paragraph: paragraphs[0], history: previous }, /单词.*Chunk.*句型/],
    [{ action: "understand", paragraphs, index: 1 }, /how its sentences or ideas connect/],
    [{ action: "question", paragraph: paragraphs[0], question: "他们怎么安排？", history: previous }, /latest question directly/]
  ];
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    calls.push(JSON.parse(options.body));
    assert.equal(options.headers.Authorization, "Bearer reading-test-secret");
    return new Response('data: {"choices":[{"delta":{"content":"复盘"}}]}\n\ndata: [DONE]\n\n', { headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    for (const [input, instruction] of cases) {
      const response = await reviewPost({ locals, request: new Request("https://voluki.test/api/ielts/reading-review", { method: "POST", body: JSON.stringify(input) }) });
      assert.equal(response.status, 200);
      const { messages, stream } = calls.at(-1);
      assert.equal(stream, true);
      assert.match(messages[0].content, instruction);
      assert.deepEqual(JSON.parse(messages[1].content), input.action === "understand"
        ? { selected: "B", passage: paragraphs.map((text, index) => ({ label: paragraphLabel(index + 1), text })) }
        : { paragraph: paragraphs[0] });
      assert.deepEqual(messages.slice(2, -1), input.action === "question" ? previous : []);
      if (input.question) assert.equal(messages.at(-1).content, input.question);
      let answer = "";
      await readAiReply(response.body, (text) => { answer += text; });
      assert.equal(answer, "复盘");
    }
    const invalid = await reviewPost({ locals, request: new Request("https://voluki.test/api/ielts/reading-review", {
      method: "POST", body: JSON.stringify({ action: "understand", paragraphs, index: 50 })
    }) });
    assert.equal(invalid.status, 400);
    assert.equal(calls.length, cases.length);
  } finally { globalThis.fetch = original; }
});

test("the AI stream keeps split characters and surfaces an interrupted reply without discarding text", async () => {
  const bytes = new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"hidden","content":"句子"}}]}\r\n\r\ndata: {"choices":[{"finish_reason":"length"}]}\r\n\r\n');
  const body = new ReadableStream({ start(controller) {
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } });
  const chunks = [];
  await assert.rejects(readAiReply(body, (text) => chunks.push(text)), /截断/);
  assert.deepEqual(chunks, ["句子"]);
});

test("review presentation groups streamed headings, list items and ordinary text without a Markdown dependency", () => {
  assert.deepEqual(readingReviewBlocks("### 单词\r\n- **analyse**：分析\r\n- **frequency**：频率\r\n\r\n### Chunk\r\n1. `bring back` 归还\r\n### 句型\r\n沿用 `主语 + 动词`。"), [
    { kind: "heading", text: "单词" }, { kind: "list", ordered: false, items: ["**analyse**：分析", "**frequency**：频率"] },
    { kind: "heading", text: "Chunk" }, { kind: "list", ordered: true, items: ["`bring back` 归还"] },
    { kind: "heading", text: "句型" }, { kind: "paragraph", text: "沿用 `主语 + 动词`。" }
  ]);
  assert.deepEqual(readingReviewBlocks("**句子主干：**\n**主语：The study；谓语：analysed。 **\n---\n###"), [
    { kind: "heading", text: "句子主干" }, { kind: "paragraph", text: "**主语：The study；谓语：analysed。 **" }
  ]);
});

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

test("the 10-question option supports planning, group generation and a complete paper", async () => {
  const shortItems = [
    { ...sentence[0], prompt: "What cleaning equipment can members borrow?" },
    { ...sentence[1], prompt: "What did the collection start with?" }
  ];
  const shortGroup = { items: shortItems, wordLimit: 2, allowNumber: false };
  const paper = { groups: [{ type: "facts", items: facts },
    { type: "sentence", items: sentence, wordLimit: 2, allowNumber: false }, { type: "short", ...shortGroup }] };
  const plan = { groups: paper.groups.map(({ type, items }) => ({ type, count: items.length })) };
  const replies = [plan, shortGroup, paper, { groups: paper.groups.slice(0, 2) }];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const reply = replies.shift();
    if (reply === plan) assert.match(JSON.parse(options.body).messages[0].content, /2–3 groups totaling exactly 10 questions/);
    return modelResponse(reply);
  };
  try {
    assert.deepEqual(await (await send("plan", { count: 10 })).json(), plan);
    const group = await send("group", { count: 10, group: plan.groups[2] });
    assert.deepEqual((await group.json()).group.items, shortItems);
    assert.deepEqual(await (await send("direct", { count: 10 })).json(), paper);
    const wrongTotal = await send("direct", { count: 10 });
    assert.equal(wrongTotal.status, 502);
    assert.match((await wrongTotal.json()).error, /合计须为 10 题/);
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

test("matching headings shuffles all choices once and keeps the answers correct after restoring a session", async (t) => {
  const headings = ["Items and opening hours", "Checks and return places", "Training new participants", "The cost of replacement parts"];
  const items = [
    { paragraph: 1, answers: ["i"], explanation: "对应标题 i。", evidence: [cite(1, paragraphs[0])] },
    { paragraph: 2, answers: ["ii"], explanation: "The paragraph supports option II.", evidence: [cite(2, paragraphs[1])] }
  ];
  const randomValues = [0.99, 0, 0];
  const replies = [
    { headings, items },
    { groups: [{ type: "headings", headings, items }, { type: "facts", items: facts }, { type: "sentence", items: sentence.slice(0, 2), wordLimit: 2, allowNumber: false }] }
  ];
  t.mock.method(Math, "random", () => randomValues.shift() ?? 0.99);
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.match(JSON.parse(options.body).messages[0].content, /refer to headings by their wording only/);
    return modelResponse(replies.shift());
  });

  const groupResponse = await send("group", { group: { type: "headings", count: 2 } });
  assert.equal(groupResponse.status, 200);
  const { group } = await groupResponse.json();
  assert.deepEqual(displayReadingOptions(group, group.items[0]), [
    `i. ${headings[1]}`, `ii. ${headings[2]}`, `iii. ${headings[0]}`, `iv. ${headings[3]}`
  ]);
  assert.deepEqual(group.items.map(({ prompt }) => prompt), ["Paragraph A", "Paragraph B"]);
  assert.deepEqual(group.items.map(({ evidence }) => evidence), items.map(({ evidence }) => evidence));
  assert.deepEqual(group.items.map((item) => displayReadingAnswers(group, item, item.answers)), [`iii. ${headings[0]}`, `i. ${headings[1]}`]);
  assert.deepEqual(group.items.map(({ explanation }) => explanation), [`对应标题 “${headings[0]}”。`, `The paragraph supports option “${headings[1]}”.`]);

  const session = createReadingSession("matching-headings", "Reading", paragraphs, [group], 0, 1000);
  session.answers = { 1: "iii", 2: "i" };
  const saved = new Map();
  const storage = { getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  saveReadingSession(storage, "active", session);
  const restored = readReadingSession(storage, "active");
  assert.deepEqual(restored.groups, [group]);
  assert.equal(readingResults(restored).correct, 2);

  const directResponse = await send("direct");
  assert.equal(directResponse.status, 200);
  const { groups: [directGroup] } = await directResponse.json();
  assert.deepEqual(directGroup.items.map(({ answers }) => answers), [["iv"], ["ii"]]);
  assert.equal(directGroup.headings[3], headings[0]);
  assert.equal(directGroup.headings[1], headings[1]);
});

test("question generation retries a truncated MiniMax response and keeps the full 12-question plan", async () => {
  const miniMaxLocals = { runtime: { env: {
    DEEPSEEK_API_KEY: "minimax-test-secret", OPENAI_MODEL: "MiniMax-M3.1-Flash", AI_BASE_URL: "https://api.minimax.cn/v1"
  } } };
  const choiceItems = [
    ["What did the collection start with?", ["Sewing machines", "Electric drills", "Hand saws", "Toolboxes"], 1, "The collection started with three sewing machines."],
    ["What does the checklist help staff find?", ["Missing parts", "Loan fees", "Returned books", "Member addresses"], 2, "A written checklist helps show whether any parts are missing."],
    ["What makes a branch convenient for borrowers who work late?", ["A nearby bus stop", "A larger stockroom", "An online guide", "A repair shop"], 3, "Borrowers who work late prefer a branch near the bus stop"],
    ["What time periods did researchers suggest comparing?", ["Weekends and weekdays", "Morning and evening", "Summer and winter", "Before and after holidays"], 4, "comparing weekends with weekdays"]
  ].map(([prompt, options, paragraph, quote]) => ({ prompt, options, answers: ["A"], explanation: "原文直接给出了答案。", evidence: [cite(paragraph, quote)] }));
  const paper = { groups: [
    { type: "facts", items: facts },
    { type: "sentence", items: sentence, wordLimit: 2, allowNumber: false },
    { type: "choice", items: choiceItems }
  ] };
  const plan = { groups: paper.groups.map(({ type, items }) => ({ type, count: items.length })) };
  const original = globalThis.fetch;
  try {
    for (const [mode, extra, output, tokenBudgets, effort] of [
      ["plan", {}, plan, [2048, 4096], "low"],
      ["group", { group: plan.groups[0] }, { items: facts }, [6400, 12288], "medium"],
      ["direct", {}, paper, [12288, 16384], "medium"]
    ]) {
      const calls = [];
      globalThis.fetch = async (url, options) => {
        assert.equal(url, "https://api.minimax.cn/v1/chat/completions");
        const payload = JSON.parse(options.body);
        calls.push(payload);
        return calls.length === 1 ? modelResponse("", "length") : modelResponse(output);
      };
      const response = await send(mode, { count: 12, ...extra }, miniMaxLocals);
      const result = await response.json();
      assert.equal(response.status, 200, `${mode}: ${result.error}`);
      assert.deepEqual(calls.map(({ max_tokens }) => max_tokens), tokenBudgets);
      assert.ok(calls.every(({ reasoning_effort }) => reasoning_effort === effort));
      assert.deepEqual(calls[0].messages, calls[1].messages);
      if (mode === "group") assert.equal(result.group.items.length, 4);
      if (mode === "plan") assert.deepEqual(result, plan);
      if (mode === "direct") assert.equal(result.groups.reduce((total, { items }) => total + items.length, 0), 12);
    }
  } finally { globalThis.fetch = original; }
});

test("malformed output, response truncation and bad evidence get retryable messages without leaking the key", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => modelResponse({ groups: [{ type: "facts", count: 4 }, { type: "facts", count: 4 }] });
    assert.match((await (await send("plan")).json()).error, /不同的题型/);
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return modelResponse("{", "length");
    };
    const truncated = await send("direct");
    assert.equal(truncated.status, 502);
    assert.match((await truncated.json()).error, /自动重试后仍被截断.*分组出题/);
    assert.equal(calls, 2);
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

test("Reading generates questions and reviews evidence from a 5000-word, 80-paragraph passage", async () => {
  const quote = "The programme publishes its findings every spring.";
  const filler = "documentation ".repeat(62).trim();
  const fullPassage = [...paragraphs, ...Array(75).fill(filler), quote];
  const missingWords = 5000 - readingWordCount(fullPassage.join("\n\n"));
  fullPassage[79] += " documentation".repeat(missingWords);

  const factItems = [...facts.slice(0, 3), { ...facts[3], prompt: "Findings are released in spring.", evidence: [cite(80, quote)] }];
  const plan = { groups: [{ type: "facts", count: 4 }, { type: "sentence", count: 4 }] };
  const factGroup = { type: "facts", items: factItems };
  const paper = { groups: [factGroup, { type: "sentence", items: sentence, wordLimit: 2, allowNumber: false }] };
  const replies = [plan, factGroup, paper];
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls++;
    const { messages, stream } = JSON.parse(options.body);
    const context = JSON.parse(messages[1].content);
    if (stream) {
      assert.equal(context.selected, "CB");
      assert.deepEqual(context.passage.map(({ text }) => text), fullPassage);
      return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    }
    assert.deepEqual(context.paragraphs.map(({ text }) => text), fullPassage);
    assert.equal(context.paragraphs.at(-1).paragraph, 80);
    return modelResponse(replies.shift());
  };
  try {
    assert.deepEqual(await (await send("plan", { paragraphs: fullPassage })).json(), plan);
    assert.deepEqual(await (await send("group", { paragraphs: fullPassage, group: plan.groups[0] })).json(), { group: factGroup });
    assert.deepEqual(await (await send("direct", { paragraphs: fullPassage })).json(), paper);
    const review = await reviewPost({ locals, request: new Request("https://voluki.test/api/ielts/reading-review", {
      method: "POST", body: JSON.stringify({ action: "understand", paragraphs: fullPassage, index: 79 })
    }) });
    assert.equal(review.status, 200);
    await review.text();

    const tooManyWords = [fullPassage[0] + " documentation", ...fullPassage.slice(1)];
    const rejected = await send("plan", { paragraphs: tooManyWords });
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).error, /150–5000/);
    const [firstWord, ...remainingWords] = fullPassage[0].split(" ");
    const tooManyParagraphs = [firstWord, remainingWords.join(" "), ...fullPassage.slice(1)];
    assert.equal((await send("plan", { paragraphs: tooManyParagraphs })).status, 400);
    assert.equal(calls, 4);
  } finally { globalThis.fetch = original; }
});

test("AI formatting sends numbered chunks to the configured provider and changes only line breaks", async () => {
  const source = "  The café\r\n  opens at nine.  It still lends tools.\r\n\r\nA member said, “It's useful!” The next trial runs in May.\t";
  const custom = { apiKey: "format-test-secret", model: "MiniMax-M3.1-Flash", baseUrl: "https://api.minimax.cn/v1" };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, `${custom.baseUrl}/chat/completions`);
    assert.equal(options.headers.Authorization, `Bearer ${custom.apiKey}`);
    const payload = JSON.parse(options.body);
    assert.equal(payload.model, custom.model);
    assert.equal(payload.reasoning_effort, "low");
    assert.equal(payload.max_tokens, 4096);
    const { chunks } = JSON.parse(payload.messages[1].content);
    assert.deepEqual(chunks, [
      { id: 1, text: "The café", originalBreak: "line" },
      { id: 2, text: "opens at nine." },
      { id: 3, text: "It still lends tools.", originalBreak: "paragraph" },
      { id: 4, text: "A member said, “It's useful!”" },
      { id: 5, text: "The next trial runs in May." }
    ]);
    return modelResponse({ breakAfter: [3], text: "Replacement text must be ignored." });
  };
  try {
    const response = await POST({ locals, request: new Request("https://voluki.test/api/ielts/reading", {
      method: "POST", headers: { "x-voluki-ai-settings": encodeURIComponent(JSON.stringify(custom)) },
      body: JSON.stringify({ mode: "format", text: source })
    }) });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result, { breakAfter: [3] });
    assert.equal(applyReadingFormat(source, result), "  The café opens at nine.  It still lends tools.\n\nA member said, “It's useful!” The next trial runs in May.\t");
    assert.equal(applyReadingFormat("He left. She stayed.", { breakAfter: [1] }), "He left.\n\nShe stayed.");
  } finally { globalThis.fetch = original; }
});

test("AI formatting can repair excess paragraphs but rejects invalid or excessive split positions", async () => {
  const source = Array(85).fill("A pasted line").join("\n\n");
  const original = globalThis.fetch;
  try {
    for (const breakAfter of [[0], [85], [1, 1], [3, 2], [1.5], ["2"], Array.from({ length: 80 }, (_, i) => i + 1)]) {
      globalThis.fetch = async () => modelResponse({ breakAfter });
      assert.equal((await send("format", { text: source })).status, 502);
      assert.throws(() => applyReadingFormat(source, { breakAfter }), /分段位置无效/);
    }
    globalThis.fetch = async () => modelResponse({ breakAfter: [27, 56] });
    const response = await send("format", { text: source });
    assert.equal(response.status, 200);
    assert.equal(splitReadingText(applyReadingFormat(source, await response.json())).length, 3);
    assert.equal((await send("format", { text: "  " })).status, 400);
    assert.equal((await send("format", { text: "x".repeat(80000) })).status, 200);
    assert.equal((await send("format", { text: "x".repeat(80001) })).status, 400);
  } finally { globalThis.fetch = original; }
});

test("IELTS formatting coalesces sentence-by-sentence web fragments without changing words", async () => {
  const source = Array.from({ length: 32 }, (_, i) =>
    `At site ${i + 1}, the library records each loan and asks borrowers to explain which tools they used for repairs.`).join("\n");
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const { messages } = JSON.parse(options.body);
    assert.match(messages[0].content, /IELTS Academic Reading/);
    assert.match(messages[0].content, /one distinct main idea/);
    const { chunks } = JSON.parse(messages[1].content);
    return modelResponse({ breakAfter: chunks.slice(0, -1).map(({ id }) => id) });
  };
  try {
    const response = await send("format", { text: source });
    assert.equal(response.status, 200);
    const formatted = applyReadingFormat(source, await response.json());
    const sections = splitReadingText(formatted);
    assert.ok(sections.length > 1 && sections.length <= Math.ceil(readingWordCount(source) / 80));
    assert.ok(sections.every((section, index) => readingWordCount(section) >= (index === 0 || index === sections.length - 1 ? 35 : 50)));
    assert.equal(formatted.replace(/\s+/g, " "), source.replace(/\s+/g, " "));
  } finally { globalThis.fetch = original; }
});

test("IELTS formatting retains substantive sections and joins a proposed break inside a wrapped sentence", async () => {
  const opening = `${paragraphs[0]} Those original loans established a service that soon reached several neighbouring districts.`;
  const body = `${paragraphs[1]} ${paragraphs[2].replace("bus stop so that", "bus stop\nso that")}`;
  const conclusion = paragraphs[3];
  const source = [opening, body, conclusion].join("\n\n");
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const { messages } = JSON.parse(options.body);
    const { chunks } = JSON.parse(messages[1].content);
    return modelResponse({ breakAfter: chunks.filter(({ originalBreak }) => originalBreak).map(({ id }) => id) });
  };
  try {
    const response = await send("format", { text: source });
    assert.equal(response.status, 200);
    assert.equal(applyReadingFormat(source, await response.json()), [opening, body.replace("\n", " "), conclusion].join("\n\n"));
  } finally { globalThis.fetch = original; }
});

test("AI formatting retries a truncated answer once with a larger budget", async () => {
  const source = "The library lends tools. Volunteers organize events.";
  const original = globalThis.fetch;
  const budgets = [];
  try {
    globalThis.fetch = async (_url, options) => {
      budgets.push(JSON.parse(options.body).max_tokens);
      return budgets.length === 1 ? modelResponse("", "length") : modelResponse({ breakAfter: [1] });
    };
    const recovered = await send("format", { text: source });
    assert.equal(recovered.status, 200);
    assert.deepEqual(await recovered.json(), { breakAfter: [1] });
    assert.deepEqual(budgets, [4096, 8192]);

    budgets.length = 0;
    globalThis.fetch = async (_url, options) => {
      budgets.push(JSON.parse(options.body).max_tokens);
      return modelResponse('{"breakAfter":[1', "length");
    };
    const truncated = await send("format", { text: source });
    assert.equal(truncated.status, 502);
    assert.deepEqual(budgets, [4096, 8192]);
    const result = await truncated.json();
    assert.match(result.error, /自动重试后仍被截断/);
    assert.equal(result.breakAfter, undefined);
  } finally { globalThis.fetch = original; }
});

test("session restores answers, annotations, timer and pane settings while scoring precisely", () => {
  const alternate = { ...sentence[0], answers: ["carpet cleaner"] };
  const paper = [{ type: "sentence", items: [alternate], wordLimit: 2, allowNumber: false },
    { type: "multiple", items: [{ ...facts[0], answers: ["A", "C"] }] }];
  const session = createReadingSession("reading-round", "Reading", paragraphs, paper, 12, 1000, "A closer look at libraries of things");
  Object.assign(session, { answers: { 1: " CARPET   CLEANER ", 2: ["C", "A"] }, flagged: [2], width: 62, focused: true,
    annotations: [{ id: "note", type: "note", ranges: [{ block: "paragraph-1", start: 0, end: 3 }], note: "The article’s opening." }] });
  const saved = new Map();
  const storage = { getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  saveReadingSession(storage, "active", session);
  const restored = readReadingSession(storage, "active");
  assert.deepEqual(restored, session);
  const { subtitle, ...legacySession } = session;
  assert.equal(subtitle, "A closer look at libraries of things");
  saveReadingSession(storage, "legacy", legacySession);
  assert.deepEqual(readReadingSession(storage, "legacy"), legacySession);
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
