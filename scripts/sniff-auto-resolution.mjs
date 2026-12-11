// 抓取 TRAE 运行时响应，用于解析 Auto 模式实际使用的模型。
// 用法: node scripts/sniff-auto-resolution.mjs [持续秒数] [输出jsonl]
// 只启用 Network 域，不碰 Debugger，避免与监控器断点冲突。
import { CdpConnection } from "../src/cdp.mjs";
import { writeFileSync, appendFileSync } from "node:fs";

const [durationArg, outArg] = process.argv.slice(2);
const durationMs = (Number(durationArg) || 180) * 1000;
const out = outArg || `sniff-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
writeFileSync(out, "");
const log = (kind, data) => appendFileSync(out, JSON.stringify({ t: new Date().toISOString(), kind, ...data }) + "\n");
const decodeBody = (result) => {
  let body = result.body ?? "";
  if (result.base64Encoded) { try { body = Buffer.from(body, "base64").toString("utf8"); } catch {} }
  return body;
};
const modelFrom = (text) => {
  if (!text) return null;
  try {
    const payload = JSON.parse(text);
    return payload.model ?? payload.model_name ?? payload.data?.model ?? null;
  } catch {
    const match = text.match(/"model(?:_name)?\s*":\s*"([^"]+)"/u);
    return match?.[1] ?? null;
  }
};

const clients = new Map();
const requests = new Map();
let wsFrames = 0;

async function attach(target) {
  if (clients.has(target.id)) return;
  let cdp;
  try {
    cdp = await new CdpConnection(target.webSocketDebuggerUrl).connect();
    await cdp.send("Network.enable", { maxTotalBufferSize: 50_000_000, maxResourceBufferSize: 10_000_000 });
  } catch { return; }
  clients.set(target.id, cdp);
  log("attach", { id: target.id, title: target.title, url: target.url?.slice(0, 200) });

  cdp.on("Network.requestWillBeSent", ({ requestId, request, type }) => {
    if (!["XHR", "Fetch", "EventSource", "Other"].includes(type)) return;
    const post = request.postData || "";
    const bill = request.url.includes("get_session_usage");
    if (!bill && !/"model(?:_name)?\s*"/u.test(post)) return;
    requests.set(requestId, { cdp, url: request.url, method: request.method, post: post.slice(0, 20000) });
    if (bill) log("bill-request", { url: request.url, post: post.slice(0, 4000) });
  });
  cdp.on("Network.loadingFailed", ({ requestId }) => requests.delete(requestId));
  cdp.on("Network.loadingFinished", async ({ requestId }) => {
    const req = requests.get(requestId);
    if (!req) return;
    requests.delete(requestId);
    let body = "";
    try { body = decodeBody(await req.cdp.send("Network.getResponseBody", { requestId })); } catch {}
    const bill = req.url.includes("get_session_usage");
    log("response", {
      url: req.url, bill, requestModel: modelFrom(req.post),
      responseModel: modelFrom(body),
      body: body.slice(0, bill ? 120000 : 8000)
    });
  });
  cdp.on("Network.webSocketFrameReceived", ({ response }) => {
    const text = response?.payloadData ?? "";
    if (wsFrames >= 40 || text.length > 60000 || !/"model(?:_name)?\s*"/u.test(text)) return;
    wsFrames++;
    log("ws-frame", { url: target.url?.slice(0, 200), body: text.slice(0, 8000) });
  });
  cdp.on("close", () => clients.delete(target.id));
}

const deadline = Date.now() + durationMs;
let probeAt = 0;
console.log(`Sniffing CDP 9222 for ${durationMs / 1000}s -> ${out}`);
while (Date.now() < deadline) {
  try {
    const targets = await fetch("http://127.0.0.1:9222/json/list", { signal: AbortSignal.timeout(2000) })
      .then((r) => r.json());
    for (const target of targets) if (target.type === "page" && target.webSocketDebuggerUrl) await attach(target);
    if (Date.now() >= probeAt) {
      probeAt = Date.now() + 15000;
      for (const [id, cdp] of clients) {
        try {
          const { result } = await cdp.send("Runtime.evaluate", {
            expression: `() => [...document.querySelectorAll('[class*="model" i],[title*="odel" i]')]
              .slice(0, 24).map(e => ({ tag: e.tagName, cls: String(e.className).slice(0,80),
                text: (e.innerText || '').trim().slice(0,60), title: e.title || '' }))`,
            returnByValue: true, timeout: 1000
          });
          if (result?.value?.length) log("dom-model", { id, elements: result.value });
        } catch {}
      }
    }
  } catch {}
  await new Promise((r) => setTimeout(r, 1500));
}
for (const cdp of clients.values()) cdp.close();
console.log(`Done. Observations written to ${out}`);
