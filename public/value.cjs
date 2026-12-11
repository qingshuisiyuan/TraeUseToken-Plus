(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TraeValue = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // 官方直调参考价：元 / 百万 token，顺序为 [输入, 输出, 缓存命中]。
  // DeepSeek 官网分空闲/高峰两档；空闲价 = 高峰价的一半。
  // 高峰：北京时间周一至周五（不含中国法定节假日）9:00-12:00、14:00-18:00。
  // 其余时段（含周末与法定节假日）为空闲。holidays 可传 'YYYY-MM-DD' 数组覆盖。
  const DEEPSEEK_FLASH = { off: [1, 4, 0.02], peak: [2, 8, 0.04] };
  const DEEPSEEK_PRO = { off: [4.5, 13.5, 0.15], peak: [9, 27, 0.3] };

  // 美元折算汇率：Anthropic 官网只给美元价，看板统一按人民币汇总。
  const USD_CNY = 7.2;
  const CLAUDE_OPUS = [5 * USD_CNY, 25 * USD_CNY, 0.5 * USD_CNY];

  // 官方直调参考价：元 / 百万 token，顺序为 [输入, 输出, 缓存命中]。
  // 各条目来源见 记忆.md；未收录的 TRAE 专属/补贴模型以注释标注。
  const REFERENCE_PRICES = {
    // DeepSeek（分时段，见 TIERED_PRICES）
    "deepseek-v4-flash": DEEPSEEK_FLASH.off,
    "deepseek-v4.1-flash": DEEPSEEK_FLASH.off,
    "deepseek-flash": DEEPSEEK_FLASH.off,
    "deepseek": DEEPSEEK_FLASH.off,
    "deepseek-v4-pro": DEEPSEEK_PRO.off,
    // Auto 没有真实型号可抓；默认按 DeepSeek Flash 口径，可在设置里覆盖。
    "auto": DEEPSEEK_FLASH.off,
    // 智谱 BigModel
    "glm-5.4": [8, 28, 2],
    "glm-5.3-flash": [0.8, 2.8, 0.23],
    "glm-5.3-flashx": [2, 7, 0.57],
    "glm-5.3": [8, 28, 2],
    "glm-5.2": [8, 28, 2],
    "glm-5.2-x": [8, 28, 2], // 官网未单列 X 版本，暂按 5.2 族价
    "glm-5.1": [6, 24, 1.3],
    "glm-5": [4, 18, 1],
    "glm": [4, 18, 1],
    // 月之暗面 Kimi
    "kimi-k3": [20, 100, 2],
    "kimi-k3.1-pro": [13, 68, 1.3],
    "kimi-k3.1-pro-highspeed": [26, 136, 1.3],
    "kimi-k2.7-code": [6.5, 27, 1.3], // 官网已标已下线
    "kimi": [20, 100, 2],
    // MiniMax（M3 取官网「永久五折」后的实际价）
    "minimax-m4": [5, 20, 0.3],
    "minimax-m3.1-flash": [1, 4, 0.1],
    "minimax-m3": [2.1, 8.4, 0.42],
    "m3": [2.1, 8.4, 0.42],
    // 火山引擎 Seed
    "seed-2.1-pro": [6, 30, 1.2],
    "seed-2.1-pro-0915": [6, 30, 1.2],
    "seed-2.1-turbo": [3, 15, 0.6],
    "seed-evolving": [6, 30, 1.2],
    "seed-code": [1, 4, 0.2], // 官网未收录，TRAE 专属补贴模型，占位待核实
    // 小米 MiMo
    "mimo-v2.6-flash": [1, 2, 0.02],
    "mimo-v2.6-pro": [3, 6, 0.025],
    // 阶跃星辰
    "step-5": [7, 20, 0.7],
    // 阿里云百炼（Qwen4-Max 缓存价官网规则为输入的 10%）
    "qwen4-max": [10, 30, 1],
    "qwen3.8-max": [12, 36, 1.5],
    "qwen3.8-flash": [0.8, 2.7, 0.1],
    "qwen3.7-plus": [2, 8, 0.4],
    "qwen": [0.8, 2.7, 0.1],
    // 腾讯混元
    "hy3": [1, 4, 0.25],
    "hy": [1, 4, 0.25],
    // Anthropic（美元价按 7.2 折算）
    "claude-opus-5": CLAUDE_OPUS,
    "claude-opus-4-8": CLAUDE_OPUS,
    "claude": CLAUDE_OPUS,
    // Kuka-T 限时免费，无官方直调价
    "kuka-t": [0, 0, 0]
  };
  const TIERED_PRICES = {
    "deepseek-v4-flash": DEEPSEEK_FLASH,
    "deepseek-v4.1-flash": DEEPSEEK_FLASH,
    "deepseek-flash": DEEPSEEK_FLASH,
    "deepseek": DEEPSEEK_FLASH,
    "deepseek-v4-pro": DEEPSEEK_PRO,
    "auto": DEEPSEEK_FLASH
  };
  const FALLBACK_PRICE = REFERENCE_PRICES["glm-5.3-flash"];

  // TRAE 实际账单扣费的指纹：按缓存命中=1 归一化 [非缓存输入, 缓存, 输出]。
  // 由本机实际账单最小二乘拟合得到，用来在 Auto 没有真实型号时推断模型族。
  const CREDIT_SIGNATURES = {
    "deepseek-v4.1-flash": [50, 1, 200],
    "glm-5.3-flash": [3.47, 1, 11.08],
    "qwen3.8-flash": [7.99, 1, 29.14]
  };

  function number(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function normalizeModel(name) {
    return String(name || "unknown").trim().replace(/正式版/gu, "").toLowerCase();
  }

  function priceOf(name, overrides) {
    const key = normalizeModel(name);
    const custom = overrides && typeof overrides === "object" ? overrides : {};
    const table = Object.assign({}, REFERENCE_PRICES, custom);
    const sourceOf = (matched) => Object.hasOwn(custom, matched) ? "自定义参考价" : "内置参考价";
    const exact = Object.keys(table).find((candidate) => candidate === key || key === candidate + "-flash");
    const matched = exact || Object.keys(table).find((candidate) => key.startsWith(candidate));
    if (!matched) {
      return { price: FALLBACK_PRICE, peakPrice: FALLBACK_PRICE, key: null,
        tiered: false, source: "匿名模型按 glm-5.3-flash" };
    }
    if (Object.hasOwn(custom, matched)) {
      return { price: table[matched], peakPrice: table[matched], key: matched,
        tiered: false, source: "自定义参考价" };
    }
    const tier = Object.hasOwn(TIERED_PRICES, matched) ? TIERED_PRICES[matched] : null;
    return { price: table[matched], peakPrice: tier ? tier.peak : table[matched],
      key: matched, tiered: Boolean(tier), source: sourceOf(matched) };
  }

  const beijingParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai", hourCycle: "h23", weekday: "short",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
  });

  function isPeakTime(observedAt, holidays) {
    const date = observedAt ? new Date(observedAt) : new Date();
    if (Number.isNaN(date.getTime())) return false;
    const parts = beijingParts.formatToParts(date);
    const get = (type) => parts.find((part) => part.type === type)?.value;
    const weekday = get("weekday");
    if (weekday === "Sat" || weekday === "Sun") return false;
    const day = get("year") + "-" + get("month") + "-" + get("day");
    if (Array.isArray(holidays) && holidays.includes(day)) return false;
    const hour = Number(get("hour"));
    return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
  }

  function priceAt(name, observedAt, overrides, holidays) {
    const info = priceOf(name, overrides);
    const peak = info.tiered && isPeakTime(observedAt, holidays);
    return Object.assign({}, info, { price: peak ? info.peakPrice : info.price,
      period: info.tiered ? (peak ? "peak" : "off") : "flat" });
  }

  function emptyEntry(model) {
    return { model, calls: 0, tokens: 0, credits: 0, samples: 0,
      mix: { uncached: 0, cached: 0, output: 0 }, rows: [], valueRows: [] };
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

  // Auto 的账单只返回字面量 "Auto"，没有真实型号。用扣费结构反推模型族。
  function inferModelFromCredits(entry, opts) {
    const rows = (entry.rows || []).filter((row) => number(row.credits) > 0 &&
      number(row.uncached) + number(row.cached) + number(row.output) > 0);
    if (rows.length < 2) return null;
    let best = null;
    for (const [model, signature] of Object.entries(CREDIT_SIGNATURES)) {
      const tiered = Object.hasOwn(TIERED_PRICES, model);
      // 分时段模型的扣费差一倍：先把每条记录按所在时段归一化，再比较比例是否一致。
      const scales = rows.map((row) => {
        const base = (number(row.uncached) * signature[0] +
          number(row.cached) * signature[1] + number(row.output) * signature[2]) / 1e6;
        if (base <= 0) return null;
        const factor = tiered && isPeakTime(row.observedAt, (opts && opts.holidays) || []) ? 2 : 1;
        return number(row.credits) / base / factor;
      }).filter((value) => value !== null && Number.isFinite(value) && value >= 0);
      if (scales.length < 2) continue;
      const mean = scales.reduce((sum, value) => sum + value, 0) / scales.length;
      const spread = Math.sqrt(scales.reduce((sum, value) => sum + (value - mean) ** 2, 0) / scales.length);
      const relative = mean > 0 ? spread / mean : Infinity;
      if (!best || relative < best.relative) best = { model, relative, scale: mean, samples: scales.length };
    }
    return best && best.relative <= 0.15 ? best : null;
  }

  // price = [输入, 输出, 缓存命中]，mix 的顺序为 [非缓存输入, 缓存输入, 输出]。
  function officialValue(mix, price) {
    return (number(mix.uncached) * number(price[0]) + number(mix.cached) * number(price[2]) +
      number(mix.output) * number(price[1])) / 1e6;
  }

  function summarize(entry, creditYuan, overrides, options) {
    const opts = options || {};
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
    const inferred = normalizeModel(entry.model) === "auto" ? inferModelFromCredits(entry, options) : null;
    const priceModel = inferred ? inferred.model : entry.model;
    const displayAt = entry.valueRows.length ? entry.valueRows[entry.valueRows.length - 1].observedAt : opts.now;
    const display = priceAt(priceModel, displayAt, overrides, opts.holidays);
    const displayPrice = display.price;
    const traePerMillion = creditsPerMillion * creditYuan;
    const valueYuan = entry.valueRows.length
      ? entry.valueRows.reduce((sum, row) => sum + officialValue(row,
          priceAt(priceModel, row.observedAt, overrides, opts.holidays).price), 0)
      : officialValue(mix, displayPrice);
    const referencePerMillion = totalMix > 0 ? valueYuan / (totalMix / 1e6) : displayPrice[0];
    const ratio = traePerMillion > 0 && referencePerMillion > 0 ? traePerMillion / referencePerMillion : null;

    // 只有带 token 明细的实际积分才能换算「每积分得到多少官方价值的 token」。
    // 纯积分记录（例如原生积分变化、无 token 的任务）单列为「未匹配积分」。
    const creditsMatched = entry.rows.length
      ? entry.rows.reduce((sum, row) => sum + number(row.credits), 0)
      : entry.tokens > 0 ? entry.credits : 0;
    const valuePerCredit = creditsMatched > 0 ? valueYuan / creditsMatched : null;
    const costYuan = creditsMatched * creditYuan;
    const netYuan = valueYuan - costYuan;
    const valueRatio = creditYuan > 0 && valuePerCredit > 0 ? valuePerCredit / creditYuan : null;

    return {
      model: entry.model,
      resolvedModel: inferred ? inferred.model : entry.model,
      inference: inferred ? { model: inferred.model, source: "积分指纹推断", relative: inferred.relative } : null,
      calls: entry.calls,
      samples: entry.rows.length,
      tokens: entry.tokens,
      credits: entry.credits,
      creditsMatched,
      tokensPerCredit: creditsPerMillion > 0 ? 1e6 / creditsPerMillion : null,
      blendedTokensPerCredit: entry.credits > 0 ? entry.tokens / entry.credits : null,
      creditsPerMillion,
      price: displayPrice,
      peakPrice: display.peakPrice,
      tiered: display.tiered,
      period: display.period,
      priceSource: inferred ? "积分指纹推断: " + inferred.model : display.source,
      referencePerMillion,
      traePerMillion,
      ratio,
      valueYuan,
      valuePerCredit,
      costYuan,
      netYuan,
      valueRatio,
      verdict: ratio === null ? "unknown" : ratio <= 1.001 ? "value" : "expensive",
      basis
    };
  }

  function analyzeValue({ summary = {}, calls = [], creditYuan = 0, referencePrices = null, holidays = [], now = new Date() } = {}) {
    const yuan = Math.max(0, number(creditYuan));
    const overrides = referencePrices && typeof referencePrices === "object" ? referencePrices : {};
    const options = { holidays, now };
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
      const mixRow = { uncached: Math.max(0, prompt - cached), cached, output: completion,
        observedAt: row.observed_at };
      entry.mix.uncached += mixRow.uncached;
      entry.mix.cached += mixRow.cached;
      entry.mix.output += mixRow.output;
      entry.valueRows.push(mixRow);
      if (row.credit_kind === "actual" && number(row.credits) > 0) {
        entry.rows.push({ uncached: mixRow.uncached, cached, output: completion, credits: number(row.credits), observedAt: row.observed_at });
      }
    }

    const overall = emptyEntry("全部模型");
    for (const entry of entries.values()) {
      overall.tokens += entry.tokens;
      overall.credits += entry.credits;
      overall.calls += entry.calls;
      overall.rows.push(...entry.rows);
      overall.valueRows.push(...entry.valueRows);
      for (const key of Object.keys(overall.mix)) overall.mix[key] += entry.mix[key];
    }

    const models = Array.from(entries.values())
      .map((entry) => summarize(entry, yuan, overrides, options))
      .filter((item) => item.tokens > 0 || item.credits > 0)
      .sort((left, right) => right.tokens - left.tokens);
    const total = summarize(overall, yuan, overrides, options);
    // 「全部模型」不是真实模型，不能按匿名兜底价逐行计价；总体价值必须是各模型之和。
    total.valueYuan = models.reduce((sum, item) => sum + item.valueYuan, 0);

    // 总体参考价按各模型 token 结构加权；分时段模型以实际价值反推混合单价。
    const weighted = [0, 0, 0];
    let weight = 0;
    for (const entry of entries.values()) {
      const mix = entry.mix;
      const mixTotal = mix.uncached + mix.cached + mix.output;
      if (mixTotal <= 0) continue;
      const key = normalizeModel(entry.model) === "auto" && inferModelFromCredits(entry, options)
        ? inferModelFromCredits(entry, options).model : entry.model;
      const { price } = priceAt(key, now, overrides, holidays);
      for (let index = 0; index < 3; index++) weighted[index] += [mix.uncached, mix.output, mix.cached][index] * price[index];
      weight += mixTotal;
    }
    if (weight > 0) {
      total.price = weighted.map((value) => value / weight);
      total.priceSource = "按模型加权";
      total.referencePerMillion = total.valueYuan / (weight / 1e6);
      total.traePerMillion = total.creditsPerMillion * yuan;
      total.ratio = total.traePerMillion > 0 && total.referencePerMillion > 0
        ? total.traePerMillion / total.referencePerMillion : null;
      total.verdict = total.ratio === null ? "unknown" : total.ratio <= 1.001 ? "value" : "expensive";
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

  return { REFERENCE_PRICES, TIERED_PRICES, CREDIT_SIGNATURES, FALLBACK_PRICE, USD_CNY,
    priceOf, priceAt, isPeakTime, fitRates, inferModelFromCredits, officialValue, analyzeValue,
    PLAN_PRESETS, BILLING_LABELS, planPrice, planToCreditYuan };
});
