let sendMessage;

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/echo") {
      const body = await request.text();
      return Response.json({ body, method: request.method });
    }

    if (url.pathname === "/env") {
      return Response.json({
        FORCE_COLOR: process.env.FORCE_COLOR ?? null,
        COLUMNS: process.env.COLUMNS ?? null,
        NO_COLOR: process.env.NO_COLOR ?? null,
      });
    }

    if (url.pathname === "/large-header") {
      const size = Number(url.searchParams.get("size"));
      return new Response("ok", { headers: { "x-large": "a".repeat(size) } });
    }

    if (url.pathname === "/log") {
      const marker = url.searchParams.get("marker");
      console.log(`stdout:${marker}`);
      // A JSON line must not be mistaken for IPC (deno-process uses stdout for IPC)
      console.log(JSON.stringify({ stdout: marker }));
      console.error(`stderr:${marker}`);
      return new Response("logged");
    }

    return new Response("ok");
  },
  ipc: {
    onOpen(ctx) {
      sendMessage = ctx.sendMessage;
      sendMessage({ type: "ipc:opened" });
    },
    onMessage(message) {
      if (message?.type === "echo") {
        sendMessage?.({ type: "echo-reply", data: message.data });
      }
    },
    onClose() {
      sendMessage = undefined;
    },
  },
};
