import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

// Use the same bundled error class for the fetch client and the retry policy.
const bundle = await build({
  stdin: { contents: `
    export * from "./src/lib/rioPrefetch";
    export * from "./src/lib/rioQuiz";
    export { readChunkCard } from "./src/lib/rioChunk";
    export { POST } from "./src/pages/api/rio/generate-quiz";
  `, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm", define: { "import.meta.env": "{}" }
});
const { createRioPrefetch, loadQuiz, quizKey, loadChunkExample, rememberChunk, readChunkCard, POST } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
globalThis.sessionStorage = { getItem: () => null };
const flush = () => new Promise(resolve => setImmediate(resolve));
const word = { type: "vocabulary", id: 1, text: "run" };
const phrase = { type: "chunk", id: 2, text: "catch up" };
const pattern = { type: "sentence_pattern", id: 3, text: "If ..., ..." };
const patternCard = {
  formula: "If [condition], [result].",
  usage_tag: "表达条件和结果。",
  grammar_tip: "条件从句在前时，用逗号隔开主句。",
  examples: [
    { en: "If it rains, we'll stay in.", zh: "要是下雨，我们就待在家里。", highlight: "If", note: "it rains 是条件，we'll stay in 是结果。" },
    { en: "If you're free, call me.", zh: "你要是有空就给我打电话。", highlight: "If", note: "you're free 是条件，call me 是请求。" },
    { en: "If I miss the bus, I'll walk.", zh: "如果没赶上公交车，我就走过去。", highlight: "If", note: "I miss the bus 是条件，I'll walk 是打算。" }
  ]
};
const example = { example: "Let's **catch up** soon.", translation: "我们找时间聊聊。" };
const chunkCard = {
  chunk: phrase.text,
  forms: [
    { expression: "catch up", note: "叙旧" },
    { expression: "catch up on sth", note: "补做积压的事情" }
  ],
  examples: [
    { ...example, formIndex: 0 },
    { example: "I need to **catch up on** my emails.", translation: "我得处理积压的邮件。", formIndex: 1 },
    { example: "Can I **catch up on** sleep this weekend?", translation: "我周末能补觉吗？", formIndex: 1 }
  ],
  alternatives: [{ expression: "meet up", note: "见面" }, { expression: "chat", note: "聊天" }]
};

test("chunk quizzes require three distinct bilingual sentences covering every form", () => {
  assert.deepEqual(readChunkCard(chunkCard), chunkCard);
  const [a, b, c] = chunkCard.examples;
  for (const examples of [
    [a, b], [a, b, c, a], [a, b, null],
    [a, b, { ...c, formIndex: 2 }], [a, b, { ...c, formIndex: "1" }],
    [a, { ...b, formIndex: 0 }, { ...c, formIndex: 0 }],
    [a, b, { ...c, translation: " " }],
    [a, b, { ...c, translation: "我得处理积压的邮件！" }],
    [a, b, { ...c, example: "I NEED TO catch up on my 10 emails!" }]
  ]) assert.equal(readChunkCard({ ...chunkCard, examples }), null);
  assert.equal(readChunkCard({ ...chunkCard, forms: [null, ...chunkCard.forms] }), null);
  assert.ok(readChunkCard({ ...chunkCard, forms: chunkCard.forms.slice(0, 1),
    examples: chunkCard.examples.map(item => ({ ...item, formIndex: 0 })) }));
});

test("the quiz route rejects missing examples and keeps dictation to one sentence", async t => {
  let reply = chunkCard;
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
  const generate = chunkMode => POST({
    request: new Request("https://voluki.test/api/rio/generate-quiz", {
      method: "POST", body: JSON.stringify({ material: phrase, chunkMode })
    }),
    locals: { runtime: { env: { DEEPSEEK_API_KEY: "test" } } }
  });
  assert.deepEqual(await (await generate()).json(), chunkCard);
  assert.match(JSON.parse(upstream.mock.calls[0].arguments[1].body).messages[0].content, /Exactly 3/);
  reply = example;
  assert.equal((await generate()).status, 502);
  assert.deepEqual(await (await generate("dictation")).json(), example);
});

test("pattern cards require three distinct annotated examples and no writing prompt", async t => {
  let reply = patternCard;
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
  const generate = () => POST({
    request: new Request("https://voluki.test/api/rio/generate-quiz", {
      method: "POST", body: JSON.stringify({ material: pattern })
    }),
    locals: { runtime: { env: { DEEPSEEK_API_KEY: "test" } } }
  });
  assert.deepEqual(await (await generate()).json(), { raw_input: pattern.text, ...patternCard });
  const prompt = JSON.parse(upstream.mock.calls[0].arguments[1].body).messages[0].content;
  assert.match(prompt, /Exactly 3/);
  assert.doesNotMatch(prompt, /quick_prompt/);
  const [a, b, c] = patternCard.examples;
  for (const examples of [
    [a, b], [a, b, c, a], [a, b, null], [a, b, { ...c, note: " " }],
    [a, b, { ...c, highlight: "unless" }], [a, b, { ...c, zh: a.zh }],
    [a, b, { ...c, en: b.en + "!" }]
  ]) {
    reply = { ...patternCard, examples };
    assert.equal((await generate()).status, 502);
  }
});

test("only one request is prepared, and a ready result is consumed once", async () => {
  const next = createRioPrefetch();
  let calls = 0;
  const load = async () => ++calls;
  next.start("B", load);
  next.start("B", load);
  await flush();
  assert.equal(await next.take("B").promise, 1);
  assert.equal(next.take("B"), undefined);
  assert.equal(calls, 1);
});

test("switching mid-request keeps the request alive and makes failures manual", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const next = createRioPrefetch();
  const pending = Promise.withResolvers();
  let calls = 0;
  next.start("B", () => { calls++; return pending.promise; });
  const active = next.take("B");
  assert.equal(active.controller.signal.aborted, false);
  assert.equal(active.promise, pending.promise);
  pending.reject(new Error("offline"));
  await assert.rejects(active.promise, /offline/);
  t.mock.timers.tick(60_000);
  assert.equal(calls, 1);
});

test("background retries stop after 1, 3 and 6 seconds and preserve the last error", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const next = createRioPrefetch();
  let calls = 0;
  next.start("B", async () => { throw new Error(`attempt ${++calls}`); });
  for (const delay of [1000, 3000, 6000]) {
    await flush();
    const before = calls;
    t.mock.timers.tick(delay - 1);
    assert.equal(calls, before);
    t.mock.timers.tick(1);
    assert.equal(calls, before + 1);
  }
  await flush();
  t.mock.timers.tick(60_000);
  await assert.rejects(next.take("B").promise, /attempt 4/);
  assert.equal(calls, 4);
});

test("switching or closing during backoff cancels the upcoming retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const next = createRioPrefetch();
  let calls = 0;
  const load = async () => { calls++; throw new Error("failed"); };
  next.start("B", load);
  await flush();
  await assert.rejects(next.take("B").promise, /failed/);
  next.start("C", load);
  await flush();
  next.clear();
  t.mock.timers.tick(30_000);
  assert.equal(calls, 2);
  assert.equal(next.take("C"), undefined);
});

test("changing style, replacing the entry or closing aborts stale requests", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const next = createRioPrefetch();
  const signals = [];
  const load = signal => {
    signals.push(signal);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("stale"))));
  };
  next.start(quizKey(word, "spoken"), load);
  assert.equal(next.take(quizKey(word, "academic")), undefined);
  next.start("B", load);
  next.start("C", load);
  next.clear();
  await flush();
  t.mock.timers.tick(10_000);
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true, true]);
});

test("invalid sentence examples retry before use and only studied cards are retained", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const next = createRioPrefetch();
  let calls = 0;
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json(++calls === 1 ? { ...example, example: "x".repeat(501) } : example));
  next.start("B", signal => loadChunkExample(phrase, signal));
  await flush();
  t.mock.timers.tick(1000);
  const sentence = await next.take("B").promise;
  assert.equal(sentence.example, "Let's catch up soon.");
  assert.equal(JSON.parse(fetch.mock.calls[0].arguments[1].body).chunkMode, "dictation");
  assert.equal(calls, 2);
  const signal = new AbortController().signal;
  await loadChunkExample(phrase, signal);
  assert.equal(calls, 3);
  rememberChunk(phrase, chunkCard.examples[0]);
  assert.deepEqual(await loadChunkExample(phrase, signal), sentence);
  assert.equal(calls, 3);
});

test("all quiz types validate incomplete data before promoting a background result", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const next = createRioPrefetch();
  const count = new Map();
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    const { material, vocabularyStyle, batchIndex } = JSON.parse(body);
    assert.equal(batchIndex, 0);
    const key = quizKey(material, vocabularyStyle);
    count.set(key, (count.get(key) ?? 0) + 1);
    if (count.get(key) === 1) return Response.json({});
    if (material.type === "chunk") return Response.json(chunkCard);
    if (material.type === "sentence_pattern") return Response.json(patternCard);
    if (material.type === "adverb") return Response.json({ cards: [{}, {}, {}] });
    return Response.json({ meanings: ["跑"], examples: Array.from({ length: vocabularyStyle === "spoken" ? 3 : 5 },
      (_, i) => ({ meaning: 0, sentence: `I **run** ${i} miles.` })) });
  });
  for (const [material, style, kind] of [
    [word, "spoken", "vocabulary"], [word, "academic", "vocabulary"], [phrase, "spoken", "chunk"],
    [pattern, "spoken", "pattern"],
    [{ type: "adverb", text: "often", id: 4 }, "spoken", "batch"]
  ]) {
    const key = quizKey(material, style);
    next.start(key, signal => loadQuiz(material, style, signal));
    await flush();
    t.mock.timers.tick(1000);
    assert.equal((await next.take(key).promise).kind, kind);
    assert.equal(count.get(key), 2);
  }
});

test("authentication and balance errors stop retries, rate limits respect Retry-After", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const next = createRioPrefetch();
  let status = 401;
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: status === 502 ? "余额不足" : "failed" }, { status, headers: { "Retry-After": "12" } }));
  const load = signal => loadQuiz(word, "spoken", signal);
  for (status of [400, 401, 402, 403, 502]) {
    next.start("B", load);
    await flush();
    t.mock.timers.tick(60_000);
    await assert.rejects(next.take("B").promise);
  }
  assert.equal(fetch.mock.callCount(), 5);
  status = 429;
  next.start("B", load);
  await flush();
  t.mock.timers.tick(11_999);
  assert.equal(fetch.mock.callCount(), 6);
  t.mock.timers.tick(1);
  assert.equal(fetch.mock.callCount(), 7);
  next.clear();
});

test("the route forwards the request signal and returns the provider's Retry-After", async t => {
  const request = new Request("https://voluki.test/api/rio/generate-quiz", {
    method: "POST", body: JSON.stringify({ material: phrase })
  });
  t.mock.method(globalThis, "fetch", async (_, options) => {
    assert.equal(options.signal, request.signal);
    return Response.json({ error: { message: "busy" } }, { status: 429, headers: { "Retry-After": "15" } });
  });
  const response = await POST({ request, locals: { runtime: { env: { DEEPSEEK_API_KEY: "test" } } } });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "15");
});
