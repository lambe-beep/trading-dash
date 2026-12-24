"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const money = v => (v ?? 0).toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = v => `<span class="${v > 0 ? "up" : v < 0 ? "dn" : ""}">${v > 0 ? "+" : ""}${money(v)}</span>`;
// Chiavi "td_": l'app ebook sta sullo stesso dominio e usa le sue ("gd_").
const store = {
  get: k => { try { return JSON.parse(localStorage.getItem("td_" + k)); } catch (e) { return null; } },
  set: (k, v) => { try { localStorage.setItem("td_" + k, JSON.stringify(v)); } catch (e) { } }
};
const view = { broker: null, tab: "pos", period: "oggi" };
let data = store.get("data"), busy = false;

// ---------- Google Drive (sola lettura)
let gisLoading;
function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return gisLoading || (gisLoading = new Promise((ok, ko) => {
    const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client";
    s.onload = ok; s.onerror = () => { gisLoading = null; ko(new Error("Google non raggiungibile (sei offline?)")); };
    document.head.appendChild(s);
  }));
}
const validToken = () => { const t = store.get("tok"); return t && Date.now() < t.e - 60000 ? t.t : null; };
async function login(choose) {
  await loadGis();
  return new Promise((ok, ko) => {
    google.accounts.oauth2.initTokenClient({
      client_id: CFG.CLIENT_ID, scope: "https://www.googleapis.com/auth/drive.readonly",
      callback: r => { if (r.error) return ko(new Error(r.error)); store.set("tok", { t: r.access_token, e: Date.now() + r.expires_in * 1000 }); store.set("ok", 1); ok(r.access_token); },
      error_callback: e => ko(new Error(e.type || "accesso negato")),
      // con l'account già noto Google salta la scelta: la finestra si apre e si chiude da sola
      ...(!choose && store.get("hint") ? { login_hint: store.get("hint") } : {})
    }).requestAccessToken({ prompt: choose ? "select_account" : store.get("ok") ? "" : "consent" });
  });
}
async function api(token, path) {
  const r = await fetch("https://www.googleapis.com/drive/v3/files" + path, { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
  if (r.status === 401) { store.set("tok", null); throw new Error("Accesso Google scaduto: tocca Aggiorna"); }
  if (!r.ok) throw new Error("Drive " + r.status);
  return r.json();
}
const find = async (token, q) => (await api(token, `?q=${encodeURIComponent(q + " and trashed=false")}&orderBy=modifiedTime desc&fields=files(id,modifiedTime)`)).files;
async function fetchData(token) {
  const dir = await find(token, `name='${CFG.FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder'`);
  if (!dir.length) throw new Error(`Cartella ${CFG.FOLDER_NAME} non trovata su questo account Google`);
  const f = await find(token, `name='${CFG.FILE_NAME}' and '${dir[0].id}' in parents`);
  if (!f.length) throw new Error("Il minipc non ha ancora inviato dati");
  if (data && store.get("mod") === f[0].modifiedTime) return data;
  const d = await api(token, `/${f[0].id}?alt=media`);
  store.set("mod", f[0].modifiedTime);
  return d;
}
// ricorda quale account ha dato i dati, per i rinnovi successivi
async function saveHint(token) {
  try {
    const r = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", { headers: { Authorization: "Bearer " + token } });
    if (r.ok) store.set("hint", (await r.json()).user.emailAddress);
  } catch (e) { }
}
// user=true: chiamata da un tocco, può aprire la finestra di Google
async function refresh(user) {
  if (busy) return; busy = true;
  try {
    let token = validToken();
    if (!token) { if (!user) { note("Accesso Google scaduto: tocca Aggiorna per i dati nuovi."); return; } token = await login(); }
    data = await fetchData(token); store.set("data", data); note(""); render();
    if (!store.get("hint")) await saveHint(token);
  } catch (e) { note(e.message); } finally { busy = false; }
}
// scelta di un altro account Google: i dati del precedente vengono tolti dal telefono
async function switchAccount() {
  if (busy) return; busy = true;
  try {
    const token = await login(true);
    data = null; view.broker = null; store.set("data", null); store.set("mod", null); store.set("hint", null);
    await saveHint(token);
    $("main").innerHTML = ""; $("stamp").textContent = "Lettura dei dati…";
    data = await fetchData(token); store.set("data", data); note(""); render();
  } catch (e) { note(e.message); if (!data) $("stamp").textContent = "Nessun dato da mostrare."; } finally { busy = false; }
}
function note(t) { $("msg").textContent = t; $("msg").hidden = !t; }

// ---------- ordine dei conti (scelto trascinando, salvato sul telefono)
const ordered = () => {
  const o = store.get("order") || [], pos = i => { const n = o.indexOf(data.brokers[i].name); return n < 0 ? o.length + i : n; };
  return data.brokers.map((_, i) => i).sort((a, b) => pos(a) - pos(b));
};
let drag = null;
document.addEventListener("pointerdown", e => {
  const g = e.target.closest(".grip"); if (!g || drag || e.button > 0) return;
  e.preventDefault();
  const card = g.closest(".card");
  drag = { card, id: e.pointerId, y: e.clientY + scrollY };
  card.classList.add("drag");
});
document.addEventListener("pointermove", e => {
  if (!drag || e.pointerId !== drag.id) return;
  const c = drag.card, shift = () => e.clientY + scrollY - drag.y;
  c.style.transform = `translateY(${shift()}px)`;
  // scambio con la vicina quando il dito ne supera la metà (la scheda non cambia posto sotto il dito)
  const swap = (other, before) => { const top = c.offsetTop; before ? other.before(c) : other.after(c); drag.y += c.offsetTop - top; c.style.transform = `translateY(${shift()}px)`; };
  const prev = c.previousElementSibling, next = c.nextElementSibling, mid = el => el.getBoundingClientRect().top + el.offsetHeight / 2;
  if (prev && e.clientY < mid(prev)) swap(prev, true);
  else if (next && e.clientY > mid(next)) swap(next, false);
  if (e.clientY < 60) scrollBy(0, -12); else if (e.clientY > innerHeight - 60) scrollBy(0, 12);
});
function drop(e) {
  if (!drag || e.pointerId !== drag.id) return;
  drag.card.classList.remove("drag"); drag.card.style.transform = ""; drag = null;
  store.set("order", [...document.querySelectorAll("#main [data-b]")].map(el => data.brokers[+el.dataset.b].name));
  render();
}
document.addEventListener("pointerup", drop);
document.addEventListener("pointercancel", drop);

// ---------- andamento del floating P/L di una posizione aperta
function plChart(h) {
  if (!h || h.length < 2) return `<div class="dim">Storico non ancora disponibile.</div>`;
  const x0 = h[0][0], dx = h.at(-1)[0] - x0 || 1, ys = h.map(p => p[1]);
  const min = Math.min(...ys), max = Math.max(...ys), lo = Math.min(min, 0), dy = (Math.max(max, 0) - lo) || 1;
  const Y = v => (96 - 92 * (v - lo) / dy).toFixed(1);
  const d = h.map((p, i) => `${i ? "L" : "M"}${(300 * (p[0] - x0) / dx).toFixed(1)},${Y(p[1])}`).join("");
  const at = s => hhmm(new Date(s * 1000).toISOString());
  return `<svg viewBox="0 0 300 100" preserveAspectRatio="none">
  <line x1="0" x2="300" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--dim)" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>
  <path d="${d}" fill="none" stroke="var(--up)" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
  <div class="row dim"><span>${at(x0)}</span><span>${at(h.at(-1)[0])}</span></div>
  <div class="row dim"><span>minimo ${signed(min)}</span><span>massimo ${signed(max)}</span></div>`;
}
const posRow = p => `<div class="item tap" data-pos="${p.ticket}">
  <div class="row"><span>${esc(p.symbol)} ${esc(p.deal_type)} ${p.volume} <span class="dim">${view.pos === p.ticket ? "▾" : "▸"}</span></span><b>${signed(p.profit)}</b></div>
  <div class="row dim"><span>${eaName(p)}</span><span>rischio ${p.risk_eur === "" || p.risk_eur == null ? "—" : money(p.risk_eur)}</span></div>
  ${view.pos === p.ticket ? plChart(p.hist) : ""}</div>`;

const closedRow = c => `<div class="item ${c.ticket ? "tap" : ""}" ${c.ticket ? `data-pos="${c.ticket}"` : ""}>
  <div class="row"><span>${esc(c.symbol)} ${esc(c.deal_type)} ${c.volume} <span class="dim">${c.ticket ? (view.pos === c.ticket ? "▾" : "▸") : ""}</span></span><b>${signed(c.profit)}</b></div>
  <div class="row dim"><span>${eaName(c)}</span><span>${esc(c.close_ts.slice(5, 16))}${c.duration ? " · " + esc(c.duration) : ""}</span></div>
  ${c.ticket && view.pos === c.ticket ? plChart(c.hist) : ""}</div>`;

// ---------- schermate
const ago = iso => { const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); return m < 1 ? "adesso" : m < 60 ? m + " min fa" : m < 2880 ? Math.round(m / 60) + " ore fa" : Math.round(m / 1440) + " giorni fa"; };
const hhmm = iso => iso ? new Date(iso).toLocaleString("it-IT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
// dato del conto più vecchio di due giri di raccolta (+ margine)
const old = b => !b.ts || Date.parse(data.generated) - Date.parse(b.ts) > (2 * data.poll_seconds + 120) * 1000;
function chart(points) {
  if (!points || points.length < 2) return `<div class="dim">Grafico: dati insufficienti</div>`;
  const xs = points.map(p => Date.parse(p[0])), ys = points.map(p => p[1]);
  const x0 = xs[0], dx = xs.at(-1) - x0 || 1, lo = Math.min(...ys), hi = Math.max(...ys), dy = hi - lo || 1;
  const d = points.map((p, i) => `${i ? "L" : "M"}${(300 * (xs[i] - x0) / dx).toFixed(1)},${(96 - 90 * (p[1] - lo) / dy).toFixed(1)}`).join("");
  return `<svg viewBox="0 0 300 100" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="var(--acc)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
  <div class="row dim"><span>${hhmm(points[0][0])}</span><span>min ${money(lo)} · max ${money(hi)}</span><span>${hhmm(points.at(-1)[0])}</span></div>`;
}
const summary = (b, i, open) => `<div class="card" ${open ? `data-b="${i}"` : ""}>
  <div class="row">${open ? `<span class="grip" title="Trascina per spostare">⠿</span>` : ""}<span class="name">${esc(b.name)}</span><span class="${old(b) ? "warn" : "dim"}">letto ${hhmm(b.ts)}</span></div>
  <div class="row"><span class="big">${money(b.equity)}</span><span>${signed(b.floating ?? 0)}</span></div>
  <div class="grid"><div><span class="dim">Saldo</span><b>${money(b.balance)}</b></div>
  <div><span class="dim">Posizioni</span><b>${b.n_positions ?? "—"}</b></div>
  <div><span class="dim">Rischio €</span><b>${money(b.risk)}</b></div>
  <div><span class="dim">Oggi</span><b>${signed(b.periods.oggi.pl)}</b></div>
  <div><span class="dim">Settimana</span><b>${signed(b.periods.settimana.pl)}</b></div>
  <div><span class="dim">Mese</span><b>${signed(b.periods.mese.pl)}</b></div></div>
  ${b.no_risk ? `<div class="warn">${b.no_risk} posizioni senza rischio calcolabile (non incluse)</div>` : ""}
  ${b.error ? `<div class="warn">Errore: ${esc(b.error)}</div>` : ""}</div>`;
const tabs = (key, list) => `<div class="tabs">${list.map(([v, l]) => `<button data-${key}="${v}" class="${view[key] === v ? "on" : ""}">${l}</button>`).join("")}</div>`;
const item = (l, r, sub, sub2 = "") => `<div class="item"><div class="row"><span>${l}</span><b>${r}</b></div><div class="row dim"><span>${sub}</span><span>${sub2}</span></div></div>`;
const list = a => `<div class="card">${a.length ? a.join("") : `<div class="dim">Niente da mostrare.</div>`}</div>`;
const eaName = r => esc(r.ea || "magic " + r.magic);
function detail(b) {
  let h = `<div class="tabs"><button data-back="1">‹ Conti</button></div>` + summary(b) +
    tabs("tab", [["pos", "Aperte"], ["chiusi", "Chiuse"], ["ea", "Per EA"], ["simboli", "Per simbolo"], ["graf", "Grafico"]]);
  if (view.tab === "pos") h += list(b.positions.map(posRow));
  if (view.tab === "chiusi") h += list(b.closed.map(closedRow));
  if (view.tab === "ea" || view.tab === "simboli") {
    const p = b.periods[view.period];
    h += tabs("period", [["oggi", "Oggi"], ["settimana", "Settimana"], ["mese", "Mese"], ["tutto", "Tutto"]]) +
      `<div class="card row"><span>${p.n} chiusure · ${p.win}% positive</span><b>${signed(p.pl)}</b></div>` +
      list(p[view.tab].map(g => item(esc(g.name), signed(g.pl), `${g.n} chiusure`, `${g.win}% positive`)));
  }
  if (view.tab === "graf") h += `<h2>Equity, ultime 48 ore</h2><div class="card">${chart(b.equity_hist.d2)}</div><h2>Equity, ultimi 180 giorni</h2><div class="card">${chart(b.equity_hist.d180)}</div>`;
  return h;
}
function render() {
  if (!data || drag) return;   // niente ridisegno mentre si trascina
  const minutes = (Date.now() - Date.parse(data.generated)) / 60000, stale = minutes > 3 * data.export_minutes + 2;
  const col = { attiva: "", pausa: " · raccolta in pausa", ferma: " · RACCOLTA FERMA" }[data.collector];
  $("stamp").innerHTML = `<span class="${stale || data.collector === "ferma" ? "warn" : ""}">Dati di ${ago(data.generated)} (${hhmm(data.generated)})${col}${stale ? " · il minipc non invia da un po'" : ""}</span>`;
  const b = data.brokers.find(x => x.name === view.broker);
  $("main").innerHTML = b ? detail(b) : ordered().map(i => summary(data.brokers[i], i, true)).join("");
}
document.addEventListener("click", e => {
  if (e.target.closest(".grip")) return;
  const t = e.target.closest("[data-b],[data-back],[data-tab],[data-period],[data-pos]"); if (!t) return;
  if (t.dataset.b !== undefined) { view.broker = data.brokers[+t.dataset.b].name; view.tab = "pos"; history.pushState(1, ""); scrollTo(0, 0); }
  else if (t.dataset.back) return history.back();
  else if (t.dataset.tab) view.tab = t.dataset.tab;
  else if (t.dataset.pos) view.pos = view.pos === +t.dataset.pos ? null : +t.dataset.pos;
  else view.period = t.dataset.period;
  render();
});
addEventListener("popstate", () => { view.broker = null; render(); });
$("btn").onclick = () => refresh(true);
$("acc").onclick = switchAccount;
// accesso scaduto: lo rinnova il primo tocco sullo schermo (Google vuole un tocco per aprire la finestra).
// Un solo tentativo per apertura, così se lo chiudi non si ripresenta a ogni tocco.
let renewed = false;
document.addEventListener("click", e => {
  if (renewed || !store.get("ok") || validToken() || e.target.closest("#btn,#acc,.grip")) return;
  renewed = true; refresh(true);
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) { renewed = false; render(); refresh(false); } });
setInterval(() => { if (!document.hidden) { render(); refresh(false); } }, 60000);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
render(); if (store.get("ok")) refresh(false);
loadGis().catch(() => { });   // caricato prima, così il tocco apre subito la finestra di accesso
