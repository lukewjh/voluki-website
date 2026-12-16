import { env, pipeline } from "@huggingface/transformers";
import wasm from "../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm?url";

// Use the matching runtime from the app bundle, even without cross-origin isolation.
env.allowLocalModels = false;
env.backends.onnx.wasm!.numThreads = 1;
env.backends.onnx.wasm!.wasmPaths = { wasm: new URL(wasm, self.location.href).href };

async function load() {
  const loaded = new Map<string, number>();
  let previous = -1;
  return pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en", {
    revision: "79fb389fc764e7c395bd330e9531d9d32ada7049",
    dtype: "q8", device: "wasm",
    progress_callback(info) {
      if (info.status !== "progress" || !info.file.endsWith(".onnx")) return;
      loaded.set(info.file, info.loaded);
      const mb = Math.floor([...loaded.values()].reduce((a, b) => a + b, 0) / 1e6);
      if (mb !== previous) self.postMessage({ status: `正在加载英语模型 · ${mb} MB` });
      previous = mb;
    }
  });
}

let transcriber: Awaited<ReturnType<typeof load>> | undefined;
self.onmessage = async ({ data }: MessageEvent<Float32Array>) => {
  try {
    transcriber ??= await load();
    self.postMessage({ status: "正在本机转写…" });
    const output = await transcriber(data, { chunk_length_s: 30, stride_length_s: 5 });
    const text = (Array.isArray(output) ? output[0] : output).text.trim();
    self.postMessage({ text });
  } catch {
    self.postMessage({ error: transcriber ? "本机转写失败，请重试或自己填写。" : "无法加载本地语音模型，请检查网络后重试，也可以回听后自己填写。" });
  }
};
