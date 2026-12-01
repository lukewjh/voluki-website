import type { APIRoute } from "astro";
import { resolveAiConfig } from "../../../lib/aiConfig";
import { getErrorMessage, readJsonBody } from "../../../lib/readJsonBody";
import { parseReadingRequest, readingMessages, validateReadingOutput } from "../../../lib/readingGeneration";

export const prerender = false;

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

export const POST: APIRoute = async ({ request, locals }) => {
  let input;
  try {
    input = parseReadingRequest(await readJsonBody(request));
  } catch (error) {
    return json({ error: getErrorMessage(error) }, 400);
  }

  const config = resolveAiConfig(request, locals);
  if (config instanceof Response) return config;
  const { apiKey, model, apiBaseUrl } = config;
  if (!apiKey) return json({ error: "请在顶部 AI 设置中填写配置，或在服务端配置 AI 密钥。" }, 503);

  const timeout = AbortSignal.timeout(90_000);
  const deepSeek = /^https:\/\/api\.deepseek\.com(?:\/v1)?$/i.test(apiBaseUrl) && /^deepseek-v4-(?:pro|flash)$/i.test(model);
  let output;
  try {
    const upstream = await fetch(`${apiBaseUrl}/chat/completions`, {
      method: "POST", redirect: "manual", signal: timeout,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model, messages: readingMessages(input), response_format: { type: "json_object" }, stream: false,
        max_tokens: input.mode === "plan" ? 1000 : input.mode === "group" ? 6400 : 8192,
        ...(deepSeek && { thinking: { type: "disabled" } })
      })
    });
    if (upstream.status === 401 || upstream.status === 403) return json({ error: "AI 鉴权失败，请检查密钥及模型权限。" }, 502);
    if (upstream.status === 429) return json({ error: "AI 服务请求过于频繁，请稍后重试。" }, 502);
    if (upstream.status === 408 || upstream.status === 504) return json({ error: "AI 出题超时，请重试。" }, 504);
    if (!upstream.ok) return json({ error: "AI 服务暂未完成出题，请检查模型设置或稍后重试。" }, 502);
    try {
      output = await upstream.json();
    } catch {
      if (timeout.aborted) return json({ error: "AI 出题超时，请重试。" }, 504);
      return json({ error: "AI 返回的响应格式有误，请重试。" }, 502);
    }
  } catch {
    if (timeout.aborted) return json({ error: "AI 出题超时，请重试。" }, 504);
    return json({ error: "无法连接 AI 服务，请稍后重试。" }, 502);
  }

  const choice = output?.choices?.[0];
  if (choice?.finish_reason === "length") return json({ error: "AI 回答被截断，请重试，也可以减少题量。" }, 502);
  const content = choice?.message?.content ?? output?.output_text;
  if (typeof content !== "string" || !content.trim()) return json({ error: "AI 未返回题目数据，请重试。" }, 502);
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    return json({ error: "AI 返回的题目不是有效 JSON，请重试。" }, 502);
  }
  try {
    return json(validateReadingOutput(parsed, input));
  } catch (error) {
    return json({ error: getErrorMessage(error) }, 502);
  }
};
