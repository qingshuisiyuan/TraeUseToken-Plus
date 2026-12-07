import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { priceOf, fitRates, analyzeValue, planToCreditYuan, planPrice, PLAN_PRESETS, REFERENCE_PRICES } = require("../public/value.cjs");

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

test("uses the WorkBuddy reference price table and glm-5.3-flash for anonymous models", () => {
  assert.deepEqual(REFERENCE_PRICES["glm-5.3-flash"], [2, 8, 0.4]);
  assert.deepEqual(priceOf("glm-5.3-flash").price, [2, 8, 0.4]);
  assert.deepEqual(priceOf("DeepSeek-V4-Flash").price, [1, 4, 0.2]);
  const anonymous = priceOf("匿名模型");
  assert.deepEqual(anonymous.price, [2, 8, 0.4]);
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