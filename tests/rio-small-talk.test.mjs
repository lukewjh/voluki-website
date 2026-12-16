import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/pages/api/rio/small-talk.ts"], platform: "node", format: "esm",
  bundle: true, write: false, define: { "import.meta.env": "{}" }
});
const { POST } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
const material = { type: "vocabulary", text: "incompetent" };
const lines = [
  "A: How was your first day?", "B: I felt **incompetent**.", "What happened?", "I broke the printer.",
  "The one by the window?", "Yes, that one.", "It's been broken for weeks.", "Seriously?",
  "Yeah, we all use the one upstairs.", "I wish I'd known!", "Want me to show you?", "Please!"
];
function post(data = {}) {
  return POST({
    request: new Request("https://voluki.test/api/rio/small-talk", {
      method: "POST", body: JSON.stringify({ material, action: "dialogue", history: [], ...data })
    }),
    locals: { runtime: { env: { DEEPSEEK_API_KEY: "test" } } }
  });
}
const completion = lines => Response.json({ choices: [{ message: { content: JSON.stringify({ lines }) } }] });

test("a new dialogue is one JSON request, starting with A, with a different topic on refresh", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => completion(lines));
  const first = await (await post()).json();
  assert.equal(upstream.mock.callCount(), 1);
  const payload = JSON.parse(upstream.mock.calls[0].arguments[1].body);
  assert.equal(payload.stream, false);
  assert.equal(payload.response_format.type, "json_object");
  assert.match(payload.messages[0].content, /starting with A/);
  assert.deepEqual(JSON.parse(payload.messages[1].content), { target: material.text, topic: first.topic, history: [] });
  assert.ok(first.topic);
  assert.deepEqual(first.lines.slice(0, 2), ["How was your first day?", "I felt incompetent."]);
  const next = await (await post({ previousTopic: first.topic })).json();
  assert.notEqual(first.topic, next.topic);
});

test("resume uses the spoken history and starts on the opposite side without introducing another topic", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => completion(lines));
  const history = [{ role: "user", content: "I fixed it!" }, { role: "assistant", content: "How?" }];
  const result = await post({ history });
  assert.equal(result.status, 200);
  const { messages } = JSON.parse(upstream.mock.calls[0].arguments[1].body);
  assert.match(messages[0].content, /starting with B/);
  const context = JSON.parse(messages[1].content);
  assert.equal(context.topic, "");
  assert.deepEqual(context.history, [{ speaker: "B", content: "I fixed it!" }, { speaker: "A", content: "How?" }]);
});

test("malformed dialogue, missing word and invalid input never become playable", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => completion([]));
  assert.equal((await post({ history: [{ role: "system", content: "test" }] })).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  for (const invalid of [lines.slice(1), [...lines, "extra"], lines.map(() => "okay"), [null, ...lines.slice(1)]]) {
    upstream.mock.mockImplementation(() => Promise.resolve(completion(invalid)));
    assert.equal((await post()).status, 502);
  }
});

test("manual responses and hints stay streamed, including after a B line", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } }));
  for (const action of ["hint", "reply"]) {
    const response = await post({ action, history: [{ role: "user", content: "Hi!" }] });
    assert.equal(await response.text(), "data: [DONE]\n\n");
    assert.equal(JSON.parse(upstream.mock.calls.at(-1).arguments[1].body).stream, true);
  }
});
