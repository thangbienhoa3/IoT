/*
 * Chia trang dài (02, 03, 04) thành từng mục, mỗi lần đọc một mục. Chạy sau khi mọi biểu đồ đã vẽ, vì flow() cần đo chữ lúc còn hiển thị.
 * Trang khai báo trước: const TRANG = {
 *   muc: [{ id (của h2), ten, so: "Mục 4.1", ngay?, thanh?: [["MM-DD", "MM-DD"], ...], thuoc?: cần thuộc, nho: câu cần nhớ, dau?, hoi, dap }],
 *   tuNgay?, denNgay?, moc?: trục ngày cho lịch; không có thì mục lục hiện câu cần nhớ,
 *   gop?: thẻ có h3 ở lại trong phần của h3 đứng trước, trừ thẻ quyết định có id "d-..."
 * };
 * `dau`: tên phần gập cho nội dung trước h3 đầu tiên; bỏ trống thì nội dung đó luôn hiện.
 */
{
  const { muc: S, tuNgay, denNgay, moc = [], gop } = TRANG;
  const $ = q => document.querySelector(q), mk = (t, c, h = "") => { const e = document.createElement(t); if (c) e.className = c; e.innerHTML = h; return e; };
  const main = $("main"), day = d => Date.parse(`2026-${d}T00:00:00Z`) / 864e5, d0 = tuNgay && day(tuNgay), span = tuNgay && day(denNgay) - d0 + 1;
  const pc = v => (v / span * 100).toFixed(2) + "%";

  $(".cal").innerHTML = (moc.length ? `<div class="axis"><div>${moc.map(d =>
    `<span style="left:${pc(day(d) - d0)}">${d.slice(3)}/${d.slice(0, 2)}</span>`).join("")}</div></div>` : "") + S.map(s =>
    `<a class="row${s.thuoc ? " key" : ""}" href="#${s.id}"><b>${s.ten}</b>${s.thanh ? `<span class="track">${s.thanh.map(([a, b]) =>
      `<i style="left:${pc(day(a) - d0)};width:${pc(day(b) - day(a) + 1)}"></i>`).join("")}</span>` : `<span class="say">${s.nho}</span>`}</a>`).join("");
  $(".rail nav").innerHTML = S.map(s => `<a href="#${s.id}">${s.ten}</a>`).join("");

  // Gom các phần tử giữa hai h2 thành một mục; mỗi h3 thành một phần gập.
  const stages = S.map((s, i) => {
    const h2 = document.getElementById(s.id), sec = mk("section", "stage"), rest = [];
    for (let n = h2.nextElementSibling; n && n.tagName !== "H2"; n = n.nextElementSibling) rest.push(n);
    h2.before(sec);
    h2.textContent = h2.textContent.replace(/^\d+(\.\d+)?\.\s*/, "").replace(/\s*\([^)]*\)$/, "").replace("Wi-Fi", "Wi\u2011Fi");
    sec.append(h2, mk("p", "when", s.so + (s.ngay ? ` · ${s.ngay}/2026` : "")), mk("p", "gist", s.nho));
    let box = null, why = false;
    const open = (title, id) => {
      const d = mk("details", "more"), sum = mk("summary");
      sum.append(mk("span", "", title)); d.append(sum, box = mk("div", "in")); if (id) d.id = id; sec.append(d);
    };
    rest.forEach((n, k) => {
      if (k === 0 && n.matches("dl.log")) return sec.append(n);
      const own = n.tagName === "H3" ? n : n.matches(".card") && n.firstElementChild?.tagName === "H3" ? n.firstElementChild : null;
      const stay = n !== own && (box && !box.children.length || gop && (!n.id.startsWith("d-") || why));
      if (own && !stay) { why = n.id.startsWith("vi-sao"); open(own.innerHTML, n.tagName === "H3" ? n.id : ""); own.remove(); if (n === own) return; }
      else if (!box && s.dau) open(s.dau);
      (box || sec).append(n);
    });
    sec.querySelectorAll(".more").forEach(d => {
      const c = [["bảng", "table"], ["sơ đồ", ".chart > svg"], ["ảnh", "img"]].map(([t, q]) => [d.querySelectorAll(q).length, t]).filter(x => x[0]);
      if (c.length) d.firstChild.append(mk("small", "", c.map(x => x.join(" ")).join(", ")));
    });
    const ask = mk("details", "ask"); ask.append(mk("summary", "", s.hoi), mk("p", "", s.dap)); sec.append(ask);
    const p = S[i - 1], q = S[i + 1];
    sec.append(mk("nav", "turn", (p ? `<a href="#${p.id}">← ${p.ten}</a>` : "<span></span>") + (q ? `<a href="#${q.id}">${q.ten} →</a>` : "")));
    return sec;
  });
  document.querySelectorAll("dl.log").forEach(dl => [...dl.querySelectorAll("dt")].forEach(dt => {
    const t = dt.textContent.trim(), dd = dt.nextElementSibling, g = mk("div", t === "Kết quả" ? "kq" : t === "Sự cố" || t === "Còn thiếu" ? "sc" : "");
    dt.before(g); g.append(dt, dd);
  }));

  let all = false, cur = 0;
  const btn = $("#mo-het"), strip = $(".rail nav"), links = [...strip.children];
  function mark(i) {
    cur = i;
    links.forEach((a, k) => k === i ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current"));
    strip.scrollLeft = links[i].offsetLeft - links[0].offsetLeft - 16;
  }
  function show(scroll) {
    const t = document.getElementById(location.hash.slice(1)), found = stages.findIndex(s => t && s.contains(t)), at = found < 0 ? cur : found;
    stages.forEach((s, i) => s.hidden = !all && i !== at);
    mark(at);
    for (let d = t?.closest("details"); d; d = d.parentElement.closest("details")) d.open = true;
    if (scroll && t) t.scrollIntoView();
  }
  // Khi mở toàn bộ trang, mục đang đọc là mục cuối cùng có đầu mục đã lên tới phần trên màn hình.
  addEventListener("scroll", () => {
    if (!all) return;
    const end = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
    const i = end ? stages.length - 1 : Math.max(0, stages.findLastIndex(s => s.getBoundingClientRect().top < 140));
    if (i !== cur) mark(i);
  }, { passive: true });
  btn.onclick = () => {
    all = !all; document.body.classList.toggle("all", all);
    document.querySelectorAll(".more").forEach(d => d.open = all);
    btn.textContent = all ? "Xem từng mục" : "Mở toàn bộ trang"; btn.setAttribute("aria-pressed", all);
    history.replaceState(null, "", "#" + S[cur].id); show(true); // giữ nguyên mục đang đọc
  };
  addEventListener("beforeprint", () => document.querySelectorAll(".more").forEach(d => d.open = true));
  addEventListener("hashchange", () => show(true));
  show(!!location.hash);
}
