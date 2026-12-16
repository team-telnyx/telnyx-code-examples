import http from "node:http";
import { readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicDir = join(root, "public");
const port = Number(process.env.PORT || 8788);
const assistantId = process.env.TELNYX_ASSISTANT_ID || "";
const apiKey = process.env.TELNYX_API_KEY || "";

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/api/health") {
    return json(res, 200, {
      ok: true,
      mode: process.env.TELNYX_API_KEY ? "telnyx-configured" : "local-demo",
      avatarConfigured: Boolean(process.env.TELNYX_ASSISTANT_ID),
    });
  }
  if (url.pathname === "/api/config") {
    return json(res, 200, {
      assistantId: process.env.TELNYX_ASSISTANT_ID || "",
      avatar: "lin",
      mode: process.env.TELNYX_ASSISTANT_ID ? "telnyx-avatar" : "local-demo",
    });
  }
  if (url.pathname === "/api/session" && req.method === "POST") {
    return json(res, 200, { ok: true, sessionId: `previsit-${Date.now()}`, synthetic: true });
  }
  let pathname = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = normalize(join(publicDir, pathname));
  if (!filePath.startsWith(publicDir)) return json(res, 403, { error: "forbidden" });
  try {
    const data = await readFile(filePath);
    res.writeHead(200, { "content-type": mime[extname(filePath)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(data);
  } catch {
    json(res, 404, { error: "not found" });
  }
});

// Telnyx avatar conversations use a conversation WebSocket with
// transport=webrtc. The browser negotiates one peer connection over that
// socket, sending the patient's microphone/camera tracks and receiving Lin's
// synchronized audio/video. Keep the API key on this server and proxy the
// conversation frames to the browser.
const avatarWss = new WebSocketServer({ noServer: true });
avatarWss.on("connection", (browser) => {
  if (!apiKey || !assistantId) {
    browser.close(1011, "Telnyx assistant is not configured");
    return;
  }
  const target = new URL(`wss://api.telnyx.com/v2/ai/assistants/${assistantId}/conversation`);
  target.searchParams.set("input_sample_rate", "16000");
  target.searchParams.set("transport", "webrtc");
  target.searchParams.set("avatar", "true");
  const upstream = new WebSocket(target, { headers: { Authorization: `Bearer ${apiKey}` }, perMessageDeflate: false });
  const pending = [];
  browser.send(JSON.stringify({ type: "avatar.proxy.ready", avatar: true }));
  browser.on("message", (data, isBinary) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
    else pending.push([data, isBinary]);
  });
  upstream.on("open", () => {
    for (const [data, isBinary] of pending) upstream.send(data, { binary: isBinary });
    pending.length = 0;
  });
  upstream.on("message", (data, isBinary) => {
    if (browser.readyState === WebSocket.OPEN) browser.send(data, { binary: isBinary });
  });
  const closeBoth = () => {
    if (browser.readyState === WebSocket.OPEN) browser.close();
    if (upstream.readyState === WebSocket.OPEN) upstream.close();
  };
  browser.on("close", closeBoth);
  upstream.on("close", closeBoth);
  upstream.on("error", (error) => {
    if (browser.readyState === WebSocket.OPEN) browser.send(JSON.stringify({ type: "error", error: { code: "avatar_proxy_error", message: error.message } }));
  });
});

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname !== "/ws/avatar") {
    socket.destroy();
    return;
  }
  avatarWss.handleUpgrade(req, socket, head, (client) => avatarWss.emit("connection", client, req));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`AI avatar healthcare front desk running at http://127.0.0.1:${port}`);
});
