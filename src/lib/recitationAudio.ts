export async function recordAnswer(signal: AbortSignal, canvas: HTMLCanvasElement, finish: (blob: Blob) => void) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.AudioContext) {
    throw new Error("录音需要 HTTPS 和支持录音的浏览器。也可以使用默写对比。");
  }
  const context = new AudioContext();
  let stream: MediaStream | undefined;
  let frame = 0;
  function release() {
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach(track => track.stop());
    if (context.state !== "closed") void context.close().catch(() => {});
  }
  signal.addEventListener("abort", release, { once: true });
  try {
    void context.resume().catch(() => {});
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
    if (signal.aborted) { release(); return; }
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const audio = new Float32Array(analyser.fftSize);
    const bars = new Float32Array(53);
    const ctx = canvas.getContext("2d")!;
    const ink = getComputedStyle(canvas).color;
    let last = 0;
    function draw(now: number) {
      frame = requestAnimationFrame(draw);
      if (now - last < 45) return;
      last = now;
      analyser.getFloatTimeDomainData(audio);
      const rms = Math.sqrt(audio.reduce((sum, v) => sum + v * v, 0) / audio.length);
      bars.copyWithin(0, 1);
      bars[bars.length - 1] = Math.min(1, rms * 8);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = ink;
      bars.forEach((bar, i) => {
        const h = 6 + bar * (canvas.height - 6);
        ctx.fillRect(i * 12 + 2, (canvas.height - h) / 2, 7, h);
      });
    }
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      signal.removeEventListener("abort", release);
      release();
      if (!signal.aborted) finish(new Blob(chunks, { type: chunks[0]?.type || recorder.mimeType }));
    };
    recorder.start();
    draw(0);
    return () => { if (recorder.state === "recording") recorder.stop(); };
  } catch (error) {
    release();
    throw new Error(error instanceof DOMException && error.name === "NotAllowedError"
      ? "未获得麦克风权限。请在浏览器中允许录音，或选择默写对比。"
      : "无法启动麦克风，请检查设备后重试。");
  }
}

let worker: Worker | undefined;

export async function transcribeAnswer(blob: Blob, signal: AbortSignal, status: (text: string) => void) {
  const decoder = new OfflineAudioContext(1, 1, 16000);
  const buffer = await decoder.decodeAudioData(await blob.arrayBuffer())
    .catch(() => { throw new Error("无法读取这段录音，请重录或自己填写。"); });
  signal.throwIfAborted();
  const samples = buffer.getChannelData(0).slice();
  const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
  if (samples.length < 6400 || rms < 0.001) throw new Error("录音太短或音量过低，请靠近麦克风重录。");

  worker ??= new Worker(new URL("./recitation.worker.ts", import.meta.url), { type: "module" });
  const active = worker;
  return new Promise<string>((resolve, reject) => {
    // Only one card can be active. Terminate unfinished inference on exit, reuse a warm model otherwise.
    const timeout = window.setTimeout(() => fail("语音处理超时，请重试或自己填写。"), 240000);
    function cleanup() {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      active.onmessage = active.onerror = null;
    }
    function fail(reason: string) {
      cleanup();
      active.terminate();
      if (worker === active) worker = undefined;
      reject(new Error(reason));
    }
    function cancel() { fail("已取消"); }
    signal.addEventListener("abort", cancel, { once: true });
    active.onerror = () => fail("本机语音识别不可用，请重试或自己填写。");
    active.onmessage = ({ data }) => {
      if (data.status) return status(data.status);
      if (data.error) return fail(data.error);
      cleanup();
      if (data.text) resolve(data.text);
      else reject(new Error("未识别出英文，请重录或自己填写。"));
    };
    active.postMessage(samples, [samples.buffer]);
  });
}
