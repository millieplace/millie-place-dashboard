/* '매장 찾기' 탭
 * 데이터: stores.json(공개), stores_private.enc.json + stores_lock.json(연락처, 비밀번호로만 열림)
 * 만드는 스크립트: build_stores.py · 탭을 처음 열 때만 데이터를 불러온다.
 */
const StoreFinder = (() => {
  const PAGE = 24;
  const DAY = 86400000;
  // 매장명이 바뀐 곳: 예전 이름(지난 데이터) → 지금 엑셀 이름
  const RENAMED = { "인크커피 하남미사 1호점": "인크커피 하남점" };
  const state = { q: "", status: "active", sido: "", hub: "", type: "", mood: "", cap: 0, flag: "", sort: "clicks", view: "card", shown: PAGE };
  let stores = null, updatedAt = "", loading = null, contacts = null, lockReady = false;

  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
  const short = d => isDate(d) ? `${d.slice(2, 4)}.${d.slice(5, 7)}.${d.slice(8)}` : (d || "-");
  const today = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const daysTo = d => Math.round((Date.parse(d) - Date.parse(today())) / DAY);

  /* ---------- 데이터 ---------- */
  function ensureLoaded() {
    if (!loading) {
      loading = (async () => {
        const res = await fetch("./stores.json", { cache: "no-cache" });
        if (!res.ok) throw new Error("stores.json을 불러오지 못했습니다");
        const json = await res.json();
        updatedAt = json.updated_at;
        stores = json.stores.map(prepare);
        const lock = await fetch("./stores_lock.json", { method: "HEAD", cache: "no-cache" }).catch(() => null);
        lockReady = !!(lock && lock.ok);
      })().catch(e => { loading = null; throw e; });
    }
    return loading;
  }

  function prepare(s) {
    s.active = s.status === "제휴 중" || s.status === "해지 예정";
    s.ending = s.active && (s.status === "해지 예정" || isDate(s.term));
    s.renewSoon = s.active && !s.ending && isDate(s.renew) && daysTo(s.renew) >= 0 && daysTo(s.renew) <= 30;
    s.region = [s.sido, s.gugun].filter(Boolean).join(" ");
    s.search = [s.name, s.region, s.address, s.near, s.hub, s.type, s.intro, ...(s.feature || []), ...(s.theme || []), ...(s.mood || [])].join(" ").toLowerCase();
    s.weeks = weeklyClicks(s.name);
    s.clicks = s.weeks ? s.weeks.last30 : 0;
    return s;
  }

  // 일별 혜택클릭(daily_store)에서 최근 30일 합계와 8주 추이를 만든다
  let clickIndex = null;
  function weeklyClicks(name) {
    if (!clickIndex) {
      const daily = ((METRICS_DATA || {}).daily_store || {}).daily_totals || {};
      const dates = Object.keys(daily).sort();
      const last = dates[dates.length - 1];
      clickIndex = { last, by: {} };
      if (last) dates.forEach(d => {
        const ago = Math.round((Date.parse(last) - Date.parse(d)) / DAY);
        if (ago >= 60) return;
        Object.entries(daily[d] || {}).forEach(([n, v]) => {
          const r = clickIndex.by[n.trim()] || (clickIndex.by[n.trim()] = { last30: 0, prev30: 0, weeks: Array(8).fill(0) });
          if (ago < 30) r.last30 += v; else r.prev30 += v;
          if (ago < 56) r.weeks[7 - Math.floor(ago / 7)] += v;
        });
      });
    }
    return clickIndex.by[name.trim()] || null;
  }

  /* ---------- 연락처 잠금 ---------- */
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  async function unlock(password) {
    const get = async f => { const r = await fetch(f, { cache: "no-cache" }); if (!r.ok) throw new Error("load"); return r.json(); };
    const [lock, enc] = await Promise.all([get("./stores_lock.json"), get("./stores_private.enc.json")]);
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
    const kek = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: unb64(lock.salt), iterations: lock.iter }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const pkcs8 = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(lock.iv) }, kek, unb64(lock.priv));
    const priv = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
    const raw = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, priv, unb64(enc.key));
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    const body = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(enc.iv) }, key, unb64(enc.data));
    contacts = JSON.parse(new TextDecoder().decode(body));
  }

  function lockForm() {
    return lockReady
      ? `<form class="sf-lock" data-sf-lock><span>🔒 담당자·연락처·해지사유</span>
           <input type="password" autocomplete="off" placeholder="비밀번호" aria-label="연락처 비밀번호" required>
           <button type="submit">열기</button><span class="sf-lock-msg" role="status"></span></form>`
      : `<div class="sf-lock"><span>🔒 담당자·연락처는 비밀번호 설정이 끝나면 여기에 표시돼요</span></div>`;
  }

  async function onLockSubmit(form) {
    const msg = form.querySelector(".sf-lock-msg"), btn = form.querySelector("button");
    btn.disabled = true; msg.textContent = "확인 중...";
    try {
      await unlock(form.querySelector("input").value);
      render();
      const dlg = $("sf-dialog");
      if (dlg.open) dlg.querySelector(".sf-detail").outerHTML = detailHtml(stores.find(s => s.code === dlg.dataset.code));
    } catch (e) {
      msg.textContent = e.message === "load" ? "연락처 파일을 불러오지 못했어요" : "비밀번호가 맞지 않아요";
      btn.disabled = false;
    }
  }

  /* ---------- 목록 ---------- */
  function filtered() {
    const words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
    const inStatus = s => ({
      active: s.active, short: /단기$/.test(s.status), closed: s.status === "해지" || s.status === "제휴 취소", all: true,
    }[state.status]);
    const list = stores.filter(s => inStatus(s)
      && words.every(w => s.search.includes(w))
      && (!state.sido || s.sido === state.sido) && (!state.hub || s.hub === state.hub)
      && (!state.type || s.type === state.type) && (!state.mood || (s.mood || []).includes(state.mood))
      && (!state.cap || (s.cap || 0) >= state.cap)
      && (!state.flag || s[state.flag]));
    const by = {
      clicks: (a, b) => b.clicks - a.clicks,
      name: (a, b) => a.name.localeCompare(b.name, "ko"),
      expose: (a, b) => (isDate(b.expose) ? b.expose : "").localeCompare(isDate(a.expose) ? a.expose : ""),
      renew: (a, b) => sortRenew(a).localeCompare(sortRenew(b)),
      hubKm: (a, b) => (a.hubKm ?? 999) - (b.hubKm ?? 999),
    }[state.sort];
    return list.sort((a, b) => by(a, b) || a.name.localeCompare(b.name, "ko"));
  }
  // 앞으로 올 날짜를 먼저, 지난 날짜와 빈칸은 뒤로
  const sortRenew = s => !isDate(s.renew) ? "9" : (daysTo(s.renew) >= 0 ? "0" : "5") + s.renew;

  function badge(s) {
    if (s.ending) {
      const past = isDate(s.term) && daysTo(s.term) < 0;
      return `<span class="sf-badge warn">${isDate(s.term) ? `${short(s.term)} ${past ? "종료" : "종료 예정"}` : "종료 예정"}</span>`;
    }
    if (s.status === "제휴 중") return s.renewSoon ? `<span class="sf-badge accent">재계약 ${daysTo(s.renew) ? `D-${daysTo(s.renew)}` : "오늘"}</span>` : "";
    return `<span class="sf-badge ${s.status === "해지" ? "bad" : "mute"}">${esc(s.status)}</span>`;
  }

  const photo = s => s.photo
    ? `<img src="./img/stores/${encodeURIComponent(s.code)}.webp" alt="${esc(s.name)} 매장 사진" loading="lazy" width="480" height="360">`
    : `<div class="sf-nophoto">사진 준비 중</div>`;

  const chips = (arr, cls = "") => (arr || []).map(t => `<span class="sf-chip ${cls}">${esc(t)}</span>`).join("");

  function spark(s) {
    if (!s.weeks) return "";
    const mx = Math.max(1, ...s.weeks.weeks);
    return `<span class="sf-spark" title="최근 8주 혜택클릭: ${s.weeks.weeks.join(" · ")}">${s.weeks.weeks.map(v => `<i style="height:${Math.max(2, v / mx * 20)}px"></i>`).join("")}</span>`;
  }

  const place = s => s.hub ? `${esc(s.hub)} ${s.hubKm}km` : "";

  function cardHtml(s) {
    return `<button type="button" class="sf-card" data-sf-code="${esc(s.code)}">
      <div class="sf-photo">${photo(s)}${badge(s)}</div>
      <div class="sf-body">
        <div class="sf-name">${esc(s.name)}</div>
        <div class="sf-meta">${[esc(s.region), place(s)].filter(Boolean).join(" · ")}</div>
        ${s.intro ? `<div class="sf-intro">${esc(s.intro)}</div>` : ""}
        <div class="sf-chips">${s.type ? chips([s.type], "type") : ""}${chips((s.mood || []).slice(0, 2))}</div>
        <div class="sf-foot"><span>${s.cap ? `약 ${s.cap}명` : "인원 미확인"}${s.fit ? " · 모임 적합" : ""}</span>
          <span class="sf-clicks">${spark(s)}<b>${fmt(s.clicks)}</b></span></div>
      </div></button>`;
  }

  function tableHtml(list) {
    const c = s => (contacts || {})[s.code] || {};
    const priv = !!contacts;
    return `<div style="overflow-x:auto;"><table class="rank-table sf-table"><thead><tr>
        <th>매장명</th><th>지역</th><th>앱 노출</th><th>계약</th><th>재계약 시점</th><th>공간 형태</th>
        <th style="text-align:right">수용</th><th style="text-align:right">30일 클릭</th>${priv ? "<th>담당자</th><th>휴대폰</th><th>이메일</th>" : ""}</tr></thead>
      <tbody>${list.map(s => `<tr>
        <td><button type="button" class="sf-link" data-sf-code="${esc(s.code)}">${esc(s.name)}</button> ${badge(s)}</td>
        <td>${esc(s.region)}</td><td>${short(s.expose)}</td><td>${esc(short(s.contract))}</td><td>${short(s.renew)}</td><td>${esc(s.type || "-")}</td>
        <td class="rank-val">${s.cap || "-"}</td><td class="rank-val">${fmt(s.clicks)}</td>
        ${priv ? `<td>${esc(c(s).manager || "-")}</td><td>${esc(c(s).phone || "-")}</td><td>${esc(c(s).email || "-")}</td>` : ""}</tr>`).join("")}</tbody></table></div>`;
  }

  function options(key, label, values) {
    return `<select class="store-select" data-sf="${key}" aria-label="${label}"><option value="">${label} 전체</option>${values.map(([v, n]) => `<option value="${esc(v)}" ${state[key] === v ? "selected" : ""}>${esc(v)} (${n})</option>`).join("")}</select>`;
  }
  function tally(pool, get) {
    const m = {};
    pool.forEach(s => [].concat(get(s) || []).forEach(v => { m[v] = (m[v] || 0) + 1; }));
    return Object.entries(m).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ko"));
  }

  function render() {
    const active = stores.filter(s => s.active);
    const fit = active.filter(s => s.fit);
    const tile = (flag, label, value, sub) => `<button type="button" class="kpi-card sf-tile ${state.flag === flag && flag ? "on" : ""}" data-sf-flag="${flag}" aria-pressed="${state.flag === flag}">
        <div class="kpi-top"><div class="kpi-label">${label}</div></div><div class="kpi-value-row"><div class="kpi-value">${fmt(value)}<span class="unit">곳</span></div></div><div class="kpi-sub">${sub}</div></button>`;
    const sel = (key, opts) => `<select class="store-select" data-sf="${key}">${opts.map(([v, t]) => `<option value="${v}" ${String(state[key]) === String(v) ? "selected" : ""}>${t}</option>`).join("")}</select>`;
    $("stores-area").innerHTML = `
      <div class="kpi-grid sf-tiles">
        ${tile("", "운영 중인 매장", active.length, "제휴 중 + 해지 예정")}
        ${tile("fit", "모임 적합", fit.length, `수용 인원 합계 약 ${fmt(fit.reduce((a, s) => a + (s.cap || 0), 0))}명 (추정)`)}
        ${tile("renewSoon", "재계약 30일 이내", active.filter(s => s.renewSoon).length, "종료 예정 매장 제외")}
        ${tile("ending", "종료 예정", active.filter(s => s.ending).length, "해지일이 정해진 매장")}
      </div>
      <div class="section-card">
        <div class="sf-filters">
          <input type="search" id="sf-q" class="store-select" placeholder="매장명, 지역, 역, 분위기 검색" aria-label="매장 검색" value="${esc(state.q)}">
          ${sel("status", [["active", "운영 중"], ["short", "단기 제휴"], ["closed", "해지·취소"], ["all", "모든 상태"]])}
          ${options("sido", "시/도", tally(active, s => s.sido))}
          ${options("hub", "거점역", tally(active, s => s.hub))}
          ${options("type", "공간 형태", tally(active, s => s.type))}
          ${options("mood", "무드", tally(active, s => s.mood))}
          ${sel("cap", [[0, "수용 인원 전체"], [8, "8명 이상"], [10, "10명 이상"], [20, "20명 이상"], [30, "30명 이상"]])}
        </div>
        ${contacts ? `<div class="sf-lock open">🔓 연락처가 열려 있어요. 새로고침하면 다시 잠겨요.</div>` : lockForm()}
      </div>
      <div class="sf-bar"><span id="sf-count" role="status"></span><span class="sf-bar-right">
        ${sel("sort", [["clicks", "최근 30일 혜택클릭순"], ["expose", "최근 노출순"], ["renew", "재계약 빠른 순"], ["hubKm", "거점역 가까운 순"], ["name", "이름순"]])}
        <span class="segmented"><button type="button" data-sf-view="card" class="${state.view === "card" ? "active" : ""}">카드</button><button type="button" data-sf-view="table" class="${state.view === "table" ? "active" : ""}">표</button></span></span></div>
      <div id="sf-list"></div>
      <div class="kpi-sub" style="margin:10px 2px 0;">매장 정보 ${esc(updatedAt)} 기준 (엑셀 '제휴 매장(정리)' 탭, 추천 피드) · 거리는 직선거리 · 수용 인원과 모임 적합은 추정값이 섞여 있어요 · 혜택클릭 ${esc(clickIndex && clickIndex.last || "-")}까지</div>`;
    renderList();
  }

  function renderList() {
    const list = filtered();
    $("sf-count").innerHTML = `<b>${fmt(list.length)}</b>곳`;
    const part = state.view === "table" ? list : list.slice(0, state.shown);
    $("sf-list").innerHTML = !list.length
      ? `<div class="placeholder-panel"><h3>조건에 맞는 매장이 없어요</h3><p>필터를 하나씩 풀어 보세요.</p></div>`
      : state.view === "table" ? `<div class="section-card">${tableHtml(part)}</div>`
        : `<div class="sf-grid">${part.map(cardHtml).join("")}</div>${list.length > part.length ? `<button type="button" class="sf-more" data-sf-more>더 보기 (${part.length}/${list.length})</button>` : ""}`;
  }

  /* ---------- 상세 ---------- */
  function detailHtml(s) {
    const row = (k, v) => v ? `<div><dt>${k}</dt><dd>${v}</dd></div>` : "";
    const renewNote = !isDate(s.renew) ? "" : daysTo(s.renew) < 0 ? ` <span class="sf-faint">(지난 날짜)</span>` : s.active ? ` <span class="sf-faint">(${daysTo(s.renew)}일 뒤)</span>` : "";
    const uses = [s.fit && "모임 적합", s.seat8 && "8인 착석 가능", s.rent && "대관 가능", s.bookclub && "독서모임 운영 중", s.event && "행사·프로그램 있음"].filter(Boolean);
    const diff = s.weeks ? s.weeks.last30 - s.weeks.prev30 : 0;
    const p = contacts && (contacts[s.code] || {});
    const phone = p && p.phone ? `<a href="tel:${esc(p.phone.replace(/[^\d+]/g, ""))}">${esc(p.phone)}</a>` : "-";
    const mail = p && p.email ? `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : "-";
    return `<div class="sf-detail">
      <div class="sf-photo big">${photo(s)}</div>
      <div class="sf-dbody">
        <h2>${esc(s.name)} ${badge(s)}</h2>
        <div class="sf-meta">${esc(s.address || s.region)}</div>
        ${s.intro ? `<p class="sf-lead">${esc(s.intro)}</p>` : ""}
        ${s.detail ? `<p class="sf-text">${esc(s.detail)}</p>` : ""}
        <div class="sf-chips">${chips([s.type, s.size].filter(Boolean), "type")}${chips(s.feature)}${chips(s.mood)}</div>
        ${uses.length ? `<div class="sf-chips">${chips(uses, "use")}</div>` : ""}
        <dl>
          ${row("최근 30일 혜택클릭", `<b>${fmt(s.clicks)}건</b> ${s.weeks ? `<span class="sf-faint">직전 30일 ${fmt(s.weeks.prev30)}건 (${diff > 0 ? "+" : ""}${diff})</span> ${spark(s)}` : ""}`)}
          ${row("수용 인원", s.cap ? `약 ${s.cap}명` : "")}
          ${row("거점역", s.hub ? `${esc(s.hub)} 직선 ${s.hubKm}km` : "")}
          ${row("가까운 역", esc(s.near))}
          ${row("편의", esc(s.memo))}
          ${row("앱 노출일", short(s.expose))}
          ${row("계약 일자", esc(short(s.contract)))}
          ${row("재계약 시점", isDate(s.renew) ? short(s.renew) + renewNote : "")}
          ${row("해지일", isDate(s.term) ? short(s.term) : "")}
          ${row("지점코드", esc(s.code))}
        </dl>
        <div class="sf-links">
          ${s.naver ? `<a href="${esc(s.naver)}" target="_blank" rel="noopener">네이버 지도 ↗</a>` : ""}
          ${s.ig ? `<a href="https://www.instagram.com/${encodeURIComponent(s.ig)}/" target="_blank" rel="noopener">인스타그램 ↗</a>` : ""}
        </div>
        ${p ? `<dl class="sf-private">${row("담당자", esc(p.manager || "-"))}${row("휴대폰", phone)}${row("이메일", mail)}${row("해지사유", esc(p.termReason))}</dl>` : lockForm()}
      </div></div>`;
  }

  function show(html, code) {
    const dlg = $("sf-dialog");
    dlg.dataset.code = code || "";
    dlg.innerHTML = `<button type="button" class="sf-close" data-sf-close aria-label="닫기">✕</button>${html}`;
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
  }

  async function open(pick) {
    try { await ensureLoaded(); } catch (e) { show(`<div class="error">${esc(e.message)}</div>`); return; }
    const s = stores.find(pick);
    show(s ? detailHtml(s) : `<div class="empty-note" style="padding:40px;">엑셀 '제휴 매장(정리)' 탭에 없는 매장이에요.</div>`, s && s.code);
  }

  async function openTab() {
    if (stores) return;
    $("stores-area").innerHTML = `<div class="loading">매장 정보 불러오는 중...</div>`;
    try { await ensureLoaded(); render(); } catch (e) { $("stores-area").innerHTML = `<div class="error">${esc(e.message)}</div>`; }
  }

  /* ---------- 이벤트 ---------- */
  function init() {
    const area = $("stores-area"), dlg = $("sf-dialog");
    document.querySelector('#tab-nav [data-tab="stores"]').addEventListener("click", openTab);
    document.addEventListener("click", e => {
      const link = e.target.closest("[data-sf-name],[data-sf-code]");
      if (!link) return;
      if (link.dataset.sfCode) open(s => s.code === link.dataset.sfCode);
      else {
        const name = link.dataset.sfName.trim();
        open(s => s.name.trim() === (RENAMED[name] || name));
      }
    });
    area.addEventListener("click", e => {
      const t = e.target.closest("[data-sf-flag],[data-sf-view],[data-sf-more]");
      if (!t) return;
      if ("sfMore" in t.dataset) { state.shown += PAGE; renderList(); return; }
      if ("sfView" in t.dataset) state.view = t.dataset.sfView;
      else { state.flag = state.flag === t.dataset.sfFlag ? "" : t.dataset.sfFlag; state.status = "active"; if (state.flag === "renewSoon") state.sort = "renew"; }
      state.shown = PAGE; render();
    });
    area.addEventListener("input", e => { if (e.target.id === "sf-q") { state.q = e.target.value; state.shown = PAGE; renderList(); } });
    area.addEventListener("change", e => {
      const k = e.target.dataset.sf;
      if (!k) return;
      state[k] = k === "cap" ? Number(e.target.value) : e.target.value;
      state.shown = PAGE; renderList();
    });
    document.addEventListener("submit", e => { if (e.target.matches("[data-sf-lock]")) { e.preventDefault(); onLockSubmit(e.target); } });
    dlg.addEventListener("click", e => { if (e.target === dlg || e.target.closest("[data-sf-close]")) dlg.close(); });
  }

  return { init, link: name => `<button type="button" class="sf-link" data-sf-name="${esc(name)}">${esc(name)}</button>` };
})();
