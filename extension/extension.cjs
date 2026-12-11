const vscode = require("vscode");
const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { relaunchSpec } = require("./relaunch.cjs");
const { encodeLaunchPayload, requiresDelayedRelaunch } = require("./relaunch-helper.cjs");
const { databaseMigrationCandidates } = require("./storage.cjs");
const { NATIVE_CREDITS_COMMAND, createNativeUsageBridge } = require("./native-usage.cjs");
const { analyzeValue, planToCreditYuan } = require("../public/value.cjs");

let ownedRuntime;
let runtimePromise;
let statusTimer;
let dashboardPanel;
let dashboardRange = "day";
let dashboardSnapshotVersion = 0;
let output;
let activeContext;
let statusBar;
let nativeBridge;
const WINDOWS_EXECUTABLE_KEY = "traeUsage.windowsExecutablePath";

function config() {
  const value = vscode.workspace.getConfiguration("traeUsage");
  return {
    servicePort: value.get("servicePort", 4317),
    cdpPort: value.get("cdpPort", 9222),
    autoStart: value.get("autoStart", true),
    debuggerEnabled: value.get("debuggerEnabled", true),
    historyBackfill: value.get("historyBackfill", true),
    nativeEnabled: value.get("nativeEnabled", true),
    creditYuan: Math.max(0, Number(value.get("creditYuan", 0)) || 0),
    plan: parsePlan(value.get("plan", "")),
    referencePrices: parseReferencePrices(value.get("referencePrices", ""))
  };
}

function parsePlan(raw) {
  const fallback = { type: "free", billing: "first", planCredits: 0, monthlyYuan: 0, bonusCredits: 3000 };
  if (!raw || typeof raw !== "string") return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.assign({}, fallback, parsed) : fallback;
  } catch { return fallback; }
}

function parseReferencePrices(raw) {
  if (!raw || typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function serviceUrl(port = config().servicePort) {
  return `http://127.0.0.1:${port}`;
}

function request(url, timeout = 1800) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve({ status: response.statusCode || 0, body: Buffer.concat(chunks) }));
    });
    req.on("timeout", () => req.destroy(new Error("请求超时")));
    req.on("error", reject);
  });
}

async function getJson(url) {
  const response = await request(url);
  if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`);
  return JSON.parse(response.body.toString("utf8"));
}

async function postJson(url, value) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: "POST",
      timeout: 3000,
      headers: { "content-type": "application/json", "content-length": body.length }
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => {
        const payload = Buffer.concat(chunks).toString("utf8");
        if ((response.statusCode || 0) < 200 || (response.statusCode || 0) >= 300) {
          reject(new Error(`HTTP ${response.statusCode}: ${payload}`));
          return;
        }
        resolve(payload ? JSON.parse(payload) : {});
      });
    });
    req.on("timeout", () => req.destroy(new Error("请求超时")));
    req.on("error", reject);
    req.end(body);
  });
}

async function health() {
  try {
    const value = await getJson(`${serviceUrl()}/api/health`);
    if (!value?.ok || value.service !== "trae-usage-monitor") return null;
    if (value.dashboardPort !== undefined && value.dashboardPort !== config().servicePort) return null;
    if (value.cdpPort !== undefined && value.cdpPort !== config().cdpPort) return null;
    return value;
  } catch {
    return null;
  }
}

function databasePath(context) {
  fs.mkdirSync(context.globalStorageUri.fsPath, { recursive: true });
  const target = path.join(context.globalStorageUri.fsPath, "usage.db");
  if (fs.existsSync(target)) return target;

  const candidates = databaseMigrationCandidates({
    targetDirectory: context.globalStorageUri.fsPath,
    platform: process.platform,
    homeDirectory: os.homedir()
  });
  const source = candidates.find((candidate) => fs.existsSync(candidate));
  if (source) {
    try {
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
      output?.appendLine(`[migration] 已从旧版迁移数据库：${source}`);
    } catch (error) {
      output?.appendLine(`[migration] 数据库迁移失败，将使用新数据库：${error.message}`);
    }
  }
  return target;
}

async function ensureRuntime(context, announce = false) {
  const existing = await health();
  if (existing) {
    if (announce) vscode.window.showInformationMessage("Trae Use Token 已在运行");
    return existing;
  }
  if (runtimePromise) return runtimePromise;

  runtimePromise = (async () => {
    const options = config();
    const runtimeUrl = pathToFileURL(path.join(context.extensionPath, "src", "runtime.mjs")).href;
    const { startUsageRuntime } = await import(runtimeUrl);
    try {
      ownedRuntime = await startUsageRuntime({
        dbPath: databasePath(context),
        host: "127.0.0.1",
        cdpPort: options.cdpPort,
        dashboardPort: options.servicePort,
        debuggerEnabled: options.debuggerEnabled,
        historyBackfill: options.historyBackfill,
        version: context.extension.packageJSON.version,
        onLog: (message) => output?.appendLine(message)
      });
      output?.appendLine(`[runtime] 已启动；Node ${process.versions.node}；CDP ${options.cdpPort}`);
      if (announce) vscode.window.showInformationMessage("Trae Use Token 已启动");
      return ownedRuntime.state;
    } catch (error) {
      // Another TRAE window may have won the single-instance race.
      const raced = await health();
      if (raced) return raced;
      output?.appendLine(`[runtime] 启动失败：${error.stack || error.message}`);
      throw error;
    }
  })();

  try {
    return await runtimePromise;
  } finally {
    runtimePromise = undefined;
  }
}

async function stopOwnedRuntime() {
  const runtime = ownedRuntime;
  ownedRuntime = undefined;
  if (runtime) await runtime.stop();
}

async function startNativeBridge(context) {
  nativeBridge?.dispose();
  nativeBridge = undefined;
  if (!config().nativeEnabled) return false;
  const bridge = createNativeUsageBridge({
    vscode,
    onLog: (message) => output?.appendLine(message),
    async sendTask(value) {
      await ensureRuntime(context, false);
      return postJson(`${serviceUrl()}/api/native-task`, value);
    },
    async sendSnapshot(value) {
      await ensureRuntime(context, false);
      return postJson(`${serviceUrl()}/api/native-snapshot`, value);
    }
  });
  nativeBridge = bridge;
  context.subscriptions.push(bridge);
  return bridge.start();
}

async function snapshot(range = dashboardRange) {
  const base = serviceUrl();
  const selected = ["day", "week", "month", "last30", "all"].includes(range) ? range : "day";
  const query = `range=${encodeURIComponent(selected)}`;
  const limit = selected === "all" ? 500 : 200;
  const [currentHealth, summary, calls, timeseries] = await Promise.all([
    getJson(`${base}/api/health`),
    getJson(`${base}/api/summary?${query}`),
    getJson(`${base}/api/calls?limit=${limit}&${query}`),
    getJson(`${base}/api/timeseries?${query}`)
  ]);
  const settings = config();
  const planInfo = planToCreditYuan(settings.plan);
  return { health: currentHealth, summary, calls, timeseries, plan: settings.plan, planInfo,
    value: analyzeValue({ summary, calls, creditYuan: planInfo.creditYuan, referencePrices: settings.referencePrices }) };
}

function launchCommand() {
  const port = config().cdpPort;
  if (process.platform === "darwin") return `open -na "TRAE CN" --args --remote-debugging-port=${port}`;
  if (process.platform === "win32") {
    const spec = platformRelaunchSpec();
    const command = spec.candidates.find((candidate) => fs.existsSync(candidate)) || spec.candidates[0];
    return `"${command || "%LOCALAPPDATA%\\Programs\\Trae CN\\Trae CN.exe"}" --remote-debugging-port=${port}`;
  }
  return `trae-cn --remote-debugging-port=${port}`;
}

async function copyLaunchCommand() {
  const command = launchCommand();
  await vscode.env.clipboard.writeText(command);
  vscode.window.showInformationMessage("TRAE CDP 启动命令已复制；请完全退出 TRAE 后在终端运行");
}

function currentWorkspace() {
  return {
    workspaceFile: vscode.workspace.workspaceFile?.fsPath,
    workspaceFolders: (vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath)
  };
}

function platformRelaunchSpec() {
  return relaunchSpec({
    platform: process.platform,
    port: config().cdpPort,
    ...currentWorkspace(),
    env: process.env,
    execPath: process.execPath,
    appRoot: vscode.env.appRoot,
    storedExecutable: activeContext?.globalState.get(WINDOWS_EXECUTABLE_KEY)
  });
}

async function resolveRelaunchSpec() {
  const spec = platformRelaunchSpec();
  if (!spec.candidates) return spec;
  const command = spec.candidates.find((candidate) => fs.existsSync(candidate));
  if (command) {
    await activeContext.globalState.update(WINDOWS_EXECUTABLE_KEY, command);
    return { command, args: spec.args };
  }

  const selected = await vscode.window.showOpenDialog({
    title: "选择 TRAE CN 可执行文件",
    openLabel: "选择 Trae CN.exe",
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { "Windows 应用程序": ["exe"] }
  });
  if (!selected?.length) return null;
  const selectedPath = selected[0].fsPath;
  if (!/^trae(?: cn)?\.exe$/i.test(path.win32.basename(selectedPath))) {
    throw new Error("请选择 TRAE 安装目录中的 Trae CN.exe");
  }
  await activeContext.globalState.update(WINDOWS_EXECUTABLE_KEY, selectedPath);
  return { command: selectedPath, args: spec.args };
}

function spawnRelaunch(spec) {
  return new Promise((resolve, reject) => {
    const delayedRelaunch = requiresDelayedRelaunch(process.platform);
    const hideWindow = process.platform === "win32";
    const helperPath = path.join(activeContext.extensionPath, "extension", "relaunch-helper.cjs");
    const payload = encodeLaunchPayload({ parentPid: process.pid, command: spec.command, args: spec.args });
    const command = delayedRelaunch ? process.execPath : spec.command;
    const args = delayedRelaunch ? [helperPath, payload] : spec.args;
    const env = delayedRelaunch
      ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" }
      : process.env;
    const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: hideWindow, env });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

async function oneClickStart() {
  try {
    const current = await ensureRuntime(activeContext, false);
    if (current.cdpConnected) {
      vscode.window.showInformationMessage("Trae Use Token 已启动并连接");
      await openDashboard();
      return;
    }
    const nativeActive = current.nativeAvailable;
    const action = await vscode.window.showWarningMessage(
      nativeActive
        ? "免重启调用监听已经运行。是否重启 TRAE，额外启用逐次 Token、缓存和模型明细？"
        : "当前 TRAE 不支持免重启任务接口。是否重启 TRAE，启用完整的本机用量监听？",
      { modal: true, detail: `插件会保存已修改文件并重新打开当前工作区。CDP 只绑定本机端口 ${config().cdpPort}，不会上传数据。` },
      "保存并重启 TRAE"
    );
    if (action !== "保存并重启 TRAE") return;
    const saved = await vscode.workspace.saveAll(true);
    if (!saved) {
      vscode.window.showWarningMessage("仍有文件未保存，已取消重启");
      return;
    }
    const spec = await resolveRelaunchSpec();
    if (!spec) throw new Error("未找到 TRAE CN 安装位置");
    await spawnRelaunch(spec);
    output?.appendLine(`[startup] 一键重启：${spec.command} ${spec.args.join(" ")}${requiresDelayedRelaunch(process.platform) ? "（等待当前 TRAE 退出后启动）" : ""}`);
    await vscode.commands.executeCommand("workbench.action.quit");
  } catch (error) {
    const action = await vscode.window.showErrorMessage(`一键启动失败：${error.message}`, "复制备用启动命令");
    if (action) await copyLaunchCommand();
  }
}

async function exportCsv(range = dashboardRange) {
  try {
    await ensureRuntime(activeContext, false);
    const selected = ["day", "week", "month", "all"].includes(range) ? range : "day";
    const response = await request(`${serviceUrl()}/api/export.csv?range=${encodeURIComponent(selected)}`, 5000);
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    const suffix = { day: "today", week: "week", month: "month", all: "all" }[selected];
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(os.homedir(), "Downloads", `trae-usage-${suffix}-${new Date().toISOString().slice(0, 10)}.csv`)),
      filters: { CSV: ["csv"] },
      saveLabel: "导出用量记录"
    });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, response.body);
    vscode.window.showInformationMessage(`已导出：${target.fsPath}`);
  } catch (error) {
    vscode.window.showErrorMessage(`导出失败：${error.message}`);
  }
}

function nonce() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let value = "";
  for (let index = 0; index < 32; index++) value += alphabet[Math.floor(Math.random() * alphabet.length)];
  return value;
}

function dashboardHtml(webview) {
  const token = nonce();
  const chartsJs = fs.readFileSync(path.join(__dirname, "../public/charts.cjs"), "utf8");
  const valueJs = fs.readFileSync(path.join(__dirname, "../public/value.cjs"), "utf8");
  const csp = `default-src 'none'; style-src 'nonce-${token}'; script-src 'nonce-${token}';`;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}"><title>Trae Use Token</title>
<style nonce="${token}">
:root{color-scheme:light dark;--panel:var(--vscode-editorWidget-background);--line:var(--vscode-widget-border);--muted:var(--vscode-descriptionForeground);--green:#27d98b;--blue:#62a8ff;--amber:#e6a23c}*{box-sizing:border-box}body{margin:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);font:13px/1.5 var(--vscode-font-family);padding:24px}main{max-width:1180px;margin:auto}header{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;margin-bottom:18px}h1{font-size:24px;margin:0 0 4px}.sub,.status{color:var(--muted)}.status{display:flex;align-items:center;gap:8px}.dot{width:9px;height:9px;border-radius:50%;background:var(--vscode-disabledForeground)}.dot.on{background:var(--green);box-shadow:0 0 12px #27d98b88}.range-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}.range-tabs{display:inline-flex;gap:3px;padding:3px;background:var(--panel);border:1px solid var(--line);border-radius:9px}.range-tab{min-height:34px;color:var(--muted);background:transparent;border:0;border-radius:6px;padding:6px 14px;font-weight:600;cursor:pointer;transition:background-color .16s ease,color .16s ease}.range-tab:hover{color:var(--vscode-foreground);background:var(--vscode-list-hoverBackground)}.range-tab[aria-selected="true"]{color:var(--vscode-button-foreground);background:var(--vscode-button-background)}.range-tab:focus-visible,button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}.range-caption{color:var(--muted);font-size:12px}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.card,.panel{background:var(--panel);border:1px solid var(--line);border-radius:12px}.card{padding:16px}.label{color:var(--muted);font-size:12px}.value{font-size:24px;font-weight:680;margin-top:6px}.unit{color:var(--muted);font-size:12px;font-weight:400}.grid{display:grid;grid-template-columns:1fr 1.55fr;gap:12px;margin-top:12px}.panel{padding:17px;overflow:hidden}h2{font-size:14px;margin:0 0 14px}.model{display:grid;grid-template-columns:128px 1fr 62px;gap:10px;align-items:center;margin:10px 0}.model-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.track{height:7px;background:var(--vscode-progressBar-background);opacity:.38;border-radius:9px;overflow:hidden}.bar{height:100%;background:linear-gradient(90deg,var(--green),var(--blue));border-radius:9px}.model-total{text-align:right;color:var(--muted);font-variant-numeric:tabular-nums}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th{color:var(--muted);font-weight:500;font-size:11px;text-align:right;padding:0 8px 9px}th:first-child,td:first-child{text-align:left}td{text-align:right;border-top:1px solid var(--line);padding:10px 8px;white-space:nowrap}.model-cell{text-align:left;font-weight:600}.actual{color:var(--green)}.estimated{color:var(--amber)}.toolbar{display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;align-items:center;margin:22px 0 10px}.actions{display:flex;gap:8px;flex-wrap:wrap}button{color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:0;padding:7px 12px;border-radius:5px;cursor:pointer}button:hover{background:var(--vscode-button-hoverBackground)}button.secondary{color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}button.secondary:hover{background:var(--vscode-button-secondaryHoverBackground)}.legend,.empty,.notice{color:var(--muted);font-size:12px}.legend{margin-top:12px}.empty{padding:24px 0;text-align:center}.notice{border-top:1px solid var(--line);padding-top:12px}.error{color:var(--vscode-errorForeground)}@media(prefers-reduced-motion:reduce){*{transition:none!important}}@media(max-width:820px){.cards{grid-template-columns:1fr 1fr}.grid{grid-template-columns:1fr}.table-wrap{overflow:auto}}@media(max-width:560px){body{padding:14px}.cards{grid-template-columns:1fr}.range-bar{align-items:flex-start;flex-direction:column}.range-tabs{display:grid;grid-template-columns:repeat(2,1fr);width:100%}.range-tab{min-height:40px}header{align-items:flex-start;flex-direction:column}}
.range-caption[data-loading="true"]::after{content:' · 更新中';color:var(--green)}
button:active:not(:disabled){opacity:.82}button:disabled{cursor:not-allowed;opacity:.58}
.grid,.panel{min-width:0}.table-wrap{max-height:clamp(320px,52vh,560px);overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;border-block:1px solid var(--line)}.table-wrap:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}.table-wrap table{min-width:640px}.table-wrap thead{position:sticky;top:0;z-index:2}.table-wrap th{background:var(--panel);padding-top:10px;padding-bottom:10px;box-shadow:0 1px 0 var(--line)}.table-wrap tbody tr:hover{background:var(--vscode-list-hoverBackground)}
.value-panel{margin-top:12px}.value-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.value-head h2{margin:0}.value-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin:14px 0 6px}.value-metric{background:var(--vscode-editor-background);border:1px solid var(--line);border-radius:8px;padding:10px 12px}.value-metric .label{font-size:11px}.value-metric .value{font-size:18px;margin-top:3px}.verdict{padding:3px 9px;border-radius:99px;font-size:12px;font-weight:700}.verdict.value{color:var(--green);border:1px solid var(--green)}.verdict.expensive{color:var(--amber);border:1px solid var(--amber)}.verdict.unknown{color:var(--muted);border:1px solid var(--line)}.credit-input{display:flex;align-items:center;gap:6px;color:var(--muted);font-size:12px}.credit-input input{width:96px;padding:5px 7px;color:var(--vscode-foreground);background:var(--vscode-editor-background);border:1px solid var(--line);border-radius:5px}.value-table td:first-child,.value-table th:first-child{text-align:left}.value-note{color:var(--muted);font-size:11px;line-height:1.55;margin-top:12px;border-top:1px solid var(--line);padding-top:10px}.value-metric .value.highlight{color:var(--green)}.value-metric .value.neg{color:var(--red)}.value-table table{min-width:880px}.value-table td:first-child,.value-table th:first-child{text-align:left}.plan-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:14px}.plan-grid label{display:block;color:var(--muted);font-size:11px}.plan-grid input,.plan-grid select{display:block;width:100%;margin-top:5px;padding:7px 9px;color:var(--vscode-foreground);background:var(--vscode-editor-background);border:1px solid var(--line);border-radius:5px;font:inherit}.plan-derived{color:var(--green);font-size:12px;font-weight:600}.verdict.free{color:var(--green);border:1px solid var(--green)}.chart svg{display:block;width:100%;height:auto}.charts{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px}.hm-scroll{overflow:auto;max-height:280px}.hm-head,.hm-row{display:grid;grid-template-columns:48px repeat(24,1fr);gap:2px;align-items:center;min-width:640px}.hm-head span{font-size:9px;color:var(--muted);text-align:center}.hm-day{font-size:10px;color:var(--muted)}.hm-cell{display:block;height:11px;border-radius:2px}.period-stats{display:flex;gap:16px;flex-wrap:wrap;margin-top:12px;font-size:11px;color:var(--muted)}.period-item b{color:var(--vscode-foreground);font-weight:600}@media(max-width:820px){.charts{grid-template-columns:1fr}}
</style></head><body><main aria-busy="true">
<header><div><h1>Trae Use Token</h1><div class="sub">本地 Token、缓存与积分观测</div></div><div class="status"><span id="dot" class="dot"></span><span id="status">正在连接</span></div></header>
<nav class="range-bar" aria-label="采集时间范围"><div class="range-tabs" role="tablist"><button class="range-tab" role="tab" data-range="day" aria-selected="false">今日</button><button class="range-tab" role="tab" data-range="week" aria-selected="false">本周</button><button class="range-tab" role="tab" data-range="month" aria-selected="false">本月</button><button class="range-tab" role="tab" data-range="last30" aria-selected="true">近 30 天</button><button class="range-tab" role="tab" data-range="all" aria-selected="false">全部记录</button></div><span id="rangeCaption" class="range-caption">今天 00:00 起采集的记录</span></nav>
<p>按扩展收到记录的时间汇总。查看旧回复可能补录历史账单，采集记录可能不完整。</p>
<p id="accountCredits" hidden></p>
<section class="cards"><div class="card"><div class="label">记录条数</div><div class="value" id="calls">0</div></div><div class="card"><div class="label">已采集 Token</div><div class="value" id="tokens">0</div></div><div class="card"><div class="label">缓存命中率</div><div class="value" id="cache">0<span class="unit">%</span></div></div><div class="card"><div class="label">已记录积分</div><div class="value" id="credits">0</div></div></section>
<section class="panel plan-panel"><div class="value-head"><h2>套餐与积分成本</h2><span id="planDerived" class="plan-derived"></span></div><div class="plan-grid"><label>套餐<select id="planType"><option value="free">免费版</option><option value="lite">会员 Lite · 2,000 积分/月</option><option value="pro">会员 Pro · 4,000 积分/月</option><option value="pro-plus">会员 Pro+ · 12,000 积分/月</option><option value="ultra">会员 Ultra · 40,000 积分/月</option><option value="custom">自定义</option></select></label><label>计费方式<select id="planBilling"><option value="first">首月优惠</option><option value="renew">连续包月 9 折</option><option value="single">单月原价</option><option value="annual">年费 8.3 折（折算月费）</option></select></label><label>套餐月积分<input id="planCredits" type="number" min="0" step="100" value="0"></label><label>月费（元）<input id="planMonthly" type="number" min="0" step="0.01" value="0"></label><label>签到/活动积分（每月合计）<input id="planBonus" type="number" min="0" step="100" value="3000"></label></div><div class="value-note" id="planNote"></div></section>
<section class="panel value-panel"><div class="value-head"><h2 id="valueTitle">积分价值 · 近 30 天</h2><div id="verdict" class="verdict unknown">等待数据</div></div><div class="value-summary" id="valueSummary"></div><div class="table-wrap value-table" tabindex="0" role="region" aria-label="按模型计算的价值，可滚动"><table><thead><tr><th>模型</th><th>Token</th><th>实际积分</th><th>积分/百万</th><th>官方价值 ¥</th><th>每积分价值 ¥</th><th>直调 ¥/百万</th><th>等效 ¥/百万</th><th>结论</th></tr></thead><tbody id="valueRows"></tbody></table></div><div class="value-note" id="valueNote"></div></section>
<section class="charts"><div class="panel chart"><h2>每日 Token 趋势</h2><div id="tokenTrend"></div></div><div class="panel chart"><h2>每日积分消耗</h2><div id="creditTrend"></div></div></section><section class="panel"><h2>活跃时段热力图</h2><div id="heatmap"></div><div class="period-stats" id="periodStats"></div><div class="value-note">按本机时区的日期 × 小时统计，颜色越深表示该时段 Token 越多；最多 45 天。</div></section>
<section class="grid"><div class="panel"><h2>按模型用量</h2><div id="models" class="empty">暂无数据</div></div><div class="panel"><h2>采集记录</h2><div class="table-wrap" tabindex="0" role="region" aria-label="采集记录，可滚动"><table><thead><tr><th>采集时间</th><th>模型</th><th>输入</th><th>输出</th><th>缓存</th><th>积分</th></tr></thead><tbody id="recent"></tbody></table></div><div class="legend"><span class="actual">● 实际积分</span>　<span class="estimated">● 估算积分</span></div></div></section>
<div class="toolbar"><div><strong>记录仅保存在本机 SQLite</strong></div><div class="actions"><button id="setup">启用详细 Token 监听</button><button class="secondary" id="diagnostics">查看诊断</button><button class="secondary" id="export">导出 CSV</button></div></div>
<div id="notice" class="notice">不保存提示词、回答正文或鉴权信息。估算积分不代表 TRAE 官方账单。</div>
</main><script nonce="${token}">${chartsJs}</script><script nonce="${token}">${valueJs}</script><script nonce="${token}">
const vscode=acquireVsCodeApi(),fmt=new Intl.NumberFormat('zh-CN'),dateFmt=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}),num=v=>fmt.format(Math.round(Number(v)||0)),time=v=>{try{return dateFmt.format(new Date(v))}catch{return'—'}},esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));let activeRange='last30';const rangeCaptions={day:'今天 00:00 起采集的记录',week:'本周一 00:00 起采集的记录',month:'本月 1 日 00:00 起采集的记录',last30:'最近 30 天采集的记录',all:'全部已采集记录'};const valueTitles={day:'积分价值 · 今日',week:'积分价值 · 本周',month:'积分价值 · 本月',last30:'积分价值 · 近 30 天',all:'积分价值 · 全部记录'};function selectRange(range,notify=true){activeRange=['day','week','month','last30','all'].includes(range)?range:'last30';document.querySelector('#valueTitle').textContent=valueTitles[activeRange];document.querySelectorAll('.range-tab').forEach(button=>button.setAttribute('aria-selected',String(button.dataset.range===activeRange)));document.querySelector('#rangeCaption').textContent=rangeCaptions[activeRange];if(notify){document.querySelector('main').setAttribute('aria-busy','true');document.querySelector('#rangeCaption').dataset.loading='true';vscode.postMessage({type:'range',value:activeRange})}}
function showPlan(p,info){const fallback={type:'free',billing:'first',planCredits:0,monthlyYuan:0,bonusCredits:3000},plan=Object.assign({},fallback,p||{}),d=info||TraeValue.planToCreditYuan(plan),set=(id,v)=>{const el=document.querySelector(id);if(el&&document.activeElement!==el)el.value=v};set('#planType',plan.type);set('#planBilling',plan.billing);set('#planCredits',plan.planCredits);set('#planMonthly',plan.monthlyYuan);set('#planBonus',plan.bonusCredits);const yuan=n=>'¥'+Number(n||0).toFixed(4),label=(window.TraeValue&&TraeValue.BILLING_LABELS[plan.billing])||plan.billing;document.querySelector('#planDerived').textContent='每月可用 '+num(d.monthlyCredits)+' 积分 · 每积分成本 '+(plan.monthlyYuan>0?yuan(d.creditYuan):'¥0（免费额度）');document.querySelector('#planNote').textContent='每月可用积分 = 套餐月积分 '+num(d.planCredits)+' + 签到/活动 '+num(d.bonusCredits)+' = '+num(d.monthlyCredits)+'。每积分成本 = 月费 '+yuan(plan.monthlyYuan)+' ÷ '+num(d.monthlyCredits)+' = '+(plan.monthlyYuan>0?yuan(d.creditYuan):'¥0')+'。当前计费：'+label+'。月费为 0 时显示「免费额度」，不做价格结论；年费用年费总额 ÷ 12 折算月费。'}
function bindPlan(){const type=document.querySelector('#planType'),billing=document.querySelector('#planBilling'),credits=document.querySelector('#planCredits'),monthly=document.querySelector('#planMonthly'),bonus=document.querySelector('#planBonus'),send=()=>vscode.postMessage({type:'plan',value:{type:type.value,billing:billing.value,planCredits:Math.max(0,Number(credits.value)||0),monthlyYuan:Math.max(0,Number(monthly.value)||0),bonusCredits:Math.max(0,Number(bonus.value)||0)}});type.onchange=()=>{const preset=window.TraeValue&&TraeValue.PLAN_PRESETS[type.value];if(preset){credits.value=preset.planCredits;bonus.value=preset.bonusCredits;monthly.value=TraeValue.planPrice(type.value,billing.value)||0}send()};billing.onchange=()=>{const preset=window.TraeValue&&TraeValue.PLAN_PRESETS[type.value];if(preset)monthly.value=TraeValue.planPrice(type.value,billing.value)||0;send()};credits.oninput=()=>{if(type.value!=='custom')type.value='custom';send()};monthly.oninput=()=>{if(type.value!=='custom')type.value='custom';send()};bonus.oninput=send}
function renderCharts(s){if(window.TraeCharts){TraeCharts.renderDailyTokens('#tokenTrend',s.days);TraeCharts.renderDailyCredits('#creditTrend',s.days);TraeCharts.renderHeatmap('#heatmap',s.modelHours,s.days);TraeCharts.renderPeriodStats('#periodStats',s.modelHours)}}
function renderValue(v){const value=v||{},t=value.total||{},configured=Boolean(value.configured),f2=n=>Number(n||0).toFixed(2),yuan=n=>{const x=Number(n||0),d=Math.abs(x)<1?4:2;return '¥'+x.toLocaleString('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d})},verdict=!configured&&(t.creditsMatched||0)>0?{cls:'free',label:'免费额度'}:t.verdict==='value'?{cls:'value',label:'值'}:t.verdict==='expensive'?{cls:'expensive',label:'不值'}:{cls:'unknown',label:'待配置'},metric=(n,x,c)=>'<div class="value-metric"><div class="label">'+n+'</div><div class="value'+(c?' '+c:'')+'">'+x+'</div></div>';const badge=document.querySelector('#verdict');badge.className='verdict '+verdict.cls;badge.textContent=verdict.label;let cards=metric('消耗积分（有明细）',f2(t.creditsMatched))+metric('产生 Token',num(t.tokens))+metric('Token 官方价值',yuan(t.valueYuan),'highlight')+metric('每积分价值',t.valuePerCredit?yuan(t.valuePerCredit)+' /积分':'—','highlight')+metric('每积分成本',configured?yuan(value.creditYuan):'¥0')+metric('每积分 Token',t.tokensPerCredit?fmt.format(Math.round(t.tokensPerCredit)):'—')+metric('直调参考 ¥/百万',f2(t.referencePerMillion))+metric('等效 ¥/百万',configured?f2(t.traePerMillion):'—');if(configured)cards+=metric('积分成本',yuan(t.costYuan))+metric('净价值',yuan(t.netYuan),t.netYuan>=0?'':'neg')+metric('价值倍率',t.valueRatio?f2(t.valueRatio)+'×':'—');document.querySelector('#valueSummary').innerHTML=cards;const rows=value.models||[];document.querySelector('#valueRows').innerHTML=rows.length?rows.map(m=>'<tr><td class="model-cell" title="'+esc(m.model)+'">'+esc(m.resolvedModel&&m.resolvedModel!==m.model?m.model+' → '+m.resolvedModel:m.model)+'</td><td>'+num(m.tokens)+'</td><td>'+f2(m.creditsMatched)+'</td><td>'+(m.tokens?f2(m.creditsPerMillion):'—')+'</td><td>'+yuan(m.valueYuan)+'</td><td>'+(m.valuePerCredit?yuan(m.valuePerCredit):'—')+'</td><td>'+(m.tokens?f2(m.referencePerMillion):'—')+'</td><td>'+(configured&&m.tokens?f2(m.traePerMillion):'—')+'</td><td class="'+esc(verdict.cls)+'">'+(m.tokens?verdict.label:'—')+'</td></tr>').join(''):'<tr><td colspan="9" class="empty">暂无实际积分账单样本</td></tr>';const basis=t.basis==='fitted'?'实际账单拟合（已扣除固定费用）':t.basis==='averaged'?'实际积分均值估算':'样本不足';let note='样本 '+num(value.samples)+' 次 · 计算口径：'+basis+'。官方价值 = 非缓存输入/缓存输入/输出 token 分别按各模型官网价（元/百万）加权；DeepSeek 按北京时间高峰 9-12/14-18 与空闲两档计价；匿名模型按 glm-5.3-flash；Auto 用积分指纹推断模型族（表中标注 →）。';if((t.unmatchedCredits||0)>0)note+=' 另有 '+f2(t.unmatchedCredits)+' 积分没有逐次 Token 明细（如原生积分变化），未计入价值换算。';note+=configured?' 价值倍率 = 每积分官方价值 ÷ 每积分成本；>1 表示换到的 Token 官方价值高于积分成本。':' 填写套餐月费后可计算积分成本与价值倍率。';document.querySelector('#valueNote').textContent=note}
function render(data){const h=data.health||{},s=data.summary||{total:{},models:[]},rows=data.calls||[],t=s.total||{},series=data.timeseries||{};const account=document.querySelector('#accountCredits'),{nativeCreditsUsed:used,nativeCreditsRemaining:remaining}=h;account.hidden=!Number.isFinite(used);account.textContent=account.hidden?'':'TRAE 账户积分 · 已用 '+used.toLocaleString('zh-CN')+(Number.isFinite(remaining)?' · 剩余 '+remaining.toLocaleString('zh-CN'):'');document.querySelector('#calls').textContent=num(t.calls);document.querySelector('#tokens').textContent=num(t.total_tokens);const rate=t.prompt_tokens?100*t.cached_tokens/t.prompt_tokens:0;document.querySelector('#cache').innerHTML=rate.toFixed(1)+'<span class="unit">%</span>';const actual=Number(t.actual_credits)||0,estimated=Number(t.estimated_credits)||0,hasCredits=actual||estimated;document.querySelector('#credits').innerHTML=hasCredits?(actual+estimated).toFixed(2)+' <span class="unit">'+(actual&&estimated?'混合':actual?'实际':'估算')+'</span>':t.calls?'— <span class="unit">不适用</span>':'0.00 <span class="unit">—</span>';const models=s.models||[],max=Math.max(1,...models.map(x=>x.total_tokens));document.querySelector('#models').className='';document.querySelector('#models').innerHTML=models.length?models.map(m=>'<div class="model"><div class="model-name" title="'+esc(m.model)+'">'+esc(m.model)+'</div><div class="track"><div class="bar" style="width:'+100*m.total_tokens/max+'%"></div></div><div class="model-total">'+num(m.total_tokens)+'</div></div>').join(''):'<div class="empty">暂无数据</div>';document.querySelector('#recent').innerHTML=rows.map(c=>'<tr><td>'+time(c.observed_at)+'</td><td class="model-cell">'+esc(c.model)+'</td><td>'+num(c.prompt_tokens)+'</td><td>'+num(c.completion_tokens)+'</td><td>'+num(c.cached_tokens)+'</td><td class="'+esc(c.credit_kind)+'">'+(c.credits==null?'—':Number(c.credits).toFixed(3))+'</td></tr>').join('');const detailed=h.cdpConnected,ready=detailed||h.nativeAvailable,setup=document.querySelector('#setup');setup.disabled=Boolean(detailed);setup.textContent=detailed?'详细监听已启动':'启用详细 Token 监听';document.querySelector('#dot').classList.toggle('on',ready);document.querySelector('#status').textContent=detailed?'详细监听已连接':h.nativeAvailable?'已订阅 TRAE 任务事件':'当前 TRAE 暂不支持免重启监听';document.querySelector('#notice').className='notice';document.querySelector('#notice').textContent=detailed?(h.lastError?'CDP：'+h.lastError:'连接后会记录可获取的用量。TRAE 有时在查看回复时才返回账单。'):h.nativeAvailable?'任务事件有数据时会记录可用明细；Coding Plan 的积分显示为不适用。':'未检测到可用监听接口。';showPlan(data.plan,data.planInfo);renderCharts(series);renderValue(data.value)}
window.addEventListener('message',e=>{if(e.data.type==='snapshot'){if(e.data.value?.summary?.range)selectRange(e.data.value.summary.range,false);render(e.data.value);document.querySelector('main').setAttribute('aria-busy','false');document.querySelector('#rangeCaption').dataset.loading='false'}if(e.data.type==='error'){document.querySelector('main').setAttribute('aria-busy','false');document.querySelector('#rangeCaption').dataset.loading='false';document.querySelector('#notice').className='notice error';document.querySelector('#notice').textContent=e.data.message}});document.querySelectorAll('.range-tab').forEach(button=>button.onclick=()=>selectRange(button.dataset.range));document.querySelector('#export').onclick=()=>vscode.postMessage({type:'export',range:activeRange});document.querySelector('#setup').onclick=()=>vscode.postMessage({type:'start'});document.querySelector('#diagnostics').onclick=()=>vscode.postMessage({type:'diagnostics'});bindPlan();selectRange('last30',false);document.querySelector('#rangeCaption').dataset.loading='true';vscode.postMessage({type:'ready',range:activeRange});
</script></body></html>`;
}

async function postSnapshot() {
  if (!dashboardPanel) return;
  const version = ++dashboardSnapshotVersion;
  try {
    const value = await snapshot();
    if (version !== dashboardSnapshotVersion) return;
    await dashboardPanel.webview.postMessage({ type: "snapshot", value });
  } catch (error) {
    if (version !== dashboardSnapshotVersion) return;
    await dashboardPanel.webview.postMessage({ type: "error", message: `读取监控数据失败：${error.message}` });
  }
}

async function openDashboard() {
  try {
    await ensureRuntime(activeContext, false);
  } catch (error) {
    vscode.window.showErrorMessage(`无法启动用量监控：${error.message}`);
    return;
  }
  if (dashboardPanel) {
    dashboardPanel.reveal(vscode.ViewColumn.One);
    await postSnapshot();
    return;
  }
  dashboardPanel = vscode.window.createWebviewPanel("traeUsage.dashboard", "Trae Use Token",
    vscode.ViewColumn.One, { enableScripts: true, retainContextWhenHidden: true });
  dashboardPanel.webview.html = dashboardHtml(dashboardPanel.webview);
  dashboardPanel.webview.onDidReceiveMessage(async (message) => {
    if (message.type === "ready") {
      dashboardRange = ["day", "week", "month", "last30", "all"].includes(message.range) ? message.range : "day";
      await postSnapshot();
    } else if (message.type === "range") {
      dashboardRange = ["day", "week", "month", "last30", "all"].includes(message.value) ? message.value : "day";
      await postSnapshot();
    } else if (message.type === "export") await exportCsv(message.range);
    else if (message.type === "plan") {
      await vscode.workspace.getConfiguration("traeUsage").update("plan", JSON.stringify(message.value), vscode.ConfigurationTarget.Global);
      await postSnapshot();
    }
    else if (message.type === "creditYuan") {
      const parsed = Number(message.value);
      await vscode.workspace.getConfiguration("traeUsage").update("creditYuan",
        Number.isFinite(parsed) && parsed >= 0 ? parsed : 0, vscode.ConfigurationTarget.Global);
      await postSnapshot();
    }
    else if (message.type === "start") await oneClickStart();
    else if (message.type === "diagnostics") await showDiagnostics();
  }, undefined, activeContext.subscriptions);
  const refreshTimer = setInterval(() => {
    if (dashboardPanel) void postSnapshot();
  }, 5000);
  activeContext.subscriptions.push({ dispose: () => clearInterval(refreshTimer) });
  dashboardPanel.onDidDispose(() => { clearInterval(refreshTimer); dashboardPanel = undefined; });
}

async function showDiagnostics() {
  output.clear();
  output.appendLine(`Trae Use Token ${activeContext.extension.packageJSON.version}`);
  output.appendLine(`Extension ID: ${activeContext.extension.id}`);
  output.appendLine(`TRAE: ${vscode.version}`);
  output.appendLine(`Node: ${process.versions.node}`);
  output.appendLine(`Platform: ${process.platform} ${process.arch}`);
  output.appendLine(`App root: ${vscode.env.appRoot}`);
  if (process.platform === "win32") {
    const detected = platformRelaunchSpec().candidates.find((candidate) => fs.existsSync(candidate));
    output.appendLine(`TRAE executable: ${detected || "not detected"}`);
  }
  output.appendLine(`CDP port: ${config().cdpPort}`);
  output.appendLine(`Service port: ${config().servicePort}`);
  output.appendLine(`Database: ${databasePath(activeContext)}`);
  const allCommands = await vscode.commands.getCommands(true);
  output.appendLine(`Native task event: ${typeof vscode.icubeAI?.onAiTaskComplete === "function"}`);
  output.appendLine(`Native credits command: ${allCommands.includes(NATIVE_CREDITS_COMMAND)}`);
  if (allCommands.includes(NATIVE_CREDITS_COMMAND)) {
    try {
      const nativeCredits = await vscode.commands.executeCommand(NATIVE_CREDITS_COMMAND);
      const numericFields = [];
      const visit = (value, path = [], depth = 0) => {
        if (!value || typeof value !== "object" || depth > 5) return;
        for (const [key, child] of Object.entries(value)) {
          const nextPath = [...path, key];
          if (typeof child === "number" || typeof child === "boolean" || child === null) {
            numericFields.push(`${nextPath.join(".")}=${child}`);
          } else if (child && typeof child === "object") {
            visit(child, nextPath, depth + 1);
          }
        }
      };
      visit(nativeCredits);
      output.appendLine(`Native credits fields: ${numericFields.join(", ") || "none"}`);
    } catch (error) {
      output.appendLine(`Native credits error: ${error.message}`);
    }
  }
  try {
    const value = await snapshot();
    output.appendLine(`Connected: ${Boolean(value.health.cdpConnected)}`);
    output.appendLine(`Mode: ${value.health.mode || "waiting"}`);
    output.appendLine(`Native available: ${Boolean(value.health.nativeAvailable)}`);
    output.appendLine(`Native task events: ${value.health.nativeTaskEvents ?? "unavailable"}`);
    output.appendLine(`Native task events with token counts: ${value.health.nativeTaskEventsWithTokenCounts ?? "unavailable"}`);
    output.appendLine(`CDP targets: ${value.health.cdpTargets || 0}`);
    output.appendLine(`Breakpoints: ${value.health.breakpointCount || 0}`);
    output.appendLine(`Last usage: ${value.health.lastUsageAt || "none"}`);
    output.appendLine(`Calls: ${value.summary.total.calls || 0}`);
  } catch (error) {
    output.appendLine(`Service error: ${error.message}`);
  }
  output.show(true);
}

async function updateStatus() {
  let current = await health();
  if (!current && config().autoStart) {
    try { current = await ensureRuntime(activeContext, false); } catch (error) {
      output?.appendLine(`[runtime] 自动启动失败：${error.message}`);
    }
  }

  if (!current) {
    statusBar.command = "traeUsage.startMonitor";
    statusBar.text = "$(error) Trae Use Token";
    statusBar.tooltip = "监控运行时未启动；点击一键启动";
    statusBar.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
  } else {
    statusBar.command = current.cdpConnected || current.nativeAvailable ? "traeUsage.openDashboard" : "traeUsage.startMonitor";
    try {
      const summary = await getJson(`${serviceUrl()}/api/summary`);
      const total = summary.total || {};
      const credits = Number(total.actual_credits || 0) + Number(total.estimated_credits || 0);
      const calls = Number(total.calls || 0);
      const tokens = Number(total.total_tokens || 0).toLocaleString();
      statusBar.text = credits > 0
        ? `$(pulse) ${calls} 条 · ${tokens} Token · ${credits.toFixed(2)}`
        : `$(pulse) ${calls} 条 · ${tokens} Token`;
    } catch {
      statusBar.text = "$(pulse) Trae Use Token";
    }
    statusBar.tooltip = current.cdpConnected
      ? `已连接 TRAE（${current.cdpTargets || 0} 个 CDP 目标，${current.breakpointCount || 0} 个采集点）`
      : current.nativeAvailable
        ? "免重启调用监听已启动；点击查看仪表盘"
        : "当前 TRAE 未提供免重启接口；点击启用详细监听";
    statusBar.backgroundColor = current.cdpConnected || current.nativeAvailable
      ? undefined : new vscode.ThemeColor("statusBarItem.warningBackground");
  }
  statusBar.show();
  if (dashboardPanel) await postSnapshot();
}

async function activate(context) {
  activeContext = context;
  output = vscode.window.createOutputChannel("Trae Use Token");
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  statusBar.command = "traeUsage.openDashboard";
  context.subscriptions.push(output, statusBar);

  context.subscriptions.push(vscode.commands.registerCommand("traeUsage.openDashboard", openDashboard));
  context.subscriptions.push(vscode.commands.registerCommand("traeUsage.startMonitor", oneClickStart));
  context.subscriptions.push(vscode.commands.registerCommand("traeUsage.exportCsv", exportCsv));
  context.subscriptions.push(vscode.commands.registerCommand("traeUsage.copyLaunchCommand", copyLaunchCommand));
  context.subscriptions.push(vscode.commands.registerCommand("traeUsage.showDiagnostics", showDiagnostics));
  context.subscriptions.push(vscode.window.registerUriHandler({
    async handleUri(uri) {
      if (uri.path === "/dashboard") await openDashboard();
      else if (uri.path === "/diagnostics") await showDiagnostics();
    }
  }));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(async (event) => {
    if (!event.affectsConfiguration("traeUsage")) return;
    await stopOwnedRuntime();
    await startNativeBridge(context);
    await updateStatus();
  }));

  if (config().autoStart) {
    try { await ensureRuntime(context, false); } catch (error) {
      output.appendLine(`[runtime] 激活时启动失败：${error.stack || error.message}`);
    }
  }
  await startNativeBridge(context);
  await updateStatus();
  statusTimer = setInterval(() => void updateStatus(), 3000);
}

async function deactivate() {
  clearInterval(statusTimer);
  nativeBridge?.dispose();
  await stopOwnedRuntime();
}

module.exports = { activate, deactivate };
