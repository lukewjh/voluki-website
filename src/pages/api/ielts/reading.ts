import type { APIRoute } from "astro";
import { resolveAiConfig } from "../../../lib/aiConfig";
import { getErrorMessage, readJsonBody } from "../../../lib/readJsonBody";
import { readingLimits } from "../../../lib/reading";
import { readingFormatMessages, readingFormatParts, readingPracticeBreaks } from "../../../lib/readingFormatting";
import { parseReadingRequest, readingMessages, validateReadingOutput, type ReadingGenerationRequest } from "../../../lib/readingGeneration";

export const prerender = false;

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

export const POST: APIRoute = async ({ request, locals }) => {
  let input: ReadingGenerationRequest | ({ mode: "format" } & ReturnType<typeof readingFormatParts>);
  try {
    const body = await readJsonBody(request);
    if (body?.mode === "format") {
      if (typeof body.text !== "string" || !body.text.trim()) return json({ error: "请先粘贴正文。" }, 400);
      if (body.text.length > readingLimits.maxTextLength) return json({ error: "正文字符过多，请缩短后重试。" }, 400);
      input = { mode: "format", ...readingFormatParts(body.text) };
      if (!input.boundaries.length) return json({ breakAfter: [] });
    } else {
      input = parseReadingRequest(body);
    }
  } catch (error) {
    return json({ error: getErrorMessage(error) }, 400);
  }

  const config = resolveAiConfig(request, locals);
  if (config instanceof Response) return config;
  const { apiKey, model, apiBaseUrl } = config;
  if (!apiKey) return json({ error: "请在顶部 AI 设置中填写配置，或在服务端配置 AI 密钥。" }, 503);

  const action = input.mode === "format" ? "分段" : "出题";
  const dataLabel = input.mode === "format" ? "分段位置" : "题目";
  const deepSeek = /^https:\/\/api\.deepseek\.com(?:\/v1)?$/i.test(apiBaseUrl) && /^deepseek-v4-(?:pro|flash)$/i.test(model);
  const miniMaxFlash = /^https:\/\/(?:api\.minimax\.(?:cn|io)|api(?:-bj)?\.minimaxi\.com)(?:\/v1)?$/i.test(apiBaseUrl)
    && /^minimax-m3\.1-flash$/i.test(model);
  const shortOutput = input.mode === "format" || input.mode === "plan";
  const completion = {
    model, messages: input.mode === "format" ? readingFormatMessages(input) : readingMessages(input),
    response_format: { type: "json_object" }, stream: false,
    ...(deepSeek && { thinking: { type: "disabled" } }),
    ...(miniMaxFlash && { reasoning_effort: shortOutput ? "low" : "medium" })
  };
  const fullPaperBudget = input.mode === "direct" && input.count === 12 && (miniMaxFlash || deepSeek) ? 12288 : 8192;
  const tokenBudgets = {
    format: [4096, 8192],
    plan: [2048, 4096],
    group: [6400, 12288],
    direct: [fullPaperBudget, 16384]
  }[input.mode];
  const requestTimedOut = () => json({ error: `AI ${action}超时，请重试。` }, 504);

  for (const max_tokens of tokenBudgets) {
    if (request.signal.aborted) return requestTimedOut();
    const timeout = AbortSignal.timeout(90_000);
    let output;
    try {
      const upstream = await fetch(`${apiBaseUrl}/chat/completions`, {
        method: "POST", redirect: "manual", signal: timeout,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ ...completion, max_tokens })
      });
      if (upstream.status === 401 || upstream.status === 403) return json({ error: "AI 鉴权失败，请检查密钥及模型权限。" }, 502);
      if (upstream.status === 429) return json({ error: "AI 服务请求过于频繁，请稍后重试。" }, 502);
      if (upstream.status === 408 || upstream.status === 504) return requestTimedOut();
      if (!upstream.ok) return json({ error: `AI 服务暂未完成${action}，请检查模型设置或稍后重试。` }, 502);
      try {
        output = await upstream.json();
      } catch {
        if (timeout.aborted) return requestTimedOut();
        return json({ error: "AI 返回的响应格式有误，请重试。" }, 502);
      }
    } catch {
      if (timeout.aborted) return requestTimedOut();
      return json({ error: "无法连接 AI 服务，请稍后重试。" }, 502);
    }

    const choice = output?.choices?.[0];
    if (choice?.finish_reason === "length") continue;
    const content = choice?.message?.content ?? output?.output_text;
    if (typeof content !== "string" || !content.trim()) return json({ error: `AI 未返回${dataLabel}数据，请重试。` }, 502);
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch {
      return json({ error: `AI 返回的${dataLabel}不是有效 JSON，请重试。` }, 502);
    }
    try {
      return json(input.mode === "format" ? { breakAfter: readingPracticeBreaks(input, parsed) } : validateReadingOutput(parsed, input));
    } catch (error) {
      return json({ error: getErrorMessage(error) }, 502);
    }
  }

  const nextStep = {
    format: "请用较短的正文或更换模型后再试。",
    plan: "请重试或在 AI 设置中更换模型。",
    group: "请重试这一组，或在 AI 设置中更换模型。",
    direct: "可以在「设置」中切换到「分组出题」，按题组生成同样的题量。"
  }[input.mode];
  return json({ error: `AI ${action}在自动重试后仍被截断。${nextStep}` }, 502);
};
