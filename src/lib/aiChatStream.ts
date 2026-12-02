// Network reads can split both an SSE event and a UTF-8 character.
export async function readAiReply(body: ReadableStream<Uint8Array>, append: (text: string) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let complete = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (done) buffer += "\n\n";
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop()!;
      for (const event of events) {
        const data = event.split(/\r?\n/).filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).trimStart()).join("\n");
        if (!data) continue;
        if (data === "[DONE]") return;
        const packet = JSON.parse(data);
        if (packet.error || packet.base_resp?.status_code > 0) throw new Error("AI 回复中断，请重试。");
        const choice = packet.choices?.[0];
        if (typeof choice?.delta?.content === "string") append(choice.delta.content);
        if (choice?.finish_reason === "stop") complete = true;
        else if (choice?.finish_reason === "length") throw new Error("AI 回复被截断，请重试。");
        else if (choice?.finish_reason) throw new Error("AI 未能完成回复，请重试。");
      }
      if (done) break;
    }
    if (!complete) throw new Error("连接已中断，请重试。");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
