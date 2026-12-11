import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { priceOf, priceAt, isPeakTime, inferModelFromCredits, fitRates, analyzeValue, planToCreditYuan,
  planPrice, PLAN_PRESETS, REFERENCE_PRICES, TIERED_PRICES } = require("../public/value.cjs");

function fixtureCalls(count = 5) {
  return Array.from({ length: count }, (_, index) => ({
    model: "DeepSeek-V4-Flash",
    observed_at: new Date(Date.UTC(2026, 11, 7, 10, index)).toISOString(),
    prompt_tokens: 10000,
    completion_tokens: 100,
    total_tokens: 10100,
    cached_tokens: 0,
    credits: 0.0208,
    credit_kind: "actual"
  }));
}

test("uses the official DeepSeek tiered prices and glm-5.3-flash for anonymous models", () => {
  assert.deepEqual(REFERENCE_PRICES["glm-5.3-flash"], [0.8, 2.8, 0.23]);
  assert.deepEqual(priceOf("glm-5.3-flash").price, [0.8, 2.8, 0.23]);
  assert.deepEqual(priceOf("DeepSeek-V4-Flash").price, [1, 4, 0.02]);
  assert.deepEqual(TIERED_PRICES["deepseek-v4.1-flash"].peak, [2, 8, 0.04]);
  const anonymous = priceOf("匿名模型");
  assert.deepEqual(anonymous.price, [0.8, 2.8, 0.23]);
  assert.match(anonymous.source, /匿名模型/u);
  assert.deepEqual(priceOf("deepseek-v4-flash", { "deepseek-v4-flash": [9, 9, 9] }).price, [9, 9, 9]);
});

test("fits credit rates from uncached input, cached input and output", () => {
  const rows = [
    [10000, 2000, 100], [14000, 0, 140], [8000, 6000, 60],
    [18000, 1000, 300], [6000, 3000, 220], [12000, 4500, 180]
  ].map(([uncached, cached, output]) => ({
    uncached, cached, output,
    credits: uncached * 2e-6 + cached * 0.5e-6 + output * 8e-6
  }));
  const rates = fitRates(rows);
  assert.ok(rates);
  assert.ok(Math.abs(rates[0] - 2e-6) < 1e-10);
  assert.ok(Math.abs(rates[1] - 0.5e-6) < 1e-10);
  assert.ok(Math.abs(rates[2] - 8e-6) < 1e-10);
  assert.equal(fitRates(rows.slice(0, 2)), null);
});

test("computes tokens per credit and a price verdict only when configured", () => {
  const calls = fixtureCalls();
  const summary = { models: [{ model: "DeepSeek-V4-Flash", calls: 5, total_tokens: 50500,
    cached_tokens: 0, actual_credits: 0.104, estimated_credits: 0 }] };
  const free = analyzeValue({ summary, calls });
  assert.equal(free.configured, false);
  assert.equal(free.samples, 5);
  assert.equal(free.total.verdict, "unknown");
  assert.ok(free.total.creditsPerMillion > 2 && free.total.creditsPerMillion < 2.1);
  assert.ok(free.total.tokensPerCredit > 480000);

  const cheap = analyzeValue({ summary, calls, creditYuan: 0.5 });
  assert.equal(cheap.total.verdict, "value");
  assert.ok(Math.abs(cheap.total.ratio - 1) < 0.01);

  const expensive = analyzeValue({ summary, calls, creditYuan: 1 });
  assert.equal(expensive.total.verdict, "expensive");
  assert.ok(expensive.total.ratio > 1.9);
});

test("uses real TRAE plan allowances and billing modes", () => {
  assert.equal(PLAN_PRESETS.lite.planCredits, 2000);
  assert.equal(PLAN_PRESETS.pro.planCredits, 4000);
  assert.equal(PLAN_PRESETS["pro-plus"].planCredits, 12000);
  assert.equal(PLAN_PRESETS.ultra.planCredits, 40000);
  assert.equal(planPrice("pro", "first"), 69);
  assert.equal(planPrice("pro", "renew"), 89);
  assert.equal(planPrice("pro", "single"), 99);
  assert.equal(planPrice("pro", "annual"), 82.17);
  const pro = planToCreditYuan({ type: "pro", billing: "renew", planCredits: 4000, monthlyYuan: 89, bonusCredits: 6000 });
  assert.equal(pro.planCredits, 4000);
  assert.equal(pro.monthlyCredits, 10000);
  assert.ok(Math.abs(pro.creditYuan - 0.0089) < 1e-12);
  const legacy = planToCreditYuan({ monthlyYuan: 60, dailyCredits: 100, bonusCredits: 0 });
  assert.equal(legacy.monthlyCredits, 3000);
  assert.ok(Math.abs(legacy.creditYuan - 0.02) < 1e-12);
});

test("computes official token value and separates credits without token detail", () => {
  const calls = fixtureCalls();
  const summary = { models: [
    { model: "DeepSeek-V4-Flash", calls: 5, total_tokens: 50500,
      cached_tokens: 0, actual_credits: 0.104, estimated_credits: 0 },
    { model: "TRAE 原生积分", calls: 1, total_tokens: 0,
      cached_tokens: 0, actual_credits: 9.89, estimated_credits: 0 }
  ] };
  const value = analyzeValue({ summary, calls });
  // 50000 输入 token × ¥1/百万 + 500 输出 token × ¥4/百万 = ¥0.052
  assert.ok(Math.abs(value.total.valueYuan - 0.052) < 1e-9);
  assert.ok(Math.abs(value.total.creditsMatched - 0.104) < 1e-9);
  assert.ok(Math.abs(value.total.unmatchedCredits - 9.89) < 1e-9);
  assert.ok(Math.abs(value.total.valuePerCredit - 0.052 / 0.104) < 1e-9);
  assert.equal(value.total.valueRatio, null);
  const paid = analyzeValue({ summary, calls, creditYuan: 0.5 });
  assert.ok(Math.abs(paid.total.costYuan - 0.052) < 1e-9);
  assert.ok(Math.abs(paid.total.netYuan) < 1e-9);
  assert.ok(paid.total.valueRatio > 0.99 && paid.total.valueRatio < 1.01);
});

test("excludes estimated credits and reports insufficient samples honestly", () => {
  const calls = fixtureCalls(3).concat([{
    model: "DeepSeek-V4-Flash", prompt_tokens: 10000, completion_tokens: 100, total_tokens: 10100,
    cached_tokens: 0, credits: 0.0208, credit_kind: "estimated"
  }]);
  const value = analyzeValue({ calls, creditYuan: 1 });
  assert.equal(value.samples, 3);
  assert.equal(value.total.basis, "averaged");
  assert.equal(value.total.verdict, "expensive");

  const empty = analyzeValue({ calls: [], summary: { models: [] } });
  assert.equal(empty.total.basis, "insufficient");
  assert.equal(empty.total.verdict, "unknown");
  assert.equal(empty.models.length, 0);
});

test("applies Beijing peak/off-peak DeepSeek prices and holiday override", () => {
  assert.equal(isPeakTime("2026-12-11T01:00:00Z"), true);   // 周五 09:00
  assert.equal(isPeakTime("2026-12-11T03:00:00Z"), true);   // 周五 11:00
  assert.equal(isPeakTime("2026-12-11T04:00:00Z"), false);  // 周五 12:00
  assert.equal(isPeakTime("2026-12-11T10:00:00Z"), false);  // 周五 18:00
  assert.equal(isPeakTime("2026-12-12T02:00:00Z"), false);  // 周六 10:00
  assert.equal(isPeakTime("2026-12-11T02:00:00Z", ["2026-12-11"]), false);
  assert.deepEqual(priceAt("DeepSeek-V4.1-Flash", "2026-12-11T01:00:00Z").price, [2, 8, 0.04]);
  assert.deepEqual(priceAt("DeepSeek-V4.1-Flash", "2026-12-11T04:00:00Z").price, [1, 4, 0.02]);
  assert.deepEqual(priceAt("DeepSeek-V4.1-Flash", "2026-12-11T01:00:00Z", null, ["2026-12-11"]).price, [1, 4, 0.02]);
});

test("values cached DeepSeek tokens with the time-window price", () => {
  const call = (hour) => ({ model: "DeepSeek-V4.1-Flash", observed_at: hour,
    prompt_tokens: 1000000, cached_tokens: 900000, completion_tokens: 10000,
    total_tokens: 1010000, credits: 1, credit_kind: "actual" });
  const peak = analyzeValue({ calls: [call("2026-12-11T01:00:00Z")] });
  const off = analyzeValue({ calls: [call("2026-12-11T04:00:00Z")] });
  // 高峰: 10万×¥2 + 90万×¥0.04 + 1万×¥8 = ¥0.316；空闲恰为一半。
  assert.ok(Math.abs(peak.total.valueYuan - 0.316) < 1e-9);
  assert.ok(Math.abs(off.total.valueYuan - 0.158) < 1e-9);
});

test("infers the model family behind Auto from billing credits", () => {
  const rows = [
    { uncached: 1000000, cached: 0, output: 0, credits: 1 },
    { uncached: 0, cached: 1000000, output: 0, credits: 0.02 },
    { uncached: 0, cached: 0, output: 1000000, credits: 4 }
  ];
  const inferred = inferModelFromCredits({ rows });
  assert.ok(inferred);
  assert.equal(inferred.model, "deepseek-v4.1-flash");
  assert.ok(inferred.relative < 0.01);
  assert.equal(inferModelFromCredits({ rows: rows.slice(0, 1) }), null);

  const autoCalls = [
    { model: "Auto", observed_at: "2026-12-11T01:00:00Z", prompt_tokens: 1000000,
      cached_tokens: 0, completion_tokens: 0, total_tokens: 1000000, credits: 1, credit_kind: "actual" },
    { model: "Auto", observed_at: "2026-12-11T01:00:00Z", prompt_tokens: 0,
      cached_tokens: 1000000, completion_tokens: 0, total_tokens: 1000000, credits: 0.02, credit_kind: "actual" }
  ];
  const value = analyzeValue({ calls: autoCalls });
  assert.equal(value.models[0].resolvedModel, "deepseek-v4.1-flash");
  assert.match(value.models[0].priceSource, /积分指纹推断/u);
  assert.ok(Math.abs(value.total.valueYuan - 2.04) < 1e-9);
});


test("infers Auto model family across peak and off-peak rows", () => {
  const rows = [
    { uncached: 1000000, cached: 0, output: 0, credits: 2, observedAt: "2026-12-11T01:00:00Z" },
    { uncached: 1000000, cached: 0, output: 0, credits: 1, observedAt: "2026-12-11T04:00:00Z" }
  ];
  const inferred = inferModelFromCredits({ rows });
  assert.ok(inferred);
  assert.equal(inferred.model, "deepseek-v4.1-flash");
  assert.ok(inferred.relative < 0.01);
});


test("resolves every model listed in the TRAE picker to its verified official price", () => {
  const expected = {
    "Kuka-T": [0, 0, 0],
    "Seed-2.1-Turbo": [3, 15, 0.6],
    "Seed-2.1-Pro-0915": [6, 30, 1.2],
    "Seed-Evolving": [6, 30, 1.2],
    "Seed-Code": [1, 4, 0.2],
    "GLM-5.4": [8, 28, 2],
    "GLM-5.3-Flash": [0.8, 2.8, 0.23],
    "GLM-5.3-FlashX": [2, 7, 0.57],
    "GLM-5.3": [8, 28, 2],
    "MiniMax-M4": [5, 20, 0.3],
    "MiniMax-M3.1-Flash": [1, 4, 0.1],
    "MiniMax-M3": [2.1, 8.4, 0.42],
    "DeepSeek-V4-Pro": [4.5, 13.5, 0.15],
    "Kimi-K3": [20, 100, 2],
    "Kimi-K3.1-Pro": [13, 68, 1.3],
    "Kimi-K3.1-Pro-Highspeed": [26, 136, 1.3],
    "MiMo-V2.6-Flash": [1, 2, 0.02],
    "MiMo-V2.6-Pro": [3, 6, 0.025],
    "Step-5": [7, 20, 0.7],
    "Qwen4-Max": [10, 30, 1],
    "Qwen3.8-Flash": [0.8, 2.7, 0.1],
    "Qwen3.8-Max": [12, 36, 1.5],
    "HY3": [1, 4, 0.25],
    "Claude-Opus-5": [36, 180, 3.6]
  };
  for (const [model, price] of Object.entries(expected)) {
    const info = priceOf(model);
    assert.deepEqual(info.price, price, model + ' -> ' + info.key);
  }
  assert.equal(priceOf("Claude-Opus-4.8").price[0], 36);
});
