(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TraeValue = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // 官方直调参考价：元 / 百万 token，顺序为 [输入, 输出, 缓存命中]。
  // 与 WorkBuddy 用量看板使用同一份价格口径；匿名模型按 glm-5.3-flash 计价。
  const REFERENCE_PRICES = {
    "deepseek-v4-flash": [1, 4, 0.2],
    "deepseek-v4-pro": [2, 8, 0.5],
    "deepseek-v4.1-flash": [1, 4, 0.2],
    "deepseek": [2, 8, 0.5],
    "glm-5.3-flash": [2, 8, 0.4],
    "glm-5.3": [2, 8, 0.4],
    "glm-5.2-x": [1.2, 6, 0.24],
    "glm-5.2": [0.8, 3.2, 0.16],
    "glm-5.1": [1, 4, 0.2],
    "glm-5": [1, 4, 0.2],
    "glm": [1, 4, 0.2],
    "kimi-k2.7-code": [1.5, 6, 0.3],
    "kimi": [1.5, 6, 0.3],
    "qwen3.7-plus": [2.4, 9.6, 0.48],
    "qwen": [2.4, 9.6, 0.48],
    "minimax-m3": [1, 5, 0.2],
    "m3": [1, 5, 0.2],
    "seed-2.1-pro": [4, 16, 0.8],
    "seed-2.1-turbo": [4, 16, 0.8],
    "seed-code": [1, 4, 0.2],
    "hy3": [4, 16, 0.8],
    "hy": [4, 16, 0.8],
    "claude-opus-5": [150, 750, 15],
    "claude-opus-4-8": [110, 550, 11],
    "claude": [110, 550, 11]
  };
  const FALLBACK_PRICE = REFERENCE_PRICES["glm-5.3-flash"];

  function number(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function normalizeModel(name) {
    return String(name || "unknown").trim().replace(/正式版/gu, "").toLowerCase();
  }

  function priceOf(name, overrides) {
    const key = normalizeModel(name);
    const table = Object.assign({}, REFERENCE_PRICES, overrides && typeof overrides === "object" ? overrides : {});
    const sourceOf = (matched) => Object.hasOwn(overrides || {}, matched) ? "自定义参考价" : "内置参考价";
    const exact = Object.keys(table).find((candidate) => candidate === key || key === candidate + "-flash");
    if (exact) return { price: table[exact], source: sourceOf(exact) };
    const prefix = Object.keys(table).find((candidate) => key.startsWith(candidate));
    if (prefix) return { price: table[prefix], source: sourceOf(prefix) };
    return { price: FALLBACK_PRICE, source: "匿名模型按 glm-5.3-flash" };
  }

  function emptyEntry(model) {
    return { model, calls: 0, tokens: 0, credits: 0, samples: 0,
      mix: { uncached: 0, cached: 0, output: 0 }, rows: [] };
  }

  // 无截距最小二乘：积分 = a×非缓存输入 + b×缓存输入 + c×输出（单位为积分/token）。
  // 各列先按均方根归一化，避免输入 token 远大于输出 token 时矩阵病态。
  function fitRates(rows) {
    if (rows.length < 4) return null;
    const dimensions = ["uncached", "cached", "output"];
    const scales = dimensions.map((key) => Math.sqrt(rows.reduce((sum, row) => sum + number(row[key]) ** 2, 0)));
    const active = scales.map((scale, index) => scale > 1e-9 ? index : -1).filter((index) => index >= 0);
    if (active.length === 0) return null;
    const size = active.length;
    const matrix = Array.from({ length: size }, () => new Array(size).fill(0));
    const rhs = new Array(size).fill(0);
    for (const row of rows) {
      const x = active.map((index) => number(row[dimensions[index]]) / scales[index]);
      for (let p = 0; p < size; p++) {
        rhs[p] += x[p] * row.credits;
        for (let q = 0; q < size; q++) matrix[p][q] += x[p] * x[q];
      }
    }
    const work = matrix.map((line, index) => line.concat([rhs[index]]));
    for (let column = 0; column < size; column++) {
      let pivot = column;
      for (let row = column + 1; row < size; row++) {
        if (Math.abs(work[row][column]) > Math.abs(work[pivot][column])) pivot = row;
      }
      if (Math.abs(work[pivot][column]) < 1e-10) return null;
      [work[column], work[pivot]] = [work[pivot], work[column]];
      const divisor = work[column][column];
      for (let index = column; index <= size; index++) work[column][index] /= divisor;
      for (let row = 0; row < size; row++) {
        if (row === column || work[row][column] === 0) continue;
        const factor = work[row][column];
        for (let index = column; index <= size; index++) work[row][index] -= factor * work[column][index];
      }
    }
    const rates = [0, 0, 0];
    active.forEach((dimension, index) => {
      const coefficient = work[index][size];
      if (!Number.isFinite(coefficient) || coefficient < -1e-8) rates[dimension] = NaN;
      else rates[dimension] = Math.max(0, coefficient) / scales[dimension];
    });
    return rates.some((rate) => !Number.isFinite(rate)) ? null : rates;
  }

  // price = [输入, 输出, 缓存命中]，mix 的顺序为 [非缓存输入, 缓存输入, 输出]。
  function officialValue(mix, price) {
    return (mix.uncached * price[0] + mix.cached * price[2] + mix.output * price[1]) / 1e6;
  }

  function summarize(entry, creditYuan, overrides) {
    const mix = entry.mix;
    const totalMix = mix.uncached + mix.cached + mix.output;
    const rates = fitRates(entry.rows);
    let creditsPerMillion = 0;
    let basis = "insufficient";
    if (rates && totalMix > 0) {
      creditsPerMillion = (rates[0] * mix.uncached + rates[1] * mix.cached + rates[2] * mix.output) / totalMix * 1e6;
      basis = "fitted";
    } else if (entry.credits > 0 && entry.tokens > 0) {
      creditsPerMillion = entry.credits / entry.tokens * 1e6;
      basis = "averaged";
    }
    const { price, source } = priceOf(entry.model, overrides);
    const referencePerMillion = totalMix > 0
      ? (mix.uncached * price[0] + mix.cached * price[2] + mix.output * price[1]) / totalMix
      : price[0];
    const traePerMillion = creditsPerMillion * creditYuan;
    const ratio = traePerMillion > 0 && referencePerMillion > 0 ? traePerMillion / referencePerMillion : null;

    // 只有带 token 明细的实际积分才能换算「每积分得到多少官方价值的 token」。
    // 纯积分记录（例如原生积分变化、无 token 的任务）单列为「未匹配积分」。
    const creditsMatched = entry.rows.length
      ? entry.rows.reduce((sum, row) => sum + number(row.credits), 0)
      : entry.tokens > 0 ? entry.credits : 0;
    const valueYuan = officialValue(mix, price);
    const valuePerCredit = creditsMatched > 0 ? valueYuan / creditsMatched : null;
    const costYuan = creditsMatched * creditYuan;
    const netYuan = valueYuan - costYuan;
    const valueRatio = creditYuan > 0 && valuePerCredit > 0 ? valuePerCredit / creditYuan : null;

    return {
      model: entry.model,
      calls: entry.calls,
      samples: entry.rows.length,
      tokens: entry.tokens,
      credits: entry.credits,
      creditsMatched,
      tokensPerCredit: creditsPerMillion > 0 ? 1e6 / creditsPerMillion : null,
      blendedTokensPerCredit: entry.credits > 0 ? entry.tokens / entry.credits : null,
      creditsPerMillion,
      price,
      priceSource: source,
      referencePerMillion,
      traePerMillion,
      ratio,
      valueYuan,
      valuePerCredit,
      costYuan,
      netYuan,
      valueRatio,
      verdict: ratio === null ? "unknown" : ratio <= 1 ? "value" : "expensive",
      basis
    };
  }

  function analyzeValue({ summary = {}, calls = [], creditYuan = 0, referencePrices = null } = {}) {
    const yuan = Math.max(0, number(creditYuan));
    const overrides = referencePrices && typeof referencePrices === "object" ? referencePrices : {};
    const entries = new Map();
    const getEntry = (model) => {
      const key = normalizeModel(model);
      if (!entries.has(key)) entries.set(key, emptyEntry(String(model || "unknown")));
      return entries.get(key);
    };

    const summarized = new Set();
    for (const item of (summary && summary.models) || []) {
      const key = normalizeModel(item.model);
      const entry = getEntry(item.model);
      entry.tokens = number(item.total_tokens);
      entry.credits = number(item.actual_credits);
      entry.calls = number(item.calls);
      summarized.add(key);
    }

    for (const row of calls || []) {
      if (!(number(row.total_tokens) > 0)) continue;
      const key = normalizeModel(row.model);
      const entry = getEntry(row.model);
      const cached = Math.max(0, number(row.cached_tokens));
      const prompt = Math.max(cached, number(row.prompt_tokens));
      const completion = Math.max(0, number(row.completion_tokens));
      if (!summarized.has(key)) {
        entry.tokens += number(row.total_tokens);
        if (row.credit_kind === "actual") entry.credits += Math.max(0, number(row.credits));
        entry.calls += 1;
      }
      entry.mix.uncached += Math.max(0, prompt - cached);
      entry.mix.cached += cached;
      entry.mix.output += completion;
      if (row.credit_kind === "actual" && number(row.credits) > 0) {
        entry.rows.push({ uncached: Math.max(0, prompt - cached), cached, output: completion, credits: number(row.credits) });
      }
    }

    const overall = emptyEntry("全部模型");
    for (const entry of entries.values()) {
      overall.tokens += entry.tokens;
      overall.credits += entry.credits;
      overall.calls += entry.calls;
      overall.rows.push(...entry.rows);
      for (const key of Object.keys(overall.mix)) overall.mix[key] += entry.mix[key];
    }

    const models = Array.from(entries.values())
      .map((entry) => summarize(entry, yuan, overrides))
      .filter((item) => item.tokens > 0 || item.credits > 0)
      .sort((left, right) => right.tokens - left.tokens);
    const total = summarize(overall, yuan, overrides);

    // 总体参考价必须按各模型的 token 结构加权，不能把「全部模型」当成一个匿名模型。
    const weighted = [0, 0, 0];
    let weight = 0;
    for (const entry of entries.values()) {
      const mix = entry.mix;
      const mixTotal = mix.uncached + mix.cached + mix.output;
      if (mixTotal <= 0) continue;
      const { price } = priceOf(entry.model, overrides);
      for (let index = 0; index < 3; index++) weighted[index] += [mix.uncached, mix.output, mix.cached][index] * price[index];
      weight += mixTotal;
    }
    if (weight > 0) {
      total.price = weighted.map((value) => value / weight);
      total.priceSource = "按模型加权";
      total.referencePerMillion = total.price.reduce((sum, value) => sum + value, 0);
      total.valueYuan = models.reduce((sum, item) => sum + item.valueYuan, 0);
      total.traePerMillion = total.creditsPerMillion * yuan;
      total.ratio = total.traePerMillion > 0 && total.referencePerMillion > 0
        ? total.traePerMillion / total.referencePerMillion : null;
      total.verdict = total.ratio === null ? "unknown" : total.ratio <= 1 ? "value" : "expensive";
    }
    total.creditsMatched = models.reduce((sum, item) => sum + item.creditsMatched, 0);
    total.unmatchedCredits = Math.max(0, total.credits - total.creditsMatched);
    total.valuePerCredit = total.creditsMatched > 0 ? total.valueYuan / total.creditsMatched : null;
    total.costYuan = total.creditsMatched * yuan;
    total.netYuan = total.valueYuan - total.costYuan;
    total.valueRatio = yuan > 0 && total.valuePerCredit > 0 ? total.valuePerCredit / yuan : null;

    return { configured: yuan > 0, creditYuan: yuan, samples: overall.rows.length, total, models };
  }

  // TRAE 订阅档位（2026-12 官网）：套餐月积分 + 计费方式决定月费。
  // 签到/活动积分按月合计单独填写，与套餐月积分相加。
  const PLAN_PRESETS = {
    free: { type: "free", name: "免费版", planCredits: 0, bonusCredits: 3000,
      prices: { first: 0, renew: 0, single: 0, annual: 0 } },
    lite: { type: "lite", name: "会员 Lite", planCredits: 2000, bonusCredits: 6000,
      prices: { first: 39, renew: 44.1, single: 49, annual: 40.67 } },
    pro: { type: "pro", name: "会员 Pro", planCredits: 4000, bonusCredits: 6000,
      prices: { first: 69, renew: 89, single: 99, annual: 82.17 } },
    "pro-plus": { type: "pro-plus", name: "会员 Pro+", planCredits: 12000, bonusCredits: 6000,
      prices: { first: 219, renew: 215.1, single: 239, annual: 198.37 } },
    ultra: { type: "ultra", name: "会员 Ultra", planCredits: 40000, bonusCredits: 6000,
      prices: { first: 629, renew: 629.1, single: 699, annual: 580.17 } }
  };
  const BILLING_LABELS = { first: "首月优惠", renew: "连续包月 9 折", single: "单月原价", annual: "年费 8.3 折（折算月费）" };

  function planPrice(planType, billing) {
    const preset = PLAN_PRESETS[planType];
    if (!preset) return null;
    return preset.prices[billing] ?? preset.prices.single;
  }

  // 每月可用积分 = 套餐月积分 + 签到/活动积分；每积分成本 = 月费 ÷ 每月可用积分。
  // 兼容旧配置：没有 planCredits 字段时按 dailyCredits × 30 折算。
  function planToCreditYuan(plan) {
    const p = plan && typeof plan === "object" ? plan : {};
    const planCredits = Object.hasOwn(p, "planCredits")
      ? Math.max(0, number(p.planCredits))
      : Math.max(0, number(p.dailyCredits)) * 30;
    const bonusCredits = Math.max(0, number(p.bonusCredits));
    const monthlyYuan = Math.max(0, number(p.monthlyYuan));
    const totalCredits = planCredits + bonusCredits;
    return { planCredits, bonusCredits, monthlyCredits: totalCredits, monthlyYuan,
      creditYuan: totalCredits > 0 ? monthlyYuan / totalCredits : 0 };
  }

  return { REFERENCE_PRICES, FALLBACK_PRICE, priceOf, fitRates, analyzeValue,
    PLAN_PRESETS, BILLING_LABELS, planPrice, planToCreditYuan };
});
