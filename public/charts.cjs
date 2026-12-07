(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TraeCharts = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const compact = (v) => {
    const n = Number(v) || 0;
    if (n >= 1e8) return (n / 1e8).toFixed(2) + "亿";
    if (n >= 1e4) return (n / 1e4).toFixed(0) + "万";
    return String(Math.round(n));
  };
  const money = (v) => "¥" + Number(v || 0).toFixed(2);
  const shortDay = (day) => String(day || "").slice(5);
  const empty = (text) => '<div class="empty">' + text + "</div>";

  function frame(width, height, inner) {
    return '<svg viewBox="0 0 ' + width + ' ' + height + '" preserveAspectRatio="none" role="img">' + inner + "</svg>";
  }

  function axis(width, height, left, bottom, max, label) {
    let out = "";
    for (let i = 0; i <= 4; i++) {
      const y = 14 + (height - 14 - bottom) * i / 4;
      out += '<line x1="' + left + '" y1="' + y + '" x2="' + (width - 12) + '" y2="' + y + '" stroke="#232b36" stroke-width="1"/>';
      out += '<text x="' + (left - 6) + '" y="' + (y + 4) + '" fill="#83909f" font-size="10" text-anchor="end">' + esc(label(max * (4 - i) / 4)) + "</text>";
    }
    return out;
  }

  function renderDailyTokens(container, days) {
    const el = typeof container === "string" ? document.querySelector(container) : container;
    if (!el) return;
    const rows = (days || []).filter((d) => (Number(d.tokens) || 0) > 0);
    if (!rows.length) { el.innerHTML = empty("当前范围暂无 Token 明细"); return; }
    const W = 800, H = 220, L = 58, B = 30;
    const max = Math.max.apply(null, rows.map((d) => Number(d.tokens) || 0)) || 1;
    const x = (i) => L + (rows.length === 1 ? (W - L - 12) / 2 : i * (W - L - 12) / (rows.length - 1));
    const y = (v) => 14 + (H - 14 - B) * (1 - (Number(v) || 0) / max);
    let line = "", area = "M" + x(0) + "," + (H - B), dots = "";
    rows.forEach((d, i) => {
      const px = x(i), py = y(d.tokens);
      line += (i ? " L" : "M") + px + "," + py;
      area += " L" + px + "," + py;
      dots += '<circle cx="' + px + '" cy="' + py + '" r="2.6" fill="#62a8ff"><title>' + esc(d.day) + " · " + compact(d.tokens) + " token</title></circle>";
    });
    area += " L" + x(rows.length - 1) + "," + (H - B) + " Z";
    let labels = "";
    [0, Math.floor((rows.length - 1) / 2), rows.length - 1].filter((i, k, a) => a.indexOf(i) === k).forEach((i) => {
      labels += '<text x="' + x(i) + '" y="' + (H - 8) + '" fill="#83909f" font-size="10" text-anchor="middle">' + esc(shortDay(rows[i].day)) + "</text>";
    });
    el.innerHTML = frame(W, H,
      '<defs><linearGradient id="tkFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#62a8ff" stop-opacity=".38"/><stop offset="1" stop-color="#62a8ff" stop-opacity="0"/></linearGradient></defs>'
      + axis(W, H, L, B, max, compact) + '<path d="' + area + '" fill="url(#tkFill)"/>'
      + '<path d="' + line + '" fill="none" stroke="#62a8ff" stroke-width="2"/>' + dots + labels);
  }

  function renderDailyCredits(container, days) {
    const el = typeof container === "string" ? document.querySelector(container) : container;
    if (!el) return;
    const rows = (days || []).filter((d) => (Number(d.credits) || 0) > 0);
    if (!rows.length) { el.innerHTML = empty("当前范围暂无积分账单"); return; }
    const W = 800, H = 220, L = 58, B = 30, T = 14;
    const max = Math.max.apply(null, rows.map((d) => Number(d.credits) || 0)) || 1;
    const slot = (W - L - 12) / rows.length, bw = Math.max(2, Math.min(26, slot * 0.6));
    let bars = "", labels = "";
    rows.forEach((d, i) => {
      const h = (H - T - B) * (Number(d.credits) || 0) / max;
      const bx = L + slot * i + (slot - bw) / 2;
      bars += '<rect x="' + bx + '" y="' + (H - B - h) + '" width="' + bw + '" height="' + h + '" rx="2" fill="#27d98b" opacity=".8"><title>' + esc(d.day) + " · " + Number(d.credits).toFixed(2) + " 积分</title></rect>";
      if (i === 0 || i === rows.length - 1 || i === Math.floor((rows.length - 1) / 2)) {
        labels += '<text x="' + (bx + bw / 2) + '" y="' + (H - 8) + '" fill="#83909f" font-size="10" text-anchor="middle">' + esc(shortDay(d.day)) + "</text>";
      }
    });
    el.innerHTML = frame(W, H, axis(W, H, L, B, max, (v) => Number(v).toFixed(1)) + bars + labels);
  }

  const HEAT_COLORS = ["#eef2f7", "#dbe6f5", "#b9d3ef", "#8ab6e6", "#5795d8", "#3476c2", "#1f559b", "#12386e"];

  function renderHeatmap(container, modelHours, days) {
    const el = typeof container === "string" ? document.querySelector(container) : container;
    if (!el) return;
    const totals = new Map();
    for (const row of modelHours || []) {
      const key = String(row.hour || "");
      if (!/^\d{4}-\d{2}-\d{2} \d{2}$/.test(key)) continue;
      totals.set(key, (totals.get(key) || 0) + (Number(row.tokens) || 0));
    }
    if (!totals.size) { el.innerHTML = empty("当前范围暂无按时段的用量明细"); return; }
    const dateSet = new Set((days || []).map((d) => d.day));
    for (const key of totals.keys()) dateSet.add(key.slice(0, 10));
    const dates = Array.from(dateSet).filter(Boolean).sort().slice(-45);
    const max = Math.max.apply(null, Array.from(totals.values())) || 1;
    let html = '<div class="hm-scroll"><div class="hm-head"><span></span>';
    for (let h = 0; h < 24; h++) html += "<span>" + (h % 3 === 0 ? h : "") + "</span>";
    html += "</div>";
    for (const day of dates) {
      html += '<div class="hm-row"><span class="hm-day">' + esc(shortDay(day)) + "</span>";
      for (let h = 0; h < 24; h++) {
        const value = totals.get(day + " " + String(h).padStart(2, "0")) || 0;
        const level = value <= 0 ? 0 : Math.min(7, 1 + Math.floor(6 * Math.log1p(value) / Math.log1p(max)));
        html += '<i class="hm-cell" style="background:' + HEAT_COLORS[level] + '" title="' + esc(day) + " " + String(h).padStart(2, "0") + ":00 · " + compact(value) + ' token"></i>';
      }
      html += "</div>";
    }
    html += "</div>";
    el.innerHTML = html;
  }

  function renderPeriodStats(container, modelHours) {
    const el = typeof container === "string" ? document.querySelector(container) : container;
    if (!el) return;
    const buckets = [0, 0, 0, 0];
    for (const row of modelHours || []) {
      const hour = Number(String(row.hour || "").slice(11, 13));
      if (!Number.isFinite(hour)) continue;
      buckets[Math.min(3, Math.floor(hour / 6))] += Number(row.tokens) || 0;
    }
    const total = buckets.reduce((a, b) => a + b, 0);
    if (!total) { el.innerHTML = ""; return; }
    const names = ["凌晨 0–6", "上午 6–12", "下午 12–18", "晚间 18–24"];
    el.innerHTML = names.map((name, i) => '<span class="period-item"><b>' + name + "</b> " + (100 * buckets[i] / total).toFixed(1) + "%</span>").join("");
  }

  return { renderDailyTokens, renderDailyCredits, renderHeatmap, renderPeriodStats, compact, money };
});
