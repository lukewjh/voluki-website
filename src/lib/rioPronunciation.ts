import { aiRequestHeaders } from "./aiClient";
import { AI_SETTINGS_HEADER } from "./aiSettings";
import { getRioShortcut } from "./rioKeyboard";

function useSpeechPlaybackSession() {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  // Spoken practice is media playback. iOS can mute the default Web Audio session in Silent Mode.
  if (session && (session.type === "auto" || session.type === "ambient")) session.type = "playback";
}

async function resumeForSpeech(context: AudioContext) {
  if (context.state === "running") return;
  let timer: number | undefined;
  try {
    await Promise.race([
      context.resume(),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(reject, 2_000);
      })
    ]);
  } catch {
    throw new Error("浏览器暂未启动音频，请点喇叭重试。");
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchPronunciation(context: AudioContext, text: string, headers: Record<string, string>) {
  const response = await fetch("/api/rio/pronounce", {
    method: "POST", headers, body: JSON.stringify({ text })
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || "生成发音失败，请重试。");
  }
  const bytes = await response.arrayBuffer();
  try {
    return await context.decodeAudioData(bytes);
  } catch {
    throw new Error("已收到发音，但浏览器无法解析音频。请重试。");
  }
}

export function initRioPronunciation(grid: Element, getAudioContext: () => AudioContext | null) {
  const status = document.querySelector<HTMLElement>("#rio-pronunciation-status")!;
  const cache = new Map<string, Promise<AudioBuffer>>();
  let configuration: string | undefined;
  let playing: AudioBufferSourceNode | undefined;
  let latest = 0;

  function getAudio(context: AudioContext, text: string) {
    const headers = aiRequestHeaders();
    if (headers[AI_SETTINGS_HEADER] !== configuration) {
      configuration = headers[AI_SETTINGS_HEADER];
      cache.clear();
    }
    const audio = cache.get(text);
    if (audio) return audio;

    const pending = fetchPronunciation(context, text, headers);
    cache.set(text, pending);
    if (cache.size > 100) cache.delete(cache.keys().next().value!);
    void pending.catch(() => { if (cache.get(text) === pending) cache.delete(text); });
    return pending;
  }

  function stop() {
    latest++;
    playing?.stop();
    playing = undefined;
    status.textContent = "";
  }

  async function preload(text: string) {
    const context = getAudioContext();
    if (context) await getAudio(context, text);
  }

  function getPlaybackContext() {
    useSpeechPlaybackSession();
    const context = getAudioContext();
    if (!context) throw new Error("当前浏览器无法播放词条发音。");
    return context;
  }

  async function prepare() {
    await resumeForSpeech(getPlaybackContext());
  }

  async function play(text: string, onStatus: (message: string) => void, isCurrent: () => boolean) {
    stop();
    const request = latest;
    onStatus("正在获取发音…");
    try {
      const context = getPlaybackContext();
      const audio = getAudio(context, text);
      // Resume during the click, before waiting for the network response.
      const [buffer] = await Promise.all([audio, resumeForSpeech(context)]);
      if (request !== latest) return;
      onStatus("");
      if (!isCurrent()) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        source.disconnect();
        if (playing === source) playing = undefined;
      };
      source.start();
      playing = source;
      return source;
    } catch (error) {
      if (request !== latest) return;
      onStatus(isCurrent() && error instanceof Error ? error.message : "");
    }
  }

  function bindQuiz(dialog: HTMLDialogElement, text: string, signal: AbortSignal) {
    const template = document.querySelector<HTMLTemplateElement>("#rio-pronunciation-button")!;
    const button = template.content.querySelector("button")!.cloneNode(true) as HTMLButtonElement;
    const feedback = dialog.querySelector<HTMLElement>(".rio-quiz-speech-status")!;
    button.setAttribute("aria-label", `朗读 ${text}`);
    button.setAttribute("aria-keyshortcuts", "F");
    button.title = "朗读单词 (F)";
    dialog.querySelector("[data-rio-quiz-material-badge]")!.append(button);

    button.addEventListener("click", async () => {
      if (button.hasAttribute("aria-busy")) return;
      feedback.textContent = "";
      button.classList.remove("is-playing");
      button.setAttribute("aria-busy", "true");
      // The ring shows loading without moving the question. Only show text for errors.
      let message = "";
      const source = await play(text, value => { message = value; }, () => !signal.aborted);
      if (signal.aborted) return;
      button.removeAttribute("aria-busy");
      feedback.textContent = message;
      if (!source) return;
      button.classList.add("is-playing");
      source.addEventListener("ended", () => {
        if (!playing || playing === source) button.classList.remove("is-playing");
      }, { once: true });
    }, { signal });
    dialog.addEventListener("keydown", event => {
      if (getRioShortcut(event) !== "pronounce") return;
      event.preventDefault();
      if (!event.repeat) button.click();
    }, { signal });
    signal.addEventListener("abort", () => {
      stop();
      button.remove();
      feedback.textContent = "";
    }, { once: true });
  }

  async function pronounce(button: HTMLButtonElement) {
    const readText = () => button.dataset.rioPronounce ?? button.dataset.rioMaterialText;
    const text = readText();
    if (!text) return;

    const cell = button.closest("td");
    if (cell) cell.append(status);
    else button.closest(".rio-deck")?.after(status);
    await play(text, (message) => { status.textContent = message; },
      () => button.isConnected && readText() === text && !button.closest("[hidden]"));
  }

  grid.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("[data-rio-pronounce]");
    if (button) void pronounce(button);
  });
  return { pronounce, preload, prepare, play, stop, bindQuiz };
}
