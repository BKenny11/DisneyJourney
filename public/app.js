"use strict";
/* Magic Ledger front end – vanilla JS, no build step. */

const TYPES = {
  R: { icon: "🎢", label: "Rides", one: "Ride", verb: "I've ridden this" },
  D: { icon: "🍽️", label: "Dining", one: "Restaurant", verb: "I've eaten here" },
  S: { icon: "🎭", label: "Shows", one: "Show", verb: "I've seen this" },
  H: { icon: "🛏️", label: "Hotels", one: "Hotel", verb: "I've stayed here" },
  C: { icon: "🚢", label: "Ships", one: "Ship", verb: "I've sailed on this" },
  X: { icon: "✨", label: "Experiences", one: "Experience", verb: "I've done this" },
};
const TYPE_ORDER = ["R", "D", "S", "H", "C", "X"];
const KIND_LABEL = { park: "Parks & Entertainment", stays: "Hotels & Resorts", cruise: "Ships, Islands & Onboard" };

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

// ---------- state ----------
let CAT = null;                 // catalog.json
let ST = { entries: {}, custom: [], hidden: new Set() };
const IDX = { dest: {}, park: {}, area: {}, item: {} };
const UI = { type: "all", status: "all", edit: false, showHidden: false };

// ---------- API + sync ----------
// The last known data and any unsaved changes are also kept on the device, so the
// home screen app opens straight away and nothing is lost if iOS closes it.
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
};
const LS_STATE = "ledger:state", LS_PENDING = "ledger:pending";
const pending = new Map();      // item_id -> entry snapshot waiting to be saved
const touched = new Set();      // item ids edited while a refresh is in flight
let flushing = false, failCount = 0, retryT = null, refreshing = false, mutations = 0;

const saveLocal = () => store.set(LS_STATE, { entries: ST.entries, custom: ST.custom, hidden: [...ST.hidden] });
const savePending = () => store.set(LS_PENDING, [...pending]);
const showSignin = (on) => { $("signin").hidden = !on; };

function setSync(text, err) {
  const el = $("sync");
  el.textContent = text;
  el.className = "sync glass" + (err ? " err" : "");
}
async function http(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
    redirect: "manual", // an expired Cloudflare login answers with a redirect
  });
  if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403) throw new Error("auth");
  if (!res.ok) throw new Error("http " + res.status);
  return res.json();
}
async function flush() {
  if (flushing || !pending.size) return;
  flushing = true;
  clearTimeout(retryT);
  setSync("Saving…");
  while (pending.size) {
    const [id, entry] = pending.entries().next().value;
    try {
      await http("PUT", "/api/entry/" + encodeURIComponent(id), entry);
      failCount = 0;
    } catch (e) {
      if (e.message === "auth") { flushing = false; setSync(""); showSignin(true); return; }
      if (!/^http 4(?!29)/.test(e.message)) { // offline or server trouble: keep it and retry
        failCount++;
        flushing = false;
        setSync("Offline, will retry", true);
        retryT = setTimeout(flush, Math.min(15000, 1500 * failCount));
        return;
      }
      toast("One change couldn't be saved");
    }
    if (pending.get(id) === entry) { pending.delete(id); savePending(); }
  }
  flushing = false;
  setSync("Saved ✓");
  setTimeout(() => { if (!pending.size) setSync(""); }, 1800);
}

let shown = false;
function applyState(state) {
  const next = JSON.stringify([state.entries, state.custom, [...state.hidden]]);
  const same = shown && next === JSON.stringify([ST.entries, ST.custom, [...ST.hidden]]);
  ST = { entries: state.entries, custom: state.custom, hidden: new Set(state.hidden) };
  if (same) return;
  buildIndex();
  if (shown && document.activeElement && document.activeElement.closest("form.add")) return; // don't wipe typing
  render();
  shown = true;
}
async function refresh() {
  if (refreshing || !CAT) return;
  refreshing = true;
  try {
    await flush();
    touched.clear();
    const unsaved = [...pending.keys()], before = mutations;
    const state = await http("GET", "/api/state");
    showSignin(false);
    if (before !== mutations) return; // something was added or hidden meanwhile; next refresh gets it
    for (const id of new Set([...unsaved, ...touched, ...pending.keys()])) {
      if (ST.entries[id]) state.entries[id] = ST.entries[id]; else delete state.entries[id];
    }
    applyState(state);
    saveLocal();
    if (!pending.size && $("sync").textContent.startsWith("Offline")) setSync("");
  } finally { refreshing = false; }
}
function refreshQuietly() {
  refresh().catch((e) => { if (e.message === "auth") showSignin(true); else setSync("Offline", true); });
}

function getEntry(id) {
  return ST.entries[id] || { done: false, rating: null, again: null, date: null, notes: null };
}
function setEntry(id, patch) {
  const e = { ...getEntry(id), ...patch };
  const empty = !e.done && !e.rating && !e.again && !e.date && !(e.notes && e.notes.trim());
  if (empty) delete ST.entries[id]; else ST.entries[id] = e;
  pending.set(id, { ...e });
  touched.add(id);
  saveLocal();
  savePending();
  flush();
}

// ---------- catalog indexing ----------
function buildIndex() {
  IDX.dest = {}; IDX.park = {}; IDX.area = {}; IDX.item = {};
  const customByArea = {};
  for (const c of ST.custom) (customByArea[c.area_id] ||= []).push(c);
  for (const d of CAT.destinations) {
    IDX.dest[d.id] = d;
    for (const p of d.parks) {
      p.dest = d; IDX.park[p.id] = p;
      for (const a of p.areas) {
        a.park = p; IDX.area[a.id] = a;
        a.all = a.items.filter((i) => !i.custom);
        a.items = a.all.concat((customByArea[a.id] || []).map((c) => ({ id: c.id, t: c.t, n: c.name, custom: true })));
        for (const i of a.items) { i.area = a; IDX.item[i.id] = i; }
      }
    }
  }
}
const visible = (i) => !ST.hidden.has(i.id);
const itemsOfArea = (a) => a.items.filter(visible);
const itemsOfPark = (p) => p.areas.flatMap(itemsOfArea);
const itemsOfDest = (d) => d.parks.flatMap(itemsOfPark);
const allItems = () => CAT.destinations.flatMap(itemsOfDest);
const isDone = (i) => !!(ST.entries[i.id] && ST.entries[i.id].done);
function count(items) {
  const done = items.reduce((n, i) => n + (isDone(i) ? 1 : 0), 0);
  return { done, total: items.length, pct: items.length ? Math.round((done / items.length) * 100) : 0 };
}
const crumb = (i) => `${i.area.park.dest.name} · ${i.area.park.name} · ${i.area.name}`;

// ---------- small renderers ----------
const stars = (n) => n ? `<span class="stars" aria-label="${n} of 5 stars">${"★".repeat(n)}<span class="off">${"★".repeat(5 - n)}</span></span>` : "";
const ring = (pct, cls = "") => `<div class="ring ${cls}" style="--p:${pct}"><b>${pct}%</b></div>`;
const bar = (pct) => `<div class="bar"><i style="width:${pct}%"></i></div>`;
const fmtDate = (d) => d ? new Date(d + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";

function tile(href, emoji, name, items) {
  const c = count(items);
  return `<a class="card tile" href="${href}"><span class="em">${emoji}</span><span class="tx"><b>${esc(name)}</b><small>${c.done} of ${c.total} done</small>${bar(c.pct)}</span><span class="pct">${c.pct}%</span></a>`;
}
function row(i, { showCrumb = false } = {}) {
  const e = getEntry(i.id), hid = ST.hidden.has(i.id);
  const t = TYPES[i.t] || TYPES.X;
  let meta = "";
  if (e.rating) meta += stars(e.rating);
  if (e.again === "y") meta += `<span class="tag">Must do again</span>`;
  if (e.again === "n") meta += `<span class="tag n">Skip</span>`;
  if (e.date) meta += `<span class="date">${fmtDate(e.date)}</span>`;
  if (e.notes) meta += `<span class="note-i" title="Has notes">📝</span>`;
  let edit = "";
  if (hid) edit = `<button class="chip ghost" data-a="unhide" data-id="${esc(i.id)}">Restore</button>`;
  else if (UI.edit) edit = i.custom
    ? `<button class="chip ghost" data-a="delcustom" data-id="${esc(i.id)}">Delete</button>`
    : `<button class="chip ghost" data-a="hide" data-id="${esc(i.id)}">Hide</button>`;
  return `<div class="row ${e.done ? "on" : ""} ${hid ? "hid" : ""}">
    <button class="cb" data-a="tog" data-id="${esc(i.id)}" role="checkbox" aria-checked="${!!e.done}" aria-label="${esc(i.n)}: ${esc(t.verb)}">${e.done ? "✓" : ""}</button>
    <button class="nm" data-a="open" data-id="${esc(i.id)}"><span class="t" title="${t.one}">${t.icon}</span><span class="tx"><span class="name">${esc(i.n)}</span>${showCrumb ? `<small>${esc(crumb(i))}</small>` : ""}${meta ? `<span class="meta">${meta}</span>` : ""}</span></button>${edit}</div>`;
}

// ---------- pages ----------
function pageHome() {
  const items = allItems(), c = count(items);
  const per = TYPE_ORDER.map((t) => [t, count(items.filter((i) => i.t === t))]).filter(([, x]) => x.total);
  const rated = items.filter((i) => getEntry(i.id).rating).sort((a, b) => getEntry(b.id).rating - getEntry(a.id).rating || a.n.localeCompare(b.n));
  const avg = rated.length ? (rated.reduce((s, i) => s + getEntry(i.id).rating, 0) / rated.length).toFixed(1) : "";
  let h = `<div class="ph"><h1>Your journey</h1></div><div class="card hero">${ring(c.pct, "lg")}<div><p><b>${c.done}</b> of ${c.total} checked off</p><p>${rated.length ? `${rated.length} rated, average ${avg}★` : "Nothing rated yet"}</p></div></div>`;
  h += `<div class="card stats">` + per.map(([t, x]) => `<div class="stat"><small>${TYPES[t].icon} ${TYPES[t].label}</small><div class="n">${x.done}<small>/${x.total}</small></div>${bar(x.pct)}</div>`).join("") + `</div>`;
  h += `<div class="sec-h"><h2>Destinations</h2><a href="#/explore">See all</a></div><div class="grid">` +
    CAT.destinations.map((d) => tile(`#/d/${d.id}`, d.emoji, d.name, itemsOfDest(d))).join("") + `</div>`;
  if (rated.length) {
    h += `<div class="sec-h"><h2>Top rated</h2><a href="#/ratings">All ratings</a></div><div class="card area">` +
      rated.slice(0, 8).map((i) => row(i, { showCrumb: true })).join("") + `</div>`;
  }
  h += `<p class="backup"><a href="/api/export" download="magic-ledger-backup.json">Download a backup</a> of your data</p>`;
  return h;
}

function pageExplore() {
  return `<div class="ph"><h1>Explore</h1></div><div class="grid">` +
    CAT.destinations.map((d) => tile(`#/d/${d.id}`, d.emoji, d.name, itemsOfDest(d))).join("") + `</div>`;
}

function pageDest(id) {
  const d = IDX.dest[id];
  if (!d) return notFound();
  const c = count(itemsOfDest(d));
  let h = `<div class="ph"><span class="em">${d.emoji}</span><div class="tx"><h1>${esc(d.name)}</h1><small>${c.done} of ${c.total} done</small></div>${ring(c.pct)}</div>`;
  for (const kind of ["park", "cruise", "stays"]) {
    const ps = d.parks.filter((p) => p.kind === kind);
    if (!ps.length) continue;
    h += `<div class="sec-h"><h2>${KIND_LABEL[kind]}</h2></div><div class="grid">` +
      ps.map((p) => tile(`#/p/${p.id}`, p.emoji, p.name, itemsOfPark(p))).join("") + `</div>`;
  }
  return h;
}

function pagePark(id) {
  const p = IDX.park[id];
  if (!p) return notFound();
  const all = itemsOfPark(p), c = count(all);
  const types = TYPE_ORDER.filter((t) => all.some((i) => i.t === t));
  const hiddenCount = p.areas.reduce((n, a) => n + a.items.filter((i) => ST.hidden.has(i.id)).length, 0);
  const keep = (i) => {
    const e = getEntry(i.id);
    if (UI.type !== "all" && i.t !== UI.type) return false;
    if (UI.status === "done" && !e.done) return false;
    if (UI.status === "todo" && e.done) return false;
    if (UI.status === "fav" && !(e.again === "y" || (e.rating || 0) >= 4)) return false;
    return true;
  };
  let h = `<div class="ph"><span class="em">${p.emoji}</span><div class="tx"><h1>${esc(p.name)} ${c.pct === 100 && c.total ? "🎉" : ""}</h1><small>${esc(p.dest.name)}<br>${c.done} of ${c.total} done</small></div>${ring(c.pct)}</div>`;
  const chip = (on, a, v, l) => `<button class="chip ${on ? "on" : ""}" data-a="${a}" data-v="${v}" aria-pressed="${on}">${l}</button>`;
  h += `<div class="chips scroll">` + chip(UI.type === "all", "ftype", "all", "All types") +
    types.map((t) => chip(UI.type === t, "ftype", t, `${TYPES[t].icon} ${TYPES[t].label} ${count(all.filter((i) => i.t === t)).done}/${all.filter((i) => i.t === t).length}`)).join("") + `</div>`;
  h += `<div class="segctl" role="group" aria-label="Show">` + [["all", "All"], ["done", "Done"], ["todo", "Not yet"], ["fav", "Favorites"]].map(([v, l]) => `<button class="${UI.status === v ? "on" : ""}" data-a="fstat" data-v="${v}" aria-pressed="${UI.status === v}">${l}</button>`).join("") + `</div>`;
  h += `<div class="tools">` + (hiddenCount ? `<button class="chip ghost" data-a="showhidden">${UI.showHidden ? "Hide" : "Show"} ${hiddenCount} hidden</button>` : "") +
    `<button class="chip ${UI.edit ? "on" : ""}" data-a="edit">${UI.edit ? "Done editing" : "Edit list"}</button></div>`;
  let matches = 0;
  for (const a of p.areas) {
    const list = (UI.showHidden || UI.edit ? a.items : a.items.filter(visible)).filter((i) => keep(i) || ST.hidden.has(i.id) && UI.showHidden);
    if (!list.length && !UI.edit) continue;
    matches += list.length;
    const ac = count(itemsOfArea(a));
    h += `<section><h3 class="group-h"><span>${esc(a.name)}</span><small>${ac.done}/${ac.total}</small></h3><div class="card area">${list.map((i) => row(i)).join("")}`;
    if (UI.edit) h += `<form class="add" data-a="addform" data-area="${esc(a.id)}"><select name="t" aria-label="Type">${TYPE_ORDER.map((t) => `<option value="${t}" ${t === (UI.type !== "all" ? UI.type : "R") ? "selected" : ""}>${TYPES[t].icon} ${TYPES[t].one}</option>`).join("")}</select><input name="n" placeholder="Add to ${esc(a.name)}" maxlength="200" aria-label="New item name"><button class="btn" type="submit">Add</button></form>`;
    h += `</div></section>`;
  }
  if (!matches && !UI.edit) h += `<div class="card empty">Nothing matches these filters.</div>`;
  return h;
}

function pageRatings() {
  const items = allItems().filter((i) => { const e = getEntry(i.id); return e.rating || e.again; });
  let h = `<div class="ph"><h1>My Ratings</h1></div>`;
  if (!items.length) return h + `<div class="card empty">Rate something you've done and it will show up here.<br>Open any item and tap the stars.</div>`;
  const by = (r) => items.filter((i) => getEntry(i.id).rating === r).sort((a, b) => a.n.localeCompare(b.n));
  for (let r = 5; r >= 1; r--) {
    const l = by(r);
    if (l.length) h += `<div class="sec-h"><h2>${stars(r)}</h2><small>${l.length}</small></div><div class="card area">${l.map((i) => row(i, { showCrumb: true })).join("")}</div>`;
  }
  const yes = items.filter((i) => getEntry(i.id).again === "y"), no = items.filter((i) => getEntry(i.id).again === "n");
  if (yes.length) h += `<div class="sec-h"><h2>Must do again</h2><small>${yes.length}</small></div><div class="card area">${yes.map((i) => row(i, { showCrumb: true })).join("")}</div>`;
  if (no.length) h += `<div class="sec-h"><h2>Would skip next time</h2><small>${no.length}</small></div><div class="card area">${no.map((i) => row(i, { showCrumb: true })).join("")}</div>`;
  return h;
}

function pageSearch(q) {
  const n = norm(q);
  let h = `<div class="ph"><h1>Search</h1></div>`;
  if (!n) return h + `<div class="card empty">Type to search every ride, restaurant, show, hotel and ship.</div>`;
  const hits = allItems().filter((i) => norm(i.n).includes(n) || norm(crumb(i)).includes(n));
  h += `<p class="mut">${hits.length} result${hits.length === 1 ? "" : "s"} for “${esc(q)}”${hits.length > 150 ? " (showing 150)" : ""}</p>`;
  if (!hits.length) return h + `<div class="card empty">No matches.</div>`;
  return h + `<div class="card area">${hits.slice(0, 150).map((i) => row(i, { showCrumb: true })).join("")}</div>`;
}
const notFound = () => `<div class="card empty">That page doesn't exist. <a href="#/">Go home</a></div>`;

// ---------- router ----------
const TABS = ["home", "explore", "ratings"];
function route() {
  const [, kind, arg] = (location.hash || "#/").match(/^#\/([^/]*)\/?(.*)$/) || [];
  const a = decodeURIComponent(arg || "");
  let h, nav = "home", back = null;
  if (!kind) h = pageHome();
  else if (kind === "explore") { h = pageExplore(); nav = "explore"; }
  else if (kind === "d") { h = pageDest(a); nav = "explore"; back = "#/explore"; }
  else if (kind === "p") { h = pagePark(a); nav = "explore"; back = IDX.park[a] ? `#/d/${IDX.park[a].dest.id}` : "#/explore"; }
  else if (kind === "ratings") { h = pageRatings(); nav = "ratings"; }
  else if (kind === "s") { h = pageSearch(a); nav = ""; }
  else h = notFound();
  document.querySelectorAll("#nav a").forEach((el) => {
    const on = el.dataset.nav === nav;
    el.classList.toggle("on", on);
    if (on) el.setAttribute("aria-current", "page"); else el.removeAttribute("aria-current");
  });
  if (nav) $("nav").dataset.i = TABS.indexOf(nav);
  $("back").hidden = !back;
  if (back) $("back").href = back;
  document.body.classList.toggle("has-back", !!back);
  document.body.classList.toggle("searching", kind === "s");
  if (kind === "s") { if (document.activeElement !== $("q")) $("q").value = a; } else $("q").value = "";
  return h;
}
let lastPath = "";
function render() {
  if (!CAT) return;
  const y = scrollY, path = location.hash;
  $("app").innerHTML = route();
  if (path !== lastPath) { scrollTo(0, 0); lastPath = path; } else scrollTo(0, y);
  if ($("dlg").open) fillDialog();
}
window.addEventListener("hashchange", () => { UI.edit = false; UI.showHidden = false; UI.type = "all"; UI.status = "all"; render(); });

// ---------- item dialog ----------
let dlgId = null, noteTimer = null;
function openItem(id) { dlgId = id; fillDialog(); const d = $("dlg"); if (!d.open) d.showModal(); }
function fillDialog() {
  const i = IDX.item[dlgId];
  if (!i) { $("dlg").close(); return; }
  const e = getEntry(i.id), t = TYPES[i.t] || TYPES.X;
  const keepNotes = document.getElementById("d-notes");
  const typing = keepNotes && document.activeElement === keepNotes;
  if (typing) return; // don't clobber what's being typed
  const scrolled = $("dlg").querySelector(".d-b")?.scrollTop || 0;
  $("dlg").innerHTML = `
    <div class="grab" aria-hidden="true"></div>
    <div class="d-h"><span style="font-size:30px">${t.icon}</span><div class="tx"><h2 id="dlg-title">${esc(i.n)}</h2><small>${esc(crumb(i))}</small></div><button class="d-x" data-a="close" aria-label="Close">×</button></div>
    <div class="d-b">
      <button class="big-cb ${e.done ? "on" : ""}" data-a="tog" data-id="${esc(i.id)}" role="checkbox" aria-checked="${!!e.done}"><span class="cb">${e.done ? "✓" : ""}</span>${esc(t.verb)}</button>
      <div class="fld"><span class="lb">Your rating</span><div class="starpick" role="radiogroup" aria-label="Rating">${[1, 2, 3, 4, 5].map((n) => `<button class="${e.rating >= n ? "on" : ""}" data-a="star" data-n="${n}" role="radio" aria-checked="${e.rating === n}" aria-label="${n} star${n > 1 ? "s" : ""}">★</button>`).join("")}</div></div>
      <div class="fld"><span class="lb">Would you do it again?</span><div class="seg"><button class="chip ${e.again === "y" ? "on" : ""}" data-a="again" data-v="y">⭐ Must do again</button><button class="chip ${e.again === "n" ? "on" : ""}" data-a="again" data-v="n">👎 Skip next time</button></div></div>
      <div class="fld"><label for="d-date">Date visited</label><input id="d-date" type="date" value="${esc(e.date || "")}"></div>
      <div class="fld"><label for="d-notes">Notes</label><textarea id="d-notes" maxlength="4000" placeholder="Memories, tips, what you ordered…">${esc(e.notes || "")}</textarea></div>
    </div>
    <div class="d-f">${i.custom ? `<button class="btn danger" data-a="delcustom" data-id="${esc(i.id)}">Delete item</button>` : ST.hidden.has(i.id) ? `<button class="btn sec" data-a="unhide" data-id="${esc(i.id)}">Restore to list</button>` : `<button class="btn sec" data-a="hide" data-id="${esc(i.id)}">Hide from list</button>`}<button class="btn" data-a="close">Done</button></div>`;
  $("dlg").querySelector(".d-b").scrollTop = scrolled;
}
$("dlg").addEventListener("click", (ev) => { if (ev.target === $("dlg")) $("dlg").close(); });
$("dlg").addEventListener("input", (ev) => {
  if (ev.target.id === "d-notes") { clearTimeout(noteTimer); const v = ev.target.value, id = dlgId; noteTimer = setTimeout(() => { setEntry(id, { notes: v }); render(); }, 600); }
});
$("dlg").addEventListener("change", (ev) => {
  if (ev.target.id === "d-date") { const v = ev.target.value || null; setEntry(dlgId, { date: v, ...(v && !getEntry(dlgId).done ? { done: true } : {}) }); render(); }
});
$("dlg").addEventListener("close", () => { clearTimeout(noteTimer); const t = document.getElementById("d-notes"); if (t && dlgId && (getEntry(dlgId).notes || "") !== t.value) setEntry(dlgId, { notes: t.value }); render(); });

// ---------- actions ----------
let toastT;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2600); }

document.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-a]");
  if (!b || b.tagName === "FORM") return;
  const a = b.dataset.a, id = b.dataset.id || dlgId;
  if (!a || a === "addform") return;
  if (a === "tog") { setEntry(id, { done: !getEntry(id).done }); }
  else if (a === "open") { openItem(id); return; }
  else if (a === "close") { $("dlg").close(); return; }
  else if (a === "star") { const n = +b.dataset.n, cur = getEntry(id).rating; setEntry(id, cur === n ? { rating: null } : { rating: n, done: true }); }
  else if (a === "again") { const v = b.dataset.v; setEntry(id, { again: getEntry(id).again === v ? null : v, ...(getEntry(id).again === v ? {} : { done: true }) }); }
  else if (a === "ftype") UI.type = b.dataset.v;
  else if (a === "fstat") UI.status = b.dataset.v;
  else if (a === "edit") UI.edit = !UI.edit;
  else if (a === "showhidden") UI.showHidden = !UI.showHidden;
  else if (a === "hide") { mutations++; try { ST.hidden.add(id); await http("PUT", "/api/hidden/" + encodeURIComponent(id)); toast("Hidden – you can restore it from the park page"); } catch { ST.hidden.delete(id); toast("Couldn't hide that item"); } }
  else if (a === "unhide") { mutations++; try { ST.hidden.delete(id); await http("DELETE", "/api/hidden/" + encodeURIComponent(id)); } catch { ST.hidden.add(id); toast("Couldn't restore that item"); } }
  else if (a === "delcustom") {
    if (!confirm("Delete this item and its check mark, rating and notes?")) return;
    mutations++;
    try { await http("DELETE", "/api/custom/" + encodeURIComponent(id)); ST.custom = ST.custom.filter((c) => c.id !== id); delete ST.entries[id]; pending.delete(id); savePending(); buildIndex(); $("dlg").open && $("dlg").close(); }
    catch { toast("Couldn't delete that item"); }
  }
  saveLocal();
  render();
});

document.addEventListener("submit", async (ev) => {
  const f = ev.target.closest("form[data-a=addform]");
  if (!f) return;
  ev.preventDefault();
  const name = f.n.value.trim();
  if (!name) return;
  try {
    const c = await http("POST", "/api/custom", { area_id: f.dataset.area, t: f.t.value, name });
    mutations++; ST.custom.push(c); saveLocal(); buildIndex(); render();
  } catch { toast("Couldn't add that item"); }
});

let searchPrev = "#/";
function openSearch() {
  if (!location.hash.startsWith("#/s/")) searchPrev = location.hash || "#/";
  document.body.classList.add("searching"); // show the field first so iOS opens the keyboard
  $("q").focus();
  history.replaceState(null, "", "#/s/");
  render();
}
function closeSearch() {
  $("q").value = "";
  $("q").blur();
  history.replaceState(null, "", searchPrev);
  render();
}
$("searchbtn").addEventListener("click", openSearch);
$("qcancel").addEventListener("click", closeSearch);
$("q").addEventListener("input", (ev) => { history.replaceState(null, "", "#/s/" + encodeURIComponent(ev.target.value)); render(); });
$("q").addEventListener("keydown", (ev) => { if (ev.key === "Escape") closeSearch(); else if (ev.key === "Enter") ev.target.blur(); });
document.addEventListener("keydown", (ev) => { if (ev.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !$("dlg").open) { ev.preventDefault(); openSearch(); } });

$("signin").querySelector("button").addEventListener("click", () => location.assign("/?signin=1"));
window.addEventListener("scroll", () => document.body.classList.toggle("scrolled", scrollY > 8), { passive: true });
window.addEventListener("online", refreshQuietly);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshQuietly(); });

// ---------- boot ----------
(async function init() {
  if (location.search) history.replaceState(null, "", location.pathname + location.hash);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  for (const [id, entry] of store.get(LS_PENDING) || []) pending.set(id, entry);
  try {
    const res = await fetch("/catalog.json");
    if (!res.ok) throw new Error("catalog");
    CAT = await res.json();
    const cached = store.get(LS_STATE);
    if (cached) applyState(cached); // show the last known data at once
    await refresh();
  } catch (e) {
    if (e.message === "auth") showSignin(true);
    if (shown) { if (e.message !== "auth") setSync("Offline", true); return; }
    $("app").innerHTML = `<div class="card empty"><h2>Couldn't load your ledger</h2><p>${e.message === "auth" ? "Sign in again to see your data." : "Check your connection and try again."}</p><button class="btn" onclick="location.reload()">Reload</button></div>`;
  }
})();
