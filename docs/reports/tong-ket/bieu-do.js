/* Hàm vẽ biểu đồ SVG thuần dùng chung cho báo cáo tổng kết (không thư viện, không CDN). Nạp sau bao-cao.css. */
/*
 * Hàm vẽ có sẵn (SVG thuần, không thư viện). Mỗi hàm nhận id phần tử chứa.
 * bars/scatter/gantt/flow có khung rộng 900px: đặt trong thẻ rộng toàn trang. Thẻ nửa trang dùng hbars/gauges.
 *
 * bars(id, { labels: [...], series: [{ name, color, values: [...] }], stacked: true, unit: "" })
 *   Cột theo nhóm; stacked=true thì chồng lên nhau. Nhãn tổng ở đỉnh cột.
 * hbars(id, [[nhãn, giá trị, màu?], ...], { unit: "" })
 *   Thanh ngang, hợp với so sánh vài mục.
 * scatter(id, [{ x: Date|số, y: số, color, title }], { yMax, yLabel, xTicks: [[giá trị, nhãn], ...] })
 * gantt(id, [{ name, start: "YYYY-MM-DD", end: "YYYY-MM-DD", color?, done?: true }])
 * flow(id, cột, cạnh)
 *   cột: [[{ id, title, sub: [..], tone: "info"|"ok"|"warn"|"bad" }], ...] (mỗi cột là một tầng, trái sang phải)
 *   cạnh: [["idA", "idB"], ...]
 * gauges(id, [{ name, value, limit, kind: "max"|"min", scale, unit: "B" }])
 *   Thanh đo so với ngưỡng, tự gắn PASS/FAIL, vàng nâu khi dư dưới 3%.
 * seq(id, [{ id, title }], [{ from, to?, text, dashed? }])
 *   Sơ đồ tuần tự, khung rộng 900px. Bước không có `to` (hoặc to === from) là ghi chú xử lý nội bộ tại làn đó.
 */
const NS = "http://www.w3.org/2000/svg";

// Chép tên cột vào từng ô để CSS hiện nhãn khi bảng xếp thành khối trên điện thoại.
document.querySelectorAll(".table-wrap table").forEach(t => {
  const head = [...t.querySelectorAll("thead th")].map(th => th.textContent.trim());
  t.querySelectorAll("tbody tr").forEach(tr => [...tr.children].forEach((td, i) => head[i] && td.setAttribute("data-label", head[i])));
});

// Điều hướng nhanh giữa 6 chương, mục lục trong trang và nút lên đầu trang.
(function initReportNav() {
  const pages = [
    ["index.html", "Mục lục", "Mục lục báo cáo tổng kết"],
    ["01-kien-truc-tong-quan.html", "01", "01. Kiến trúc tổng quan"],
    ["02-thiet-ke-phan-cung.html", "02", "02. Thiết kế phần cứng"],
    ["03-thiet-ke-chi-tiet.html", "03", "03. Thiết kế chi tiết"],
    ["04-trien-khai.html", "04", "04. Triển khai hệ thống"],
    ["05-ket-qua.html", "05", "05. Kết quả"],
    ["06-huong-phat-trien.html", "06", "06. Hướng phát triển và kinh nghiệm"]
  ];
  const cur = (location.pathname.split("/").pop() || "index.html");
  const main = document.querySelector("main");
  if (main && !main.id) main.id = "top";

  const topnav = document.querySelector("nav.topnav");
  if (topnav && !topnav.querySelector(".nav-chapters")) {
    const bar = document.createElement("div");
    bar.className = "nav-chapters";
    bar.innerHTML = pages.map(([href, short, full]) =>
      `<a href="${href}" title="${full}"${href === cur ? ' aria-current="page"' : ""}>${short}</a>`
    ).join("");
    const right = topnav.lastElementChild;
    if (right && topnav.children.length >= 2) topnav.insertBefore(bar, right);
    else topnav.appendChild(bar);
  }

  const h2s = main ? [...main.querySelectorAll(":scope > h2")] : [];
  if (h2s.length >= 2 && !document.querySelector(".page-toc")) {
    const slug = (text, idx) => "muc-" + (text.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || idx);
    const links = h2s.map((h, i) => {
      if (!h.id) h.id = slug(h.textContent.trim(), i + 1);
      return `<a href="#${h.id}">${h.textContent.trim()}</a>`;
    }).join("");
    const toc = document.createElement("nav");
    toc.className = "page-toc";
    toc.setAttribute("aria-label", "Mục lục trong trang");
    toc.innerHTML = `<span>Trong trang:</span>${links}`;
    h2s[0].parentNode.insertBefore(toc, h2s[0]);
  }

  const pager = document.querySelector("nav.pager");
  if (pager && !pager.querySelector(".pager-top") && pager.children.length === 2) {
    const topLink = document.createElement("a");
    topLink.className = "pager-top";
    topLink.href = "#top";
    topLink.textContent = "↑ Đầu trang";
    pager.insertBefore(topLink, pager.children[1]);
  }
})();
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const C = { ok: css("--ok"), bad: css("--bad"), warn: css("--warn"), accent: css("--accent"), gray: css("--gray"),
  line: css("--line"), muted: css("--muted"), ink: css("--ink") };
const TONE = { info: ["--accent-soft", "--accent"], ok: ["--ok-soft", "--ok"], warn: ["--warn-soft", "--warn"], bad: ["--bad-soft", "--bad"] };

function svg(w, h, label) {
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", `0 0 ${w} ${h}`);
  s.setAttribute("role", "img");
  s.setAttribute("aria-label", label);
  return s;
}
function el(p, tag, attrs, text) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  p.appendChild(e);
  return e;
}
const txt = (p, x, y, t, o = {}) => el(p, "text", { x, y, "font-size": 12, fill: C.muted, ...o }, t);
const niceMax = v => { const m = Math.pow(10, Math.floor(Math.log10(v || 1))); return Math.ceil(v / m) * m; };
function grid(s, L, R, W, top, Y, steps = 4) {
  for (let i = 0; i <= steps; i++) {
    const v = top / steps * i, y = Y(v);
    el(s, "line", { x1: L, x2: W - R, y1: y, y2: y, stroke: C.line });
    txt(s, L - 8, y + 4, +v.toFixed(2), { "text-anchor": "end" });
  }
}

function bars(id, { labels, series, stacked = false, unit = "" }) {
  const W = 900, H = 280, L = 44, R = 10, B = 36, T = 18;
  const totals = labels.map((_, i) => stacked ? series.reduce((a, s) => a + s.values[i], 0) : Math.max(...series.map(s => s.values[i])));
  const top = niceMax(Math.max(...totals)), Y = v => H - B - v / top * (H - B - T);
  const s = svg(W, H, "Biểu đồ cột");
  grid(s, L, R, W, top, Y);
  const bw = (W - L - R) / labels.length;
  labels.forEach((lab, i) => {
    const gw = Math.min(bw * 0.7, 28 * series.length + 40), gx = L + i * bw + (bw - gw) / 2;
    let base = 0;
    series.forEach((se, j) => {
      const v = se.values[i]; if (!v) return;
      const w = stacked ? gw : gw / series.length, x = stacked ? gx : gx + j * w;
      const y0 = stacked ? base : 0;
      const r = el(s, "rect", { x, y: Y(y0 + v), width: Math.max(w - (stacked ? 0 : 2), 1), height: Y(y0) - Y(y0 + v), fill: se.color });
      el(r, "title", {}, `${lab} · ${se.name}: ${v}${unit}`);
      if (stacked) base += v;
    });
    txt(s, gx + gw / 2, Y(totals[i]) - 4, totals[i] + unit, { "text-anchor": "middle", fill: C.ink });
    txt(s, gx + gw / 2, H - B + 18, lab, { "text-anchor": "middle" });
  });
  document.getElementById(id).appendChild(s);
  legend(id, series);
}

function legend(id, items) {
  document.getElementById(id).insertAdjacentHTML("afterend",
    `<div class="legend">${items.map(i => `<span><i style="background:${i.color}"></i>${i.name}</span>`).join("")}</div>`);
}

function hbars(id, rows, { unit = "" } = {}) {
  const W = 420, L = 130, R = 70, rowH = 34, H = rows.length * rowH + 8;
  const max = Math.max(...rows.map(r => r[1]));
  const s = svg(W, H, "Biểu đồ thanh ngang");
  rows.forEach(([n, v, col], i) => {
    const y = 4 + i * rowH, w = (W - L - R) * v / max;
    txt(s, 0, y + 17, n, { fill: C.ink, "font-size": 13 });
    el(s, "rect", { x: L, y: y + 4, width: Math.max(w, 2), height: 18, rx: 3, fill: col || C.accent });
    txt(s, L + w + 6, y + 17, v + unit, { fill: C.ink });
  });
  document.getElementById(id).appendChild(s);
}

function scatter(id, pts, { yMax, yLabel = "", xTicks = [] } = {}) {
  const W = 900, H = 280, L = 44, R = 10, B = 36, T = 18;
  const xs = pts.map(p => +p.x), x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
  const top = yMax || niceMax(Math.max(...pts.map(p => p.y)));
  const X = v => L + (v - x0) / ((x1 - x0) || 1) * (W - L - R - 10) + 5, Y = v => H - B - Math.min(v, top) / top * (H - B - T);
  const s = svg(W, H, "Biểu đồ điểm");
  grid(s, L, R, W, top, Y);
  if (yLabel) txt(s, L, 12, yLabel);
  xTicks.forEach(([v, lab]) => txt(s, X(+v), H - B + 18, lab, { "text-anchor": "middle" }));
  pts.forEach(p => {
    const c = el(s, "circle", { cx: X(+p.x), cy: Y(p.y), r: 5, fill: p.color || C.accent, "fill-opacity": 0.85, stroke: "#fff" });
    if (p.title) el(c, "title", {}, p.title);
  });
  document.getElementById(id).appendChild(s);
}

function gantt(id, tasks) {
  const day = 864e5, d = s => new Date(s + "T00:00:00").getTime();
  const t0 = Math.min(...tasks.map(t => d(t.start))), t1 = Math.max(...tasks.map(t => d(t.end))) + day;
  const W = 900, L = 200, R = 10, rowH = 30, T = 24, H = T + tasks.length * rowH + 6;
  const X = v => L + (v - t0) / (t1 - t0) * (W - L - R);
  const s = svg(W, H, "Biểu đồ Gantt");
  const span = (t1 - t0) / day, step = span > 60 ? 7 : span > 14 ? 2 : 1;
  for (let v = t0; X(v) < W - R - 30; v += day * step) {
    el(s, "line", { x1: X(v), x2: X(v), y1: T - 4, y2: H, stroke: C.line });
    const dt = new Date(v);
    txt(s, X(v) + 3, 14, `${dt.getDate()}/${dt.getMonth() + 1}`);
  }
  tasks.forEach((t, i) => {
    const y = T + i * rowH;
    txt(s, 0, y + 18, t.name, { fill: C.ink, "font-size": 13 });
    const r = el(s, "rect", { x: X(d(t.start)), y: y + 6, width: Math.max(X(d(t.end) + day) - X(d(t.start)), 4), height: 18, rx: 3,
      fill: t.color || (t.done ? C.ok : C.accent), "fill-opacity": t.done ? 0.6 : 1 });
    el(r, "title", {}, `${t.name}: ${t.start} → ${t.end}`);
  });
  document.getElementById(id).appendChild(s);
}

function flow(id, cols, edges) {
  const W = 900, bw = Math.min(220, (W - 40) / cols.length - 40), bh = 64, gap = 14;
  const H = Math.max(...cols.map(c => c.length)) * (bh + gap) + 10;
  const s = svg(W, H, "Sơ đồ khối");
  const pos = {}, fit = [], colX = i => 10 + i * ((W - 20 - bw) / Math.max(cols.length - 1, 1));
  cols.forEach((col, i) => {
    const y0 = (H - col.length * (bh + gap) + gap) / 2;
    col.forEach((n, j) => {
      const x = colX(i), y = y0 + j * (bh + gap), [bg, fg] = TONE[n.tone] || [null, null];
      pos[n.id] = { x, y };
      el(s, "rect", { x, y, width: bw, height: bh, rx: 6, fill: bg ? css(bg) : "#fff", stroke: fg ? css(fg) : C.line });
      fit.push(txt(s, x + 10, y + 22, n.title, { fill: C.ink, "font-size": 14, "font-weight": 600 }));
      (n.sub || []).forEach((t, k) => fit.push(txt(s, x + 10, y + 40 + k * 15, t)));
    });
  });
  edges.forEach(([a, b]) => {
    const p = pos[a], q = pos[b]; if (!p || !q) return;
    // Cạnh ngược (đích nằm bên trái nguồn) đi từ mép trái nguồn sang mép phải đích, không cắt qua hộp.
    const d = q.x < p.x ? -1 : 1, x1 = d > 0 ? p.x + bw : p.x, x2 = d > 0 ? q.x : q.x + bw;
    const y1 = p.y + bh / 2, y2 = q.y + bh / 2, mx = (x1 + x2) / 2, a6 = x2 - 6 * d;
    el(s, "path", { d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${a6},${y2}`, fill: "none", stroke: C.muted, "stroke-width": 1.5 });
    el(s, "path", { d: `M${a6},${y2 - 4} L${x2},${y2} L${a6},${y2 + 4}`, fill: C.muted });
  });
  document.getElementById(id).appendChild(s);
  // Chữ dài hơn hộp thì thu nhỏ cỡ chữ cho vừa (đo được sau khi SVG đã vào trang).
  fit.forEach(t => {
    const w = t.getComputedTextLength(), max = bw - 20, fs = +t.getAttribute("font-size");
    if (w > max) t.setAttribute("font-size", Math.max(9, Math.floor(fs * max / w * 10) / 10));
  });
}

function gauges(id, list) {
  const f = n => n.toLocaleString("vi-VN");
  document.getElementById(id).innerHTML = list.map(g => {
    const pass = g.kind === "max" ? g.value <= g.limit : g.value >= g.limit;
    const margin = Math.abs(g.limit - g.value), u = g.unit ? " " + g.unit : "";
    const col = !pass ? "var(--bad)" : margin / g.limit < 0.03 ? "var(--warn)" : "var(--ok)";
    return `<div class="gauge"><div class="row"><b>${g.name}</b><span class="tag ${pass ? "ok" : "bad"}">${pass ? "PASS" : "FAIL"}</span></div>
      <div class="bar"><div style="width:${Math.min(g.value / g.scale, 1) * 100}%;background:${col}"></div><em style="left:${g.limit / g.scale * 100}%"></em></div>
      <div class="row meta"><span>Đo được ${f(g.value)}${u}</span><span>Ngưỡng ${g.kind === "max" ? "≤" : "≥"} ${f(g.limit)}${u} · dư ${f(margin)}${u}</span></div></div>`;
  }).join("");
}


function seq(id, lanes, steps) {
  const W = 900, top = 48, rowH = 36, H = top + steps.length * rowH + 12;
  const X = i => 80 + i * ((W - 160) / Math.max(lanes.length - 1, 1));
  const at = Object.fromEntries(lanes.map((l, i) => [l.id, i]));
  const s = svg(W, H, "Sơ đồ tuần tự");
  lanes.forEach((l, i) => {
    el(s, "line", { x1: X(i), x2: X(i), y1: 34, y2: H - 4, stroke: C.line, "stroke-dasharray": "4 4" });
    el(s, "rect", { x: X(i) - 75, y: 4, width: 150, height: 30, rx: 6, fill: css("--accent-soft"), stroke: C.accent });
    txt(s, X(i), 24, l.title, { "text-anchor": "middle", fill: C.ink, "font-size": 13, "font-weight": 600 });
  });
  steps.forEach((st, k) => {
    const y = top + k * rowH + 18, label = `${k + 1}. ${st.text}`, a = at[st.from];
    if (st.to == null || st.to === st.from) {
      const last = a === lanes.length - 1, x = X(a), w = label.length * 6.4 + 12;
      el(s, "rect", { x: last ? x - 8 - w : x + 8, y: y - 13, width: w, height: 22, rx: 4, fill: css("--soft"), stroke: C.line });
      el(s, "rect", { x: x - 4, y: y - 6, width: 8, height: 8, fill: C.ink });
      txt(s, last ? x - 14 : x + 14, y + 2, label, { fill: C.ink, "text-anchor": last ? "end" : "start" });
      return;
    }
    const x1 = X(a), x2 = X(at[st.to]), dir = Math.sign(x2 - x1);
    el(s, "line", { x1, x2: x2 - dir * 6, y1: y + 4, y2: y + 4, stroke: st.dashed ? C.muted : C.ink, "stroke-width": 1.5, ...(st.dashed ? { "stroke-dasharray": "5 4" } : {}) });
    el(s, "path", { d: `M${x2 - dir * 7},${y} L${x2},${y + 4} L${x2 - dir * 7},${y + 8}`, fill: st.dashed ? C.muted : C.ink });
    txt(s, Math.min(x1, x2) + 10, y - 3, label, { fill: C.ink });
  });
  document.getElementById(id).appendChild(s);
}
