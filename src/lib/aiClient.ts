import { AI_SETTINGS_HEADER, validateAiSettings, type AiSettings } from "./aiSettings";

const storageKey = "voluki.ai-settings.v1";

export function readAiSettings(): AiSettings | null {
  const stored = sessionStorage.getItem(storageKey);
  if (!stored) return null;
  const parsed: unknown = JSON.parse(stored);
  if (!parsed || typeof parsed !== "object") throw new Error("AI 配置格式无效。");
  if (!("settings" in parsed)) return validateAiSettings(parsed);
  const settings = parsed.settings == null ? null : validateAiSettings(parsed.settings);
  // Keep the regular configuration from sessions saved while article import was available.
  try { saveAiSettings(settings); } catch { /* The existing settings are still usable. */ }
  return settings;
}

export function saveAiSettings(settings: AiSettings | null) {
  if (settings) sessionStorage.setItem(storageKey, JSON.stringify(validateAiSettings(settings)));
  else sessionStorage.removeItem(storageKey);
}

export function aiRequestHeaders(): Record<string, string> {
  let settings;
  try { settings = readAiSettings(); } catch {
    throw new Error("无法读取 AI 配置，请打开顶部 AI 设置重新保存，或允许浏览器使用会话存储。");
  }
  return {
    "Content-Type": "application/json",
    ...(settings ? { [AI_SETTINGS_HEADER]: encodeURIComponent(JSON.stringify(settings)) } : {})
  };
}
