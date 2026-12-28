"use strict";
/* ======================= PARTS STOCK =======================
   Real stock of the station: storage locations (store – rack – shelf – bin), lots, movements, counts, minimum stock, shelf life.
   Every quantity or location change is a movement made by the server (api/stock.php, which also describes the data): this file only shows and asks.
   Parts enter from their signed receiving inspection (js/inspection.js). Lots that expire first are proposed first. */
const ST_KIND = { serviceable: ["Serviceable", "good"], quarantine: ["Quarantine", "warn"], unserviceable: ["Unserviceable", "bad"] };
const ST_COND = { S: ST_KIND.serviceable, Q: ST_KIND.quarantine, U: ST_KIND.unserviceable };
const ST_TX = { receive: ["Received", "good"], opening: ["Opening stock", "info"], move: ["Moved", ""], hold: ["Put on hold", "warn"], release: ["Released", "good"], issue: ["Issued", "violet"], return: ["Returned", "info"], count: ["Count correction", "warn"], direct: ["Straight to aircraft", "violet"] };
const ST_ISSUE = { aircraft: "To an aircraft", shop: "Station use", station: "To another station", supplier: "Back to supplier / repair", scrap: "Scrapped" };
const ST_KEEPERS = ["lead", "foreman", "storekeeper"];   // same as STOCK_KEEPERS in api/stock.php
const stKeeper = () => !readOnly && (isOffice() || ST_KEEPERS.includes(meStaff()?.function));
const stNat = new Intl.Collator("en", { numeric: true }).compare;
const stLoc = id => S.stockLocs.find(l => l.id === id);
const stCode = id => stLoc(id)?.code || "?";
const stLots = () => S.stock.filter(l => l.qty > 0);
const stUsable = l => l.qty > 0 && l.cond === "S" && !(l.expires && l.expires < today());
const stN = n => `${n} lot${n > 1 ? "s" : ""}`;
const stQty = n => String(Math.round((+n || 0) * 1000) / 1000);
const stSum = l => Math.round(l.reduce((a, x) => a + (+x.qty || 0), 0) * 1000) / 1000;
/* earliest expiry first, then the oldest lot */
const stFefo = (a, b) => (a.expires || "9").localeCompare(b.expires || "9") || String(a.at || "").localeCompare(String(b.at || ""));
const stId = l => [l.serial && "S/N " + l.serial, l.batch && "Batch " + l.batch].filter(Boolean).join(" · ");
/* one entry per part number */
function stParts() {
  const by = new Map(), get = (pn, d) => by.get(pn) || (by.set(pn, { pn, desc: d.desc || "", unit: d.unit || "EA", min: 0, lots: [] }), by.get(pn));
  for (const l of stLots()) get(l.pn, l).lots.push(l);
  for (const p of S.stockParts) if (p.min > 0 || by.has(p.pn)) { const x = get(p.pn, p); x.min = +p.min || 0; if (p.desc) x.desc = p.desc; }
  return [...by.values()].map(p => Object.assign(p, { ok: stSum(p.lots.filter(stUsable)), held: stSum(p.lots.filter(l => !stUsable(l))) })).sort((a, b) => stNat(a.pn, b.pn));
}
const stLow = p => p.min > 0 && p.ok < p.min;
/* serviceable lots on the shelf that expire within the warning time */
const stDue = () => stLots().filter(l => l.cond === "S" && dueLevel(l.expires)).sort(stFefo);

/* ---- signed inspections still to put away: the last signed inspection of each part, less what is already stored (as stock_chain in api/stock.php) ---- */
function stToStore() {
  const up = {}, root = d => { let x = d, n = 0; while (x.prevId && n++ < 50) { const p = riGet(x.prevId); if (!p) break; x = p; } return x.id; };
  for (const d of S.inspections) if (d.signs?.inspector && d.cls !== "tool") { const r = root(d), c = up[r]; if (!c || d.signs.inspector.at >= c.signs.inspector.at) up[r] = d; }
  const taken = {}; for (const t of S.stockTx) if (["receive", "direct"].includes(t.type)) { const d = riGet(t.inspId), r = d ? root(d) : t.inspId; taken[r] = (taken[r] || 0) + t.qty; }
  return Object.entries(up).map(([r, d]) => ({ d, left: Math.round(((+d.qty || 0) - (taken[r] || 0)) * 1000) / 1000 })).filter(x => x.left > 0 && x.d.status !== "rejected").sort((a, b) => String(a.d.date).localeCompare(String(b.d.date)));
}
/* on a signed inspection: put away, or where the part is */
function stForInsp(d) {
  if (d.cls === "tool" || !d.signs?.inspector) return "";
  const todo = stToStore().find(x => x.d.id === d.id), lots = stLots().filter(l => l.inspId === d.id);
  if (!todo && !lots.length) return "";
  return `<h3>Parts stock</h3><div class="row-g wrap">${lots.map(stLotBtn).join("")}${todo ? stPutBtns(todo) : ""}</div>`;
}
const stPutBtns = ({ d, left }) => (stKeeper() ? `<button class="btn sm primary" data-a="st-put" data-id="${d.id}">Put in stock (${stQty(left)} ${esc(d.unit || "EA")})</button>${d.status === "accepted" ? `<button class="btn sm" data-a="st-direct" data-id="${d.id}">Straight to aircraft</button>` : ""}` : `<span class="muted small">${stQty(left)} ${esc(d.unit || "EA")} to put in stock</span>`);
const stLotBtn = l => `<button class="btn sm" data-a="st-open" data-pn="${esc(l.pn)}"><span class="mono">${esc(l.no)}</span> ${stQty(l.qty)} ${esc(l.unit)} · <span class="mono">${esc(stCode(l.locId))}</span></button>`;

VIEWS.stock = {
  render() {
    const tab = curTab("stock", "parts"), parts = stParts(), low = parts.filter(stLow), due = stDue(), todo = stToStore(), held = stLots().filter(l => l.cond !== "S"), late = due.filter(l => dueLevel(l.expires) === "expired"), k = stKeeper();
    return head("Parts Stock", "Parts in the station stores: where they are, how many, and until when.",
      k ? `<button class="btn" data-a="st-xls">Excel</button><button class="btn" data-a="st-locs">Add locations</button><button class="btn" data-a="st-opening">Add existing stock</button>` : `<button class="btn" data-a="st-xls">Excel</button>`) +
      `<div class="pipeline"><button class="panel tile c-blue" data-a="st-go" data-tab-to="parts"><div class="lbl">Part numbers</div><div class="val">${parts.filter(p => p.lots.length).length}</div><div class="note">${stN(stLots().length)}</div></button>
        <button class="panel tile c-yellow ${late.length ? "alert" : ""}" data-a="st-go" data-tab-to="parts" data-f="due"><div class="lbl">Expired or expiring</div><div class="val">${due.length}</div><div class="note">${late.length} expired · within ${dueWarn()} days</div></button>
        <button class="panel tile c-red ${low.length ? "alert" : ""}" data-a="st-go" data-tab-to="parts" data-f="low"><div class="lbl">Below minimum</div><div class="val">${low.length}</div></button>
        <button class="panel tile c-grey" data-a="st-go" data-tab-to="parts" data-f="held"><div class="lbl">On hold</div><div class="val">${held.length}</div><div class="note">Quarantine or unserviceable</div></button></div>` +
      tabs("stock", [["parts", "Parts", parts.length, low.length > 0 || late.length > 0], ["todo", "To put away", todo.length], ["locs", "Locations", S.stockLocs.filter(l => l.active !== false).length], ["tx", "Movements"]]) + ({ parts: stPartsTab, todo: stTodoTab, locs: stLocsTab, tx: stTxTab })[tab]();
  }
};
ACTIONS["st-go"] = el => { UI.tab.stock = el.dataset.tabTo; UI.filter = el.dataset.f || "tous"; UI.q = ""; render(true); };
function stPartsTab() {
  const q = UI.q.toLowerCase(), f = UI.filter, all = stParts();
  const hit = p => !q || [p.pn, p.desc, ...p.lots.flatMap(l => [l.no, l.serial, l.batch, l.certNo, l.owner, l.inspNo, l.amosRef, stCode(l.locId)])].join(" ").toLowerCase().includes(q);
  const is = { tous: () => true, low: stLow, due: p => p.lots.some(l => l.cond === "S" && dueLevel(l.expires)), held: p => p.lots.some(l => l.cond !== "S") };
  const rows = all.filter(p => (is[f] || is.tous)(p) && hit(p)), first = p => p.lots.filter(l => l.cond === "S" && l.expires).sort(stFefo)[0];
  if (f === "due") rows.sort((a, b) => stFefo(first(a), first(b)));
  return `<div class="panel">${searchBar("P/N, description, S/N, batch, location, lot No…", [["tous", "All"], ["due", "Expiring", all.some(is.due)], ["low", "Below minimum", all.some(stLow)], ["held", "On hold"]])}
    <div class="tablewrap"><table><thead><tr><th>Part</th><th class="r">Usable</th><th>Where</th><th>First expiry</th></tr></thead><tbody>${rows.map(p => { const e = first(p); return `<tr class="click" data-a="st-open" data-pn="${esc(p.pn)}">
      <td><b class="mono">${esc(p.pn)}</b><div class="small">${esc(p.desc)}</div></td>
      <td class="r num"><b class="${stLow(p) ? "txt-warn" : ""}">${stQty(p.ok)}</b> ${esc(p.unit)}${p.min ? `<div class="small ${stLow(p) ? "txt-warn" : "muted"}">min ${stQty(p.min)}</div>` : ""}${p.held ? `<div class="small muted">+ ${stQty(p.held)} not usable</div>` : ""}</td>
      <td><div class="row-g wrap">${p.lots.slice().sort((a, b) => stNat(stCode(a.locId), stCode(b.locId))).slice(0, 6).map(l => `<span class="chip sm ${l.cond === "S" ? "" : ST_COND[l.cond][1]}"><span class="mono">${esc(stCode(l.locId))}</span> · ${stQty(l.qty)}</span>`).join("") || `<span class="muted small">None left</span>`}${p.lots.length > 6 ? `<span class="muted small">+ ${p.lots.length - 6}</span>` : ""}</div></td>
      <td>${e ? shelfChip(e.expires) : `<span class="muted">—</span>`}</td></tr>`; }).join("")}</tbody></table>
    ${rows.length ? "" : `<div class="empty">${all.length ? "No part matches." : S.stockLocs.length ? "The stock is empty. Parts come in from their signed receiving inspection, or with “Add existing stock”." : "Start with “Add locations”: the stores, racks, shelves and bins of the station."}</div>`}</div></div>`;
}
function stTodoTab() {
  const l = stToStore();
  return `<div class="panel"><div class="tablewrap"><table><thead><tr><th>Inspection</th><th>Part</th><th class="r">To store</th><th></th></tr></thead><tbody>${l.map(x => `<tr><td><button class="linkbtn mono" data-a="ri-open" data-id="${x.d.id}">${esc(x.d.no)}</button> ${riChip(x.d)}<div class="small muted">${fmtDate(x.d.date)}</div></td>
    <td><b class="mono">${esc(x.d.pn)}</b><div class="small">${esc(x.d.desc || "")}</div><div class="small muted mono">${esc(stId(x.d))}</div></td><td class="r num">${stQty(x.left)} ${esc(x.d.unit || "EA")}</td><td class="r"><div class="row-g wrap st-end">${stPutBtns(x)}</div></td></tr>`).join("")}</tbody></table>
    ${l.length ? "" : `<div class="empty">Every inspected part is put away.</div>`}</div></div>`;
}
/* rack map: one block per store and rack, one line per shelf, one button per bin */
function stLocsTab() {
  const n = {}; for (const l of stLots()) (n[l.locId] ||= []).push(l);
  const locs = S.stockLocs.slice().sort((a, b) => stNat(a.code, b.code)), on = locs.filter(l => l.active !== false), off = locs.filter(l => l.active === false), by = (l, k) => l.reduce((m, x) => ((m[x[k] || ""] ||= []).push(x), m), {});
  const cell = l => { const c = n[l.id] || [], bad = c.some(x => x.cond === "S" && dueLevel(x.expires) === "expired"); return `<button class="st-bin k-${l.kind} ${c.length ? "full" : ""} ${bad ? "late" : ""}" data-a="st-loc" data-id="${l.id}" title="${esc(l.code + " · " + ST_KIND[l.kind][0] + (l.name ? " · " + l.name : ""))}"><b class="mono">${esc(l.bin || l.shelf || l.rack || l.store)}</b><span>${c.length ? stN(c.length) : "empty"}</span></button>`; };
  return `<div class="stack">${Object.entries(by(on, "store")).map(([s, sl]) => `<section class="panel pad"><h2 class="mono">${esc(s)}</h2><div class="st-racks">${Object.entries(by(sl, "rack")).map(([r, rl]) => `<div class="st-rack">${r ? `<h3>Rack ${esc(r)}</h3>` : ""}${Object.entries(by(rl, "shelf")).sort((a, b) => stNat(a[0], b[0])).map(([h, hl]) => `<div class="st-shelf"><span class="small muted">${h ? "Shelf " + esc(h) : ""}</span><div class="row-g wrap">${hl.map(cell).join("")}</div></div>`).join("")}</div>`).join("")}</div></section>`).join("")
    || `<div class="panel empty">No location yet. Use “Add locations” to create the stores, racks, shelves and bins.</div>`}
    ${on.length ? `<div class="legend small">${Object.entries(ST_KIND).map(([k, v]) => `<span><i class="st-key k-${k}"></i>${v[0]}</span>`).join("")}</div>` : ""}
    ${off.length ? `<div class="small muted">Closed: ${off.map(l => `<button class="linkbtn mono" data-a="st-loc" data-id="${l.id}">${esc(l.code)}</button>`).join(", ")}</div>` : ""}</div>`;
}
const stTxTo = t => [t.from, t.to || t.reg || t.dest].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(" → ");
const stTxRow = (t, pn) => `<tr><td class="num">${fmtDT(t.at)}<div class="small muted">${esc(t.by || "")}${t.ai ? " · via Huginn" : ""}</div></td><td><span class="chip sm ${ST_TX[t.type]?.[1] || ""}">${ST_TX[t.type]?.[0] || esc(t.type)}</span>${t.kind ? `<div class="small muted">${esc(ST_ISSUE[t.kind] || "")}</div>` : ""}</td>
  ${pn ? `<td><button class="linkbtn mono" data-a="st-open" data-pn="${esc(t.pn)}">${esc(t.pn)}</button><div class="small">${esc(t.desc || "")}</div></td>` : ""}<td class="mono small">${esc(t.no || t.inspNo || "")}<div class="muted">${esc(stId(t))}</div></td>
  <td class="r num">${t.delta > 0 ? "+" : t.delta < 0 ? "−" : ""}${stQty(t.qty)} ${esc(t.unit || "")}${t.back ? `<div class="small muted">${stQty(t.back)} returned</div>` : ""}</td>
  <td class="small"><span class="mono">${esc(stTxTo(t))}</span>${t.reg && t.to ? `<div class="mono">${esc(t.reg)}</div>` : ""}${t.ref ? `<div>${esc(t.ref)}</div>` : ""}${t.reason ? `<div class="muted">${esc(t.reason)}</div>` : ""}${t.moveId ? `<div><button class="linkbtn" data-a="pm-open" data-id="${esc(t.moveId)}">Parts transfer</button></div>` : ""}</td>
  <td class="r">${t.type === "issue" && t.kind !== "scrap" && t.qty > (t.back || 0) && !readOnly ? `<button class="btn sm" data-a="st-back" data-id="${t.id}">Return</button>` : ""}</td></tr>`;
const stTxSort = (a, b) => String(b.at).localeCompare(String(a.at)) || String(b.id).localeCompare(String(a.id));
function stTxTab() {
  const q = UI.q.toLowerCase(), f = UI.filter, all = S.stockTx.filter(t => (f === "tous" || (f === "in" ? t.delta > 0 : f === "out" ? t.delta < 0 || t.type === "direct" : t.delta === 0 && t.type !== "direct")) && (!q || [t.pn, t.desc, t.no, t.serial, t.batch, t.reg, t.ref, t.dest, t.from, t.to, t.by, t.inspNo, t.reason].join(" ").toLowerCase().includes(q))).sort(stTxSort), rows = all.slice(0, 200);
  return `<div class="panel">${searchBar("P/N, lot, S/N, aircraft, location, person…", [["tous", "All"], ["in", "In"], ["out", "Out"], ["mv", "Moved"]])}<div class="tablewrap"><table><thead><tr><th>When</th><th>Movement</th><th>Part</th><th>Lot</th><th class="r">Qty</th><th>Where</th><th></th></tr></thead><tbody>${rows.map(t => stTxRow(t, true)).join("")}</tbody></table>
    ${rows.length ? all.length > 200 ? `<div class="pad small muted">Last 200 of ${all.length}: search to find older movements.</div>` : "" : `<div class="empty">No movement.</div>`}</div></div>`;
}

/* ---- one part number ---- */
ACTIONS["st-open"] = el => stOpen(el.dataset.pn);
function stOpen(pn) {
  const p = stParts().find(x => x.pn === pn) || { pn, desc: S.stockTx.find(t => t.pn === pn)?.desc || "", unit: "EA", min: 0, ok: 0, held: 0, lots: [] }, k = stKeeper(), tx = S.stockTx.filter(t => t.pn === pn).sort(stTxSort);
  const line = l => { const r = l.inspId && S.inspections.length ? riGet(l.inspId) : null; return `<div class="st-lot k-${l.cond}"><div><div class="row-g wrap"><b class="mono st-code">${esc(stCode(l.locId))}</b><b class="num">${stQty(l.qty)} ${esc(l.unit)}</b>${l.cond === "S" ? "" : `<span class="chip sm ${ST_COND[l.cond][1]}">${ST_COND[l.cond][0]}</span>`}${l.expires ? shelfChip(l.expires) : ""}</div>
      <div class="small mono">${esc([l.no, stId(l)].filter(Boolean).join(" · "))}</div>
      <div class="small muted">${esc([l.cert, l.certNo].filter(Boolean).join(" "))}${r ? ` · <button class="linkbtn mono" data-a="ri-open" data-id="${r.id}">${esc(r.no)}</button>` : l.opening ? " · Opening stock, not inspected here" : ""}${l.owner ? " · Owner: " + esc(l.owner) : ""}${l.countedAt ? " · Counted " + fmtDate(l.countedAt.slice(0, 10)) : ""}</div>
      ${l.holdReason && l.cond !== "S" ? `<div class="small txt-warn">${esc(l.holdReason)}</div>` : ""}${l.notes ? `<div class="small">${esc(l.notes)}</div>` : ""}${(l.files || []).length ? `<div class="row-g wrap">${riFiles(l.files)}</div>` : ""}</div>
      <div class="row-g wrap st-end">${!readOnly && (stUsable(l) || k) ? `<button class="btn sm ${stUsable(l) ? "primary" : ""}" data-a="st-issue" data-id="${l.id}">Issue</button>` : ""}${k ? `<button class="btn sm" data-a="st-move" data-id="${l.id}">Move</button><button class="btn sm" data-a="st-note" data-id="${l.id}">Note</button>` : ""}</div></div>`; };
  modal(`${mHead(`<span class="mono">${esc(p.pn)}</span> ${esc(p.desc)}`)}<div class="body">
    <div class="row-g wrap"><span class="chip ${stLow(p) ? "bad" : "good"}">${stQty(p.ok)} ${esc(p.unit)} usable</span>${p.held ? `<span class="chip warn">${stQty(p.held)} not usable</span>` : ""}${p.min ? `<span class="chip">Minimum ${stQty(p.min)}</span>` : ""}${k ? `<button class="btn sm" data-a="st-min" data-pn="${esc(p.pn)}">${p.min ? "Change minimum" : "Set a minimum"}</button>` : ""}</div>
    <h3>In stock</h3>${p.lots.sort((a, b) => (b.cond === "S") - (a.cond === "S") || stFefo(a, b)).map(line).join("") || `<div class="muted">None left.</div>`}
    <h3>Movements</h3>${tx.length ? `<div class="tablewrap"><table class="small"><tbody>${tx.slice(0, 40).map(t => stTxRow(t)).join("")}</tbody></table></div>` : `<div class="muted">No movement.</div>`}</div><footer><button class="btn" data-close>Close</button></footer>`, "lg");
}

/* ---- forms: everything goes through one server call; the same operation number is kept if the person tries again ---- */
function stForm(title, body, label, act, collect, done, size) {
  const op = "w" + uid() + Date.now().toString(36);
  const m = modal(`${mHead(title)}<form class="st-form"><div class="body stack-s">${body}<div class="err" role="alert"></div></div><footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${label}</button></footer></form>`, size || "");
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault(); const b = m.querySelector("footer .primary"), err = m.querySelector(".err"), data = collect(m); if (!data) return;
    if (!API) { err.textContent = "Stock needs the server version of the tool."; return; }
    b.disabled = true; err.textContent = ""; let r;
    try { r = await API.call("POST", "stock/" + act, Object.assign({ op }, data)); } catch (x) { err.textContent = tr(x.message) || "No connection: nothing was recorded."; b.disabled = false; return; }
    try { await API.refresh(); } catch { }
    closeModal(); done(r);
  };
  return m;
}
/* location list: right kind first, places that already hold this P/N at the top */
function stLocField(id, kinds, pn, cur) {
  const l = S.stockLocs.filter(x => x.active !== false && kinds.includes(x.kind) && x.id !== cur), here = new Set(stLots().filter(x => x.pn === pn).map(x => x.locId)), cnt = {}; for (const x of stLots()) cnt[x.locId] = (cnt[x.locId] || 0) + 1;
  l.sort((a, b) => here.has(b.id) - here.has(a.id) || kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || stNat(a.code, b.code));
  return `<label class="f">Location *<select id="${id}" required><option value="">Choose…</option>${l.map(x => `<option value="${x.id}">${esc(x.code)}${x.name ? " · " + esc(x.name) : ""}${x.kind === "serviceable" ? "" : " · " + ST_KIND[x.kind][0]}${here.has(x.id) ? " · same P/N here" : cnt[x.id] ? "" : " · empty"}</option>`).join("")}</select></label>${l.length ? "" : `<div class="hint">No ${kinds.map(k => ST_KIND[k][0].toLowerCase()).join(" or ")} location yet: create one with “Add locations”.</div>`}`;
}
const stWhat = l => `<div><b class="mono">${esc(l.pn)}</b> ${esc(l.desc || "")}<div class="small muted mono">${esc([l.no, stId(l), l.locId && stCode(l.locId)].filter(Boolean).join(" · "))}</div></div>`;
const stQtyField = (max, unit) => field("sk-qty", `Quantity (${stQty(max)} ${esc(unit || "EA")} available)`, stQty(max), { type: "number", step: "0.001", min: 0, required: true });
const stReason = (l = "Reason", req) => field("sk-why", l, "", { required: req });
const stRegField = v => `<label class="f">Aircraft *<input id="sk-reg" class="mono" list="sk-regs" value="${esc(v || "")}" required></label><datalist id="sk-regs">${S.aircraft.map(a => `<option value="${esc(a.reg || "")}">`).join("")}</datalist>`;

ACTIONS["st-put"] = el => { const x = stToStore().find(y => y.d.id === el.dataset.id); if (!x) { toast("Already put away"); return; } const d = x.d, late = dueLevel(d.expires) === "expired";
  stForm("Put in stock", stWhat(d) + `<div class="fields">${stLocField("sk-loc", d.status === "quarantine" || late ? ["quarantine"] : ["serviceable", "quarantine"], d.pn)}${stQtyField(x.left, d.unit)}</div>${d.location ? `<div class="hint">Location written on the inspection: ${esc(d.location)}</div>` : ""}`,
    "Put in stock", "receive", () => ({ inspId: d.id, locId: val("sk-loc"), qty: +val("sk-qty") }), r => { toast(`In stock: lot ${r.no || ""}`); stOpen(d.pn); }); };
ACTIONS["st-direct"] = el => { const x = stToStore().find(y => y.d.id === el.dataset.id); if (!x) return; const d = x.d;
  stForm("Straight to aircraft", stWhat(d) + `<div class="hint">For a part fitted right after its inspection. It is written in the movements without going through a location.</div><div class="fields">${stRegField(d.reg)}${stQtyField(x.left, d.unit)}</div>`,
    "Record", "direct", () => ({ inspId: d.id, reg: val("sk-reg"), qty: +val("sk-qty") }), () => toast("Recorded")); };
ACTIONS["st-opening"] = () => {
  const files = [];
  const m = stForm("Add existing stock", `<div class="hint">Only for parts that were in the store before this tool. New deliveries go through Receiving Inspection.</div><div class="fields">
    ${field("sk-pn", "Part number (P/N)", "", { cls: "mono", required: true })}${field("sk-desc", "Description", "", { required: true })}${field("sk-sn", "Serial number (S/N)", "", { cls: "mono" })}${field("sk-batch", "Batch / lot", "", { cls: "mono" })}
    ${field("sk-qty", "Quantity", 1, { type: "number", step: "0.001", min: 0, required: true })}${field("sk-unit", "Unit", "EA")}${field("sk-exp", "Expiry date (shelf life)", "", { type: "date" })}${stLocField("sk-loc", ["serviceable", "quarantine", "unserviceable"], "")}
    ${field("sk-cert", "Certificate", "", { type: "select", options: [["", "None: goes to quarantine"], ...RI_CERT.map(x => [x, x])] })}${field("sk-certno", "Certificate No.", "", { cls: "mono" })}${field("sk-sup", "Supplier", "")}${field("sk-amos", "AMOS ref.", "", { cls: "mono" })}${field("sk-owner", "Owner (if it belongs to a customer)", "")}
    ${field("sk-notes", "Notes", "", { type: "textarea", wide: true })}</div><div class="row-g wrap"><span class="sk-files row-g wrap"></span>${assets ? `<label class="btn sm">+ Certificate / photo<input type="file" id="sk-file" accept="image/*,application/pdf" multiple hidden></label>` : ""}</div>`,
    "Add to stock", "opening", () => ({ pn: val("sk-pn"), desc: val("sk-desc"), serial: val("sk-sn"), batch: val("sk-batch"), qty: +val("sk-qty"), unit: val("sk-unit"), expires: val("sk-exp"), locId: val("sk-loc"), cert: val("sk-cert"), certNo: val("sk-certno"), supplier: val("sk-sup"), amosRef: val("sk-amos"), owner: val("sk-owner"), notes: val("sk-notes"), files }),
    r => { toast(`In stock: lot ${r.no || ""}`); render(true); }, "lg");
  m.querySelector("#sk-pn").addEventListener("change", () => { const pn = val("sk-pn").toUpperCase(), d = m.querySelector("#sk-desc"), x = S.stock.find(l => l.pn === pn); if (x && !d.value) { d.value = x.desc || ""; m.querySelector("#sk-unit").value = x.unit || "EA"; } });
  m.querySelector("#sk-file")?.addEventListener("change", async e => { const fs = [...e.target.files]; e.target.value = ""; toast("Uploading…");
    for (const f of fs) { try { const r = await assets.upload(f, f.type ? undefined : { type: "application/pdf" }); files.push({ id: r.id, name: f.name, mime: f.type || "" }); } catch (x) { toast(x.code === "too_large" ? "File too large." : "Upload impossible for now."); } }
    m.querySelector(".sk-files").innerHTML = riFiles(files); });
};
ACTIONS["st-move"] = el => { const l = S.stock.find(x => x.id === el.dataset.id); if (!l) return; const all = l.cond === "S" ? ["serviceable", "quarantine", "unserviceable"] : l.cond === "Q" ? ["quarantine", "serviceable", "unserviceable"] : ["unserviceable", "quarantine"];
  const m = stForm("Move", stWhat(l) + `<div class="fields">${stLocField("sk-loc", all, l.pn, l.locId)}${stQtyField(l.qty, l.unit)}${stReason()}</div><div class="hint sk-hint"></div>`, "Move", "move", () => ({ lotId: l.id, locId: val("sk-loc"), qty: +val("sk-qty"), reason: val("sk-why") }), () => { toast("Moved"); stOpen(l.pn); });
  m.querySelector("#sk-loc").addEventListener("change", () => { const c = stLoc(val("sk-loc"))?.kind; m.querySelector(".sk-hint").textContent = !c || c === { S: "serviceable", Q: "quarantine", U: "unserviceable" }[l.cond] ? "" : c === "serviceable" ? "This releases the part. It needs an accepted follow-up inspection, or a reason given by a person authorised for receiving inspection." : "The part can no longer be used: give the reason."; }); };

ACTIONS["st-issue"] = el => { const l = S.stock.find(x => x.id === el.dataset.id); if (!l) return;
  const k = stKeeper(), kinds = (stUsable(l) ? ["aircraft", "shop", ...(k ? ["station", "supplier", "scrap"] : [])] : ["supplier", "scrap"]), before = stLots().filter(x => x.pn === l.pn && x.id !== l.id && stUsable(x) && x.expires && x.expires < (l.expires || "9")).sort(stFefo)[0];
  const m = stForm("Issue", stWhat(l) + (before && stUsable(l) ? `<div class="banner warn">Another lot expires first: <b class="mono">${esc(stCode(before.locId))}</b>, ${fmtDate(before.expires)}. <button type="button" class="btn sm" data-a="st-issue" data-id="${before.id}">Use that one</button></div>` : "") +
    `<div class="fields">${field("sk-kind", "For", kinds[0], { type: "select", options: kinds.map(x => [x, ST_ISSUE[x]]) })}${stQtyField(l.qty, l.unit)}<div class="sk-dyn fields wide"></div></div>`, "Issue", "issue",
    () => ({ lotId: l.id, kind: val("sk-kind"), qty: +val("sk-qty"), reg: val("sk-reg"), ref: val("sk-ref"), to: val("sk-to"), reason: val("sk-why") }), r => { toast("Issued"); if (r.moveId) openPm(r.moveId); else stOpen(l.pn); });
  const q = m.querySelector("#sk-qty"); if (stUsable(l)) q.value = Math.min(1, l.qty);
  const dyn = () => { const c = val("sk-kind"); m.querySelector(".sk-dyn").innerHTML = c === "aircraft" ? stRegField("") + field("sk-ref", "WO / task (optional)", "", { cls: "mono" }) + stReason("Note (optional)") : c === "station" ? field("sk-to", "Station", "", { cls: "mono", required: true, ph: "LGG" }) + stReason("Note (optional)") + `<div class="hint wide">A parts transfer is prepared with this part and its certificate.</div>`
    : c === "supplier" ? field("sk-to", "Supplier or repair shop", l.supplier || "", { required: true }) + stReason("Reason", true) + `<div class="hint wide">A parts transfer is prepared with this part.</div>` : stReason(c === "scrap" ? "Reason" : "Used for", true); };
  m.querySelector("#sk-kind").addEventListener("change", dyn); dyn(); };
ACTIONS["st-back"] = el => { const t = S.stockTx.find(x => x.id === el.dataset.id), l = t && S.stock.find(x => x.id === t.lotId); if (!l) return; const k = stKeeper();
  stForm("Return to stock", stWhat(Object.assign({}, l, { locId: "" })) + `<div class="fields">${stLocField("sk-loc", k && l.cond === "S" ? ["serviceable", "quarantine", "unserviceable"] : ["quarantine", "unserviceable"], l.pn)}${stQtyField(t.qty - (t.back || 0), t.unit)}${stReason("Reason")}</div>
    ${k ? `<label class="chk line"><input type="checkbox" id="sk-ok"> Unused, undamaged, with its tag and certificate</label>` : `<div class="hint">The store checks the part before it goes back on the shelf.</div>`}`, "Return", "return", m => ({ txId: t.id, locId: val("sk-loc"), qty: +val("sk-qty"), reason: val("sk-why"), intact: !!m.querySelector("#sk-ok")?.checked }), () => { toast("Returned"); stOpen(t.pn); }); };
ACTIONS["st-note"] = el => { const l = S.stock.find(x => x.id === el.dataset.id); if (!l) return;
  const m = modal(`${mHead("Note")}<form><div class="body stack-s">${stWhat(l)}<div class="fields">${field("sk-amos", "AMOS ref.", l.amosRef, { cls: "mono" })}${field("sk-owner", "Owner (if it belongs to a customer)", l.owner)}${field("sk-notes", "Notes", l.notes, { type: "textarea", wide: true })}</div></div><footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></footer></form>`);
  m.querySelector("form").onsubmit = async e => { e.preventDefault(); await patch("stock", l.id, { amosRef: val("sk-amos"), owner: val("sk-owner"), notes: val("sk-notes") }); toast("Saved"); if (API) { try { await API.refresh(); } catch { } } stOpen(l.pn); }; };
ACTIONS["st-min"] = el => { const p = stParts().find(x => x.pn === el.dataset.pn) || { pn: el.dataset.pn, desc: "", unit: "EA", min: 0 };
  stForm("Minimum stock", `<div class="mono"><b>${esc(p.pn)}</b></div><div class="fields">${field("sk-desc", "Description", p.desc)}${field("sk-min", "Warn when usable stock is below", p.min || "", { type: "number", step: "0.001", min: 0 })}${field("sk-unit", "Unit", p.unit)}</div>`, "Save", "part", () => ({ pn: p.pn, desc: val("sk-desc"), min: +val("sk-min") || 0, unit: val("sk-unit") }), () => { toast("Saved"); stOpen(p.pn); }, "sm"); };

/* ---- locations ---- */
/* "1-5", "A-C", "1,2,7" or one name → list */
function stRange(t) {
  const out = []; for (const p of String(t || "").toUpperCase().split(/[,;\s]+/).filter(Boolean)) { const n = /^(\d+)-(\d+)$/.exec(p), a = /^([A-Z])-([A-Z])$/.exec(p);
    if (n && +n[2] >= +n[1] && +n[2] - +n[1] < 300) for (let i = +n[1]; i <= +n[2]; i++) out.push(String(i).padStart(n[1].startsWith("0") ? n[1].length : 1, "0"));
    else if (a && a[2] >= a[1]) for (let i = a[1].charCodeAt(0); i <= a[2].charCodeAt(0); i++) out.push(String.fromCharCode(i)); else out.push(p); }
  return out.length ? [...new Set(out)] : [""];
}
ACTIONS["st-locs"] = () => {
  const items = () => { const o = []; for (const rack of stRange(val("sk-rack"))) for (const shelf of stRange(val("sk-shelf"))) for (const bin of stRange(val("sk-bin"))) { o.push({ store: val("sk-store").toUpperCase(), rack, shelf, bin }); if (o.length > 300) return o; } return o; };
  const m = stForm("Add locations", `<div class="hint">Write a range to create many at once: racks A-C, shelves 1-5, bins 1-4. Leave empty what you do not use.</div><div class="fields">${field("sk-store", "Store", [...new Set(S.stockLocs.map(l => l.store))].length === 1 ? S.stockLocs[0].store : "", { cls: "mono", required: true, ph: "MAIN" })}${field("sk-kind", "Type", "serviceable", { type: "select", options: Object.entries(ST_KIND).map(([k, v]) => [k, v[0]]) })}
    ${field("sk-rack", "Racks", "", { cls: "mono", ph: "A-C" })}${field("sk-shelf", "Shelves", "", { cls: "mono", ph: "1-5" })}${field("sk-bin", "Bins / positions", "", { cls: "mono", ph: "1-4" })}${field("sk-name", "Name (optional)", "", { ph: "Flammable cabinet" })}</div><div class="sk-prev small"></div>`, "Create", "locs",
    () => ({ items: items(), kind: val("sk-kind"), name: val("sk-name") }), r => { toast(`${r.created} created${r.existing ? `, ${r.existing} already there` : ""}`); UI.tab.stock = "locs"; render(true); });
  const prev = () => { const l = val("sk-store") ? items() : [], c = l.map(x => [x.store, x.rack, x.shelf, x.bin].filter(Boolean).join("-")); m.querySelector(".sk-prev").textContent = !c.length ? "" : c.length > 300 ? "Too many: 300 at a time." : `${c.length} location${c.length > 1 ? "s" : ""}: ${c.length > 4 ? c.slice(0, 3).join(", ") + " … " + c[c.length - 1] : c.join(", ")}`; };
  m.addEventListener("input", prev);
};
ACTIONS["st-loc"] = el => {
  const l = stLoc(el.dataset.id); if (!l) return; const c = stLots().filter(x => x.locId === l.id).sort((a, b) => stNat(a.pn, b.pn)), k = stKeeper();
  modal(`${mHead(`<span class="mono">${esc(l.code)}</span> <span class="chip ${ST_KIND[l.kind][1]}">${ST_KIND[l.kind][0]}</span>`)}<div class="body">${l.name ? `<div>${esc(l.name)}</div>` : ""}${l.notes ? `<div class="small muted">${esc(l.notes)}</div>` : ""}
    ${c.length ? `<table><tbody>${c.map(x => `<tr class="click" data-a="st-open" data-pn="${esc(x.pn)}"><td><b class="mono">${esc(x.pn)}</b><div class="small">${esc(x.desc || "")}</div><div class="small muted mono">${esc([x.no, stId(x)].filter(Boolean).join(" · "))}</div></td><td class="r num">${stQty(x.qty)} ${esc(x.unit)}</td><td>${x.expires ? shelfChip(x.expires) : ""}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">Empty.</div>`}</div>
    <footer>${k ? `<div class="left"><button class="btn" data-a="st-locedit" data-id="${l.id}">Edit</button></div>` : ""}<button class="btn" data-close>Close</button>${k && c.length ? `<button class="btn primary" data-a="st-count" data-id="${l.id}">Count</button>` : ""}</footer>`);
};
ACTIONS["st-locedit"] = el => { const l = stLoc(el.dataset.id); if (!l) return;
  stForm(`Location ${esc(l.code)}`, `<div class="fields">${field("sk-kind", "Type", l.kind, { type: "select", options: Object.entries(ST_KIND).map(([k, v]) => [k, v[0]]) })}${field("sk-name", "Name", l.name)}${field("sk-notes", "Notes", l.notes, { type: "textarea", wide: true })}</div><label class="chk line"><input type="checkbox" id="sk-on" ${l.active === false ? "" : "checked"}> In use</label>`,
    "Save", "loc", m => ({ id: l.id, kind: val("sk-kind"), name: val("sk-name"), notes: val("sk-notes"), active: m.querySelector("#sk-on").checked }), () => { toast("Saved"); render(true); }, "sm"); };
ACTIONS["st-count"] = el => { const l = stLoc(el.dataset.id), c = stLots().filter(x => x.locId === l.id).sort((a, b) => stNat(a.pn, b.pn));
  stForm(`Count ${esc(l.code)}`, `<table><thead><tr><th>Part</th><th class="r">In the tool</th><th class="r">Counted</th></tr></thead><tbody>${c.map((x, i) => `<tr><td><b class="mono">${esc(x.pn)}</b><div class="small muted mono">${esc(stId(x))}</div></td><td class="r num">${stQty(x.qty)} ${esc(x.unit)}</td><td class="r"><input id="sk-c${i}" class="sk-cnt num" type="number" step="0.001" min="0" required aria-label="Counted ${esc(x.pn)}"></td></tr>`).join("")}</tbody></table>
    ${stReason("Reason, if there is a difference")}<div class="hint">A part found here but not in this list: add it with “Add existing stock”.</div>`, "Save the count", "count", () => ({ locId: l.id, reason: val("sk-why"), lines: c.map((x, i) => ({ lotId: x.id, seen: x.qty, qty: +val("sk-c" + i) })) }), r => { toast(r.differences ? `Count saved, ${r.differences} corrected` : "Count saved, no difference"); render(true); }); };
ACTIONS["st-xls"] = async () => {
  try { await loadScript("https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js"); } catch { toast("Excel export is not available right now."); return; }
  const X = window.XLSX, wb = X.utils.book_new(), sheet = (n, rows, w) => { const s = X.utils.aoa_to_sheet(rows); s["!cols"] = w.map(x => ({ wch: x })); X.utils.book_append_sheet(wb, s, n); };
  sheet("Stock", [["P/N", "Description", "Lot", "S/N", "Batch", "Qty", "Unit", "Location", "Condition", "Expiry date", "Certificate", "Certificate No.", "Inspection", "Supplier", "AMOS ref.", "Owner", "Last count", "Notes"], ...stLots().sort((a, b) => stNat(a.pn, b.pn) || stFefo(a, b)).map(l => [l.pn, l.desc, l.no, l.serial, l.batch, l.qty, l.unit, stCode(l.locId), ST_COND[l.cond][0], l.expires || "", l.cert, l.certNo, l.inspNo || (l.opening ? "Opening stock" : ""), l.supplier, l.amosRef, l.owner || "", (l.countedAt || "").slice(0, 10), l.notes || ""])], [18, 28, 14, 14, 14, 7, 6, 16, 13, 11, 14, 16, 14, 18, 14, 14, 11, 30]);
  sheet("Movements", [["Date (UTC)", "Movement", "For", "P/N", "Lot", "S/N", "Batch", "Qty", "Stock change", "Unit", "From", "To", "Aircraft", "Ref.", "Reason", "By"], ...S.stockTx.slice().sort(stTxSort).map(t => [String(t.at).replace("T", " ").replace("Z", ""), ST_TX[t.type]?.[0] || t.type, ST_ISSUE[t.kind] || "", t.pn, t.no, t.serial, t.batch, t.qty, t.delta, t.unit, t.from || "", t.to || t.dest || "", t.reg || "", t.ref || "", t.reason || "", t.by])], [19, 16, 18, 18, 14, 14, 14, 7, 12, 6, 16, 16, 10, 14, 30, 20]);
  await offerFile(`parts-stock-${(settings().stationCode || "station").toLowerCase()}-${today()}.xlsx`, new Blob([X.write(wb, { bookType: "xlsx", type: "array" })], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
};

/* dashboard: what expires or runs low in the stores */
WIDGETS.stores = { h: 8, t: "Stores", ic: "🗄", c: "yellow", m: "stock", size: "m", d: "Parts that expire soon or have expired, below minimum stock, and to put away.",
  r() { const due = stDue(), low = stParts().filter(stLow), n = k => due.filter(l => dueLevel(l.expires) === k).length;
    return `<div class="w-stats">${wStat(n("expired"), "expired", n("expired") ? "bad" : "")}${wStat(n("urgent"), `within ${dueUrgent()} days`, n("urgent") ? "bad" : "")}${wStat(n("soon"), `within ${dueWarn()} days`, n("soon") ? "warn" : "")}${wStat(low.length, "below minimum", low.length ? "warn" : "")}${wStat(stToStore().length, "to put away")}</div>
      <div class="w-list">${due.slice(0, 5).map(l => `<div class="list-row click" data-a="st-open" data-pn="${esc(l.pn)}"><span><b class="mono">${esc(l.pn)}</b> <span class="small">${esc(l.desc || "")}</span><div class="muted small mono">${esc(stCode(l.locId))} · ${stQty(l.qty)} ${esc(l.unit)}</div></span>${shelfChip(l.expires)}</div>`).join("")}${low.slice(0, Math.max(1, 5 - due.length)).map(p => `<div class="list-row click" data-a="st-open" data-pn="${esc(p.pn)}"><span><b class="mono">${esc(p.pn)}</b> <span class="small">${esc(p.desc)}</span></span><span class="chip warn">${stQty(p.ok)} of min ${stQty(p.min)}</span></div>`).join("")}${due.length || low.length ? "" : wEmpty(`Nothing expires within ${dueWarn()} days.`)}</div>${wLink("stock", "Open")}`; } };
