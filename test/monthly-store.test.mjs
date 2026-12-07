import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { MonthlyUsageStore } from "../src/monthly-store.mjs";
import { UsageStore } from "../src/store.mjs";

test("splits records into one SQLite file per month and aggregates them", () => {
  const dir = mkdtempSync(join(tmpdir(), "trae-monthly-store-test-"));
  const base = join(dir, "usage.db");
  const store = new MonthlyUsageStore(base);
  try {
    store.record({ source: "billing", model: "GLM-5.3-Flash", observedAt: new Date(2026, 10, 15, 10).toISOString(),
      promptTokens: 1000, completionTokens: 100, totalTokens: 1100, cachedTokens: 500, credits: 0.2 });
    store.record({ source: "billing", model: "DeepSeek-V4-Flash", observedAt: new Date(2026, 11, 5, 9).toISOString(),
      promptTokens: 2000, completionTokens: 200, totalTokens: 2200, cachedTokens: 1000, credits: 0.3 });
    const files = store.files().map((file) => basename(file)).sort();
    assert.deepEqual(files, ["usage-2026-11.db", "usage-2026-12.db"]);
    const summary = store.summary();
    assert.equal(summary.total.calls, 2);
    assert.equal(summary.total.total_tokens, 3300);
    assert.equal(summary.models.length, 2);
    assert.equal(store.recent(10).length, 2);
    assert.equal(store.timeseries().days.length, 2);
    assert.match(store.csv(), /GLM-5\.3-Flash/u);
  } finally { store.close(); }
});

test("migrates an existing single usage.db into monthly files", () => {
  const dir = mkdtempSync(join(tmpdir(), "trae-monthly-migration-test-"));
  const base = join(dir, "usage.db");
  const legacy = new UsageStore(base);
  legacy.record({ source: "billing", model: "Seed-Code", observedAt: new Date(2026, 11, 1, 12).toISOString(),
    promptTokens: 50, completionTokens: 5, totalTokens: 55, credits: 0.01 });
  legacy.close();
  const store = new MonthlyUsageStore(base);
  try {
    assert.deepEqual(store.files().map((file) => basename(file)), ["usage-2026-12.db"]);
    assert.equal(store.summary().total.total_tokens, 55);
    assert.ok(readdirSync(dir).some((name) => name.startsWith("usage.db.legacy-")));
    assert.equal(existsSync(base), false);
  } finally { store.close(); }
});
