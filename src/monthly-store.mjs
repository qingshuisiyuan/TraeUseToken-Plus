import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { UsageStore, rowsToCsv } from "./store.mjs";

// 按月分文件存储：usage.db 是兼容基准路径，实际写入 usage-YYYY-MM.db。
// 首次启动时把旧版单库原样迁移到对应月份文件，并把旧文件改名为 .legacy-* 留档。
export class MonthlyUsageStore extends EventEmitter {
  constructor(basePath, { migrate = true } = {}) {
    super();
    this.dir = dirname(basePath);
    this.prefix = basename(basePath).replace(/\.db$/iu, "");
    this.legacyPath = basePath;
    this.stores = new Map();
    mkdirSync(this.dir, { recursive: true });
    if (migrate) this.migrateLegacy();
    this.discover();
  }

  pathForMonth(month) {
    return join(this.dir, this.prefix + "-" + month + ".db");
  }

  listMonthlyFiles() {
    if (!existsSync(this.dir)) return [];
    const escaped = this.prefix.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const re = new RegExp("^" + escaped + "-(\\d{4})-(\\d{2})\\.db$", "u");
    return readdirSync(this.dir).filter((name) => re.test(name))
      .map((name) => join(this.dir, name)).sort();
  }

  discover() {
    for (const path of this.listMonthlyFiles()) {
      const month = basename(path).replace(/\.db$/iu, "").slice(this.prefix.length + 1);
      this.storeForMonth(month);
    }
  }

  storeForMonth(month) {
    if (!/^\d{4}-\d{2}$/u.test(String(month))) throw new Error("invalid month: " + month);
    if (!this.stores.has(month)) {
      const store = new UsageStore(this.pathForMonth(month));
      store.on("call", (row) => this.emit("call", row));
      this.stores.set(month, store);
    }
    return this.stores.get(month);
  }

  migrateLegacy() {
    if (!existsSync(this.legacyPath) || this.listMonthlyFiles().length) return;
    const legacy = new UsageStore(this.legacyPath);
    for (const row of legacy.rows()) {
      const month = String(row.observed_at || "").slice(0, 7);
      if (/^\d{4}-\d{2}$/u.test(month)) this.storeForMonth(month).insertRaw(row);
    }
    legacy.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    legacy.close();
    const stamp = Date.now();
    renameSync(this.legacyPath, this.legacyPath + ".legacy-" + stamp);
    for (const suffix of ["-wal", "-shm"]) {
      const path = this.legacyPath + suffix;
      if (existsSync(path)) renameSync(path, path + ".legacy-" + stamp);
    }
  }

  files() { return this.listMonthlyFiles(); }

  record(event) {
    const month = String(event.observedAt ?? new Date().toISOString()).slice(0, 7);
    return this.storeForMonth(month).record(event);
  }

  hasBilling(id) {
    for (const store of this.stores.values()) if (store.hasBilling(id)) return true;
    return false;
  }

  summary(since = null) {
    const total = { calls: 0, total_tokens: 0, prompt_tokens: 0, completion_tokens: 0,
      cached_tokens: 0, actual_credits: 0, estimated_credits: 0 };
    const models = new Map();
    for (const store of this.stores.values()) {
      const summary = store.summary(since);
      for (const key of Object.keys(total)) total[key] += Number(summary.total[key]) || 0;
      for (const item of summary.models) {
        const entry = models.get(item.model) || { model: item.model, calls: 0, total_tokens: 0,
          cached_tokens: 0, actual_credits: 0, estimated_credits: 0 };
        for (const key of ["calls", "total_tokens", "cached_tokens", "actual_credits", "estimated_credits"]) {
          entry[key] += Number(item[key]) || 0;
        }
        models.set(item.model, entry);
      }
    }
    return { total, models: Array.from(models.values()).sort((a, b) => b.total_tokens - a.total_tokens) };
  }

  recent(limit = 100, since = null) {
    const rows = [];
    for (const store of this.stores.values()) rows.push(...store.recent(limit, since));
    rows.sort((a, b) => String(b.observed_at).localeCompare(String(a.observed_at)) || b.id - a.id);
    return rows.slice(0, Math.min(1000, Math.max(1, limit)));
  }

  timeseries(since = null) {
    const result = { days: [], hours: [], modelHours: [], modelDays: [] };
    for (const store of this.stores.values()) {
      const series = store.timeseries(since);
      for (const key of Object.keys(result)) result[key].push(...series[key]);
    }
    result.days.sort((a, b) => a.day.localeCompare(b.day));
    result.hours.sort((a, b) => a.hour.localeCompare(b.hour));
    result.modelHours.sort((a, b) => a.hour.localeCompare(b.hour));
    result.modelDays.sort((a, b) => a.day.localeCompare(b.day));
    return result;
  }

  rows(since = null) {
    const rows = [];
    for (const store of this.stores.values()) rows.push(...store.rows(since));
    rows.sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)) || a.id - b.id);
    return rows;
  }

  csv(since = null) { return rowsToCsv(this.rows(since)); }

  close() {
    for (const store of this.stores.values()) {
      store.removeAllListeners("call");
      store.close();
    }
    this.stores.clear();
  }
}
