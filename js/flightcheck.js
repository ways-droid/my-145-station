"use strict";
/* ======================= FLIGHT CHECK (dashboard widget) =======================
   Type a registration (full, or short: "CAZ" = 9H-CAZ) → where the aircraft is now and its current / last / next flight,
   merged on the server (api fr24/check) from Flightradar24, ADS-B Exchange and AeroDataBox. Keys never reach the browser.
   Times are shown in station local time (LT); the UTC time and the source of every value are in the tooltip and the small tag. */
const FC = { q: "", busy: false, data: null, err: "", choose: null };
const FC_SRC = { FR24: "FR24", ADSBx: "ADSBx", AeroDataBox: "ADB" };
const fcTag = s => s ? `<span class="fc-src" title="Source: ${esc(s)}">${esc(FC_SRC[s] || s)}</span>` : "";
const fcDay = ms => { try { return new Date(ms).toLocaleDateString("en-CA", stTzOpt()); } catch { return ""; } };
function fcTime(t) {
  if (!t || !t.utc) return `<span class="muted">—</span>`;
  const ms = Date.parse(t.utc), other = fcDay(ms) !== fcDay(Date.now());
  const s = fmtLT(ms, Object.assign({ hour: "2-digit", minute: "2-digit" }, other ? { day: "2-digit", month: "short" } : {}));
  return `<span class="mono" title="${esc(t.utc.slice(0, 16).replace("T", " "))}Z · ${esc(t.src || "")}">${esc(s)}</span>${fcTag(t.src)}`;
}
function fcLeg(label, l) {
  if (!l) return `<div class="fc-leg"><div class="fc-lh"><b>${esc(label)}</b> <span class="muted small">none known</span></div></div>`;
  const row = (k, s) => { const x = l[s] || {};
    return `<tr><th>${k}</th><td>${fcTime(x.sched)}</td><td>${fcTime(x.est)}</td><td>${fcTime(x.act)}</td><td class="small">${[x.terminal ? "T" + esc(x.terminal) : "", x.gate ? "Gate " + esc(x.gate) : ""].filter(Boolean).join(" · ")}${x.delay ? ` <span class="chip sm ${x.delay[0] === "-" ? "good" : "warn"}">${esc(x.delay)}</span>` : ""}</td></tr>`; };
  return `<div class="fc-leg"><div class="fc-lh"><b>${esc(label)}</b> <span class="mono">${esc(l.flight || "?")}</span> <b class="mono">${esc(l.from || "?")} → ${esc(l.to || "?")}</b>${l.status ? ` <span class="chip sm">${esc(l.status)}</span>` : ""}<span class="muted small"> · ${(l.src || []).map(fcTag).join("")}</span></div>
    <table class="fc-t"><thead><tr><th></th><th>Scheduled</th><th>Estimated</th><th>Actual</th><th></th></tr></thead><tbody>${row("Dep", "dep")}${row("Arr", "arr")}</tbody></table></div>`;
}
/* "Actual Status" banner: in flight FROM → TO, taxiing in XXX, in XXX stand N (stand typed in the shift, only at the station) */
function fcStand(reg) {
  const k = r => String(r || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const v = (S.shiftItems || []).filter(x => x.kind === "visit" && x.stand && k(x.reg) === k(reg)).sort((a, b) => String(b.ho || "").localeCompare(String(a.ho || "")))[0];
  return v ? String(v.stand) : "";
}
function fcStatus(d) {
  const s = d.status || { kind: "unknown" }, ap = x => `<b class="mono">${esc(x || "?")}</b>`;
  let t;
  if (s.kind === "air") t = `In flight ${s.from || s.to ? `${ap(s.from)} → ${ap(s.to)}` : ""}${s.unseen ? ` <span class="fc-as-n">(not seen live: out of radar coverage, e.g. over the ocean)</span>` : ""}`;
  else if (s.kind === "taxi") t = `Taxiing in ${ap(s.airport)}`;
  else if (s.kind === "ground") { const st = s.atStation ? fcStand(d.reg) : ""; t = `In ${ap(s.airport)}${st ? ` stand <b class="mono">${esc(st)}</b>` : ""}${s.assumed ? ` <span class="fc-as-n">(last landed, not seen live)</span>` : ""}`; }
  else t = "Unknown: not seen in the last 72 h";
  return `<div class="fc-as fc-as-${esc(s.kind)}"><span class="fc-as-l">Actual status</span><span>${t}</span></div>`;
}
function fcResult(d) {
  const p = d.position, st = d.station || stationIata();
    const pos = p ? `<div class="fc-pos small">${p.ground ? "On the ground" : `FL${String(Math.round((p.alt_ft || 0) / 100)).padStart(3, "0")} · ${p.speed_kt || 0} kt`}${p.dist_km != null ? ` · ${p.dist_km} km from ${esc(st)}` : ""}${p.callsign ? ` · <span class="mono">${esc(p.callsign)}</span>` : ""}
      · seen ${fcTime({ utc: p.at, src: p.src })}${(p.also || []).length ? ` <span class="muted">also ${p.also.map(fcTag).join("")}</span>` : ""}${p.stale ? ` <span class="chip sm warn">old position</span>` : ""}
      · <a href="https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=7/${p.lat}/${p.lon}" target="_blank" rel="noopener">Map</a></div>`
    : `<div class="fc-pos small muted">No live position (not seen by FR24 or ADS-B Exchange right now).</div>`;
  const f = d.flights || {}, srcs = Object.entries(d.sources || {});
  return `<div class="fc-head"><b class="mono fc-reg">${esc(d.reg)}</b>${d.type ? `<span class="muted small">${esc(d.type)}</span>` : ""}</div>${d.searched ? `<div class="small muted">Flight <b class="mono">${esc(d.searched.flight)}</b> is flown by <b class="mono">${esc(d.reg)}</b> ${fcTag(d.searched.via)}</div>` : ""}${fcStatus(d)}${pos}
    ${f.current ? fcLeg("Now", f.current) : ""}${fcLeg("Last", f.last)}${fcLeg("Next", f.next)}
    <div class="fc-foot small muted">${srcs.map(([k, v]) => `${esc(k)} <span class="${v === "ok" ? "txt-good" : v === "error" ? "txt-warn" : "muted"}">${v === "ok" ? "✓" : v === "off" ? "not set" : "error"}</span>`).join(" · ")} · checked ${fcTime({ utc: d.checked_at })}
      · <a href="https://www.flightradar24.com/data/aircraft/${encodeURIComponent(String(d.reg).toLowerCase())}" target="_blank" rel="noopener">FR24 page</a></div>
    ${(d.errors || []).length ? `<div class="banner warn small">${d.errors.map(e => esc(tr(e))).join("<br>")}</div>` : ""}`;
}
WIDGETS.flight_check = { h: 10, t: "Flight Check", ic: "📡", c: "blue", size: "m", d: "Type a registration (CAZ = 9H-CAZ) or a flight number: where the aircraft is now, its current, last and next flight. Flightradar24, ADS-B Exchange and AeroDataBox together.",
  r() {
    const regs = (S.aircraft || []).filter(a => a.active !== false && a.reg).map(a => a.reg);
    return `<div class="fc"><div class="fc-bar"><input id="fc-q" class="mono" list="fc-regs" placeholder="9H-CAZ, CAZ or 5C770" value="${esc(FC.q)}" autocomplete="off" aria-label="Registration or flight number"><datalist id="fc-regs">${regs.map(r => `<option value="${esc(r)}">`).join("")}</datalist>
      <button class="btn sm primary" data-a="fc-go" ${FC.busy ? "disabled" : ""}>${FC.busy ? "Checking…" : "Check"}</button>${FC.data && !FC.busy ? `<button class="btn sm" data-a="fc-go" data-q="${esc(FC.data.reg)}" title="Refresh">↻</button>` : ""}</div>
      ${FC.err ? `<div class="banner bad small">${esc(tr(FC.err))}</div>` : ""}
      ${FC.choose ? `<div class="small">Which one? ${FC.choose.map(r => `<button class="btn sm" data-a="fc-go" data-q="${esc(r)}">${esc(r)}</button>`).join(" ")}</div>` : ""}
      ${FC.data ? fcResult(FC.data) : !FC.err && !FC.choose ? wEmpty("Type a registration or a flight number to see where the aircraft is.") : ""}</div>`;
  } };
async function fcRun(q) {
  q = String(q || "").trim().toUpperCase(); if (!q || FC.busy) return;
  Object.assign(FC, { q, busy: true, err: "", choose: null }); render(true);
  try { const r = await API.call("POST", "fr24/check", { q, station: stationIata() });
    if (r.choose) { FC.choose = r.choose; FC.data = null; } else { FC.data = r; FC.q = r.reg; } }
  catch (e) { FC.err = e.message || String(e); FC.data = null; }
  FC.busy = false; render(true);
}
ACTIONS["fc-go"] = el => { const i = document.getElementById("fc-q"); fcRun(el.dataset.q || (i && i.value)); };
document.addEventListener("keydown", e => { if (e.key === "Enter" && e.target && e.target.id === "fc-q") { e.preventDefault(); fcRun(e.target.value); } });
