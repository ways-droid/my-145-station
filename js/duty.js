"use strict";
/* ======================= DUTIES : FLYING SPANNER (cadre noir, ex « flight mech ») / OUTSTATION (cadre bleu) =======================
   Case du roster : { c, duty: "fm" | "out" } (c = code de la station du jour, ou D/N…).
   travel/<id> kind "duty" = { duty, staffId, from, to, station, currency, notes,
     out:  { date, from, to, airline, flightNo, dep, arr, pnr, cost }   vol aller (jour T juste avant le cadre)
     back: { … }                                                         vol retour (jour T juste après)
     legs:   [{ date, flightNo, from, to, reg, acType, dep, arr, notes }]  secteurs volés (Flying Spanner) avec l'avion
     hotels: [{ name, city, checkIn, checkOut, conf, cost }]
     taxis:  [{ date, dep, arr, from, to, cost, notes, files }]   files = reçus (aussi sur hotels) }
   Une fiche couvre les jours encadrés, plus le jour T qui les précède ou les suit (aller et retour dans la même fiche).
   Le roster et le module Voyages ouvrent la même fiche. */
const DUTY = { fm: { l: "Flying Spanner", col: "black", ic: "✈" }, out: { l: "Outstation", col: "blue", ic: "🏢" } };
const dutyDocs = () => S.travel.filter(x => x.kind === "duty");
const dutyFor = (sid, d) => dutyDocs().find(x => x.staffId === sid && x.from <= d && d <= x.to && trActive(x));
/* jours encadrés contigus autour d'une date, plus le T avant / après */
function dutyRun(sid, d) {
  const dt = rcell(sid, d)?.duty; let a = d, b = d;
  if (dt) { while (rcell(sid, addDays(a, -1))?.duty === dt) a = addDays(a, -1); while (rcell(sid, addDays(b, 1))?.duty === dt) b = addDays(b, 1); }
  if (rcell(sid, addDays(a, -1))?.c === "T") a = addDays(a, -1);
  if (rcell(sid, addDays(b, 1))?.c === "T") b = addDays(b, 1);
  return [a, b, dt];
}
const dutyStation = (sid, a, b) => { for (let d = a; d <= b; d = addDays(d, 1)) { const c = rcell(sid, d)?.c; if (c && /^[A-Z]{3}$/.test(c) && rcode(c).k === "away") return c; } return ""; };
/* coûts : { "EUR": 120, "USD": 40 } */
const costAdd = (m, v, cur) => { v = +v || 0; if (v) m[cur || "EUR"] = (m[cur || "EUR"] || 0) + v; return m; };
const costTxt = m => Object.entries(m || {}).filter(([, v]) => v).map(([c, v]) => `${Math.round(v * 100) / 100} ${c}`).join(" + ") || "—";

/* ---- fiche ---- */
const DLEG = [["date", "Date", "date"], ["flightNo", "Flight", "mono"], ["from", "From", "mono"], ["to", "To", "mono"], ["reg", "Aircraft reg", "mono"], ["acType", "Type", "mono"], ["dep", "Dep (UTC)", "mono"], ["arr", "Arr (UTC)", "mono"], ["notes", "Notes", ""]];
const DHOT = [["name", "Hotel", ""], ["city", "City", ""], ["checkIn", "Check-in", "date"], ["checkOut", "Check-out", "date"], ["conf", "Confirmation", "mono"], ["cost", "Cost", "num"]];
const DTAX = [["date", "Date", "date"], ["dep", "Pick-up (LT)", "mono"], ["from", "From", ""], ["to", "To", ""], ["arr", "Drop-off (LT)", "mono"], ["cost", "Cost", "num"], ["notes", "Notes", ""]];
/* reçus joints à une ligne (taxi, hôtel) : gardés sur la ligne (data-files) */
const D_FILES = ["taxis", "hotels"];
const dFiles = (fs, ro) => `<td class="dfiles">${(fs || []).map((f, j) => fileThumb(f, ro ? "" : `data-a="duty-file-rm" data-j="${j}"`)).join("")}${ro || typeof assets === "undefined" || !assets ? "" : `<button type="button" class="btn sm" data-a="duty-file-add" title="Attach the receipt">📎</button>`}</td>`;
const DFLT = [["date", "Date", "date"], ["from", "From", "mono"], ["to", "To", "mono"], ["airline", "Airline", ""], ["flightNo", "Flight", "mono"], ["dep", "Dep (LT)", "mono"], ["arr", "Arr (LT)", "mono"], ["pnr", "PNR", "mono"], ["cost", "Cost", "num"]];
const dInput = (k, t, v, ro) => `<input data-k="${k}" ${t === "date" ? `type="date"` : t === "num" ? `type="number" step="0.01"` : ""} class="${t === "mono" ? "mono" : ""}" value="${esc(v ?? "")}" ${ro ? "disabled" : ""}>`;
const dRow = (cols, r, ro, key) => `<tr ${D_FILES.includes(key) ? `data-files="${esc(JSON.stringify(r.files || []))}"` : ""}>${cols.map(([k, , t]) => `<td>${dInput(k, t, r[k], ro)}</td>`).join("")}${D_FILES.includes(key) ? dFiles(r.files, ro) : ""}${ro ? "" : `<td><button type="button" class="x" data-a="duty-row-rm" aria-label="${esc(tr("Remove"))}">×</button></td>`}</tr>`;
const dTable = (key, title, cols, rows, ro) => `<div class="dsec"><div class="row-sb"><b>${esc(tr(title))}</b>${ro ? "" : `<button type="button" class="btn sm" data-a="duty-row-add" data-t="${key}">+ ${esc(tr("Add"))}</button>`}</div>
  <div class="tablewrap"><table class="dtab" data-t="${key}"><thead><tr>${cols.map(([, l]) => `<th>${esc(tr(l))}</th>`).join("")}${D_FILES.includes(key) ? "<th>Receipt</th>" : ""}${ro ? "" : "<th></th>"}</tr></thead><tbody>${rows.map(r => dRow(cols, r, ro, key)).join("")}</tbody></table></div></div>`;
const dFlight = (key, title, f, ro) => `<div class="dsec"><b>${esc(tr(title))}</b><div class="tablewrap"><table class="dtab dflt" data-t="${key}"><thead><tr>${DFLT.map(([, l]) => `<th>${esc(tr(l))}</th>`).join("")}</tr></thead><tbody><tr>${DFLT.map(([k, , t]) => `<td>${dInput(k, t, (f || {})[k], ro)}</td>`).join("")}</tr></tbody></table></div></div>`;
const DCOLS = { legs: DLEG, hotels: DHOT, taxis: DTAX };
ACTIONS["duty-row-add"] = el => { const t = el.dataset.t, tb = el.closest(".dsec").querySelector("tbody"); tb.insertAdjacentHTML("beforeend", dRow(DCOLS[t], t === "legs" ? { date: (tb.querySelector("tr:last-child [data-k=date]") || {}).value || "" } : {}, false, t)); };
const dRowFiles = tr => { try { return JSON.parse(tr.dataset.files || "[]"); } catch { return []; } };
const dRowSet = (tr, fs) => { tr.dataset.files = JSON.stringify(fs); tr.querySelector(".dfiles").outerHTML = dFiles(fs, false); };
ACTIONS["duty-file-rm"] = el => { const tr = el.closest("tr"), fs = dRowFiles(tr); fs.splice(+el.dataset.j, 1); dRowSet(tr, fs); };
ACTIONS["duty-file-add"] = el => { const tr = el.closest("tr"), inp = document.createElement("input"); inp.type = "file"; inp.multiple = true;
  inp.onchange = async () => { const add = await uploadFiles([...inp.files]); if (add.length) { dRowSet(tr, [...dRowFiles(tr), ...add]); toast("Receipt attached"); } }; inp.click(); };
ACTIONS["duty-row-rm"] = el => el.closest("tr").remove();
const dRead = (m, key) => [...m.querySelectorAll(`table[data-t=${key}] tbody tr`)].map(tr => { const o = {}; tr.querySelectorAll("[data-k]").forEach(i => { const v = i.value.trim(); if (v !== "") o[i.dataset.k] = i.type === "number" ? +v : (i.classList.contains("mono") ? v.toUpperCase() : v); }); const fs = dRowFiles(tr); if (fs.length) o.files = fs; return o; }).filter(o => Object.keys(o).length);

/* ouvre la fiche d'un jour du roster (la crée d'après le roster si besoin), ou une fiche existante (data-id) */
ACTIONS["duty-open"] = el => {
  let x = el.dataset.id ? S.travel.find(t => t.id === el.dataset.id) : dutyFor(el.dataset.staff, el.dataset.date);
  if (!x) { const [a, b, dt] = dutyRun(el.dataset.staff, el.dataset.date); x = { kind: "duty", duty: dt || el.dataset.duty || "fm", staffId: el.dataset.staff, from: a, to: b, station: dutyStation(el.dataset.staff, a, b), status: "booked", currency: "EUR", legs: [], hotels: [], taxis: [] };
    if (rcell(x.staffId, a)?.c === "T") x.out = { date: a, to: x.station }; if (b !== a && rcell(x.staffId, b)?.c === "T") x.back = { date: b, from: x.station }; }
  dutyForm(x);
};
function dutyForm(x) {
  const ro = readOnly || !isOffice(), p = staff(x.staffId), cur = x.currency || "EUR";
  const m = modal(`${mHead(`${DUTY[x.duty]?.ic || ""} ${esc(tr(DUTY[x.duty]?.l || "Duty"))} · ${esc(p?.name || "?")}`)}<form><div class="body"><fieldset ${ro ? "disabled" : ""} class="plain"><div class="fields">
    ${field("du-type", "Duty", x.duty, { type: "select", options: Object.entries(DUTY).map(([k, v]) => [k, `${v.l} (${v.col} frame)`]) })}
    ${field("du-st", "Station / base", x.station, { cls: "mono", ph: "CGN" })}${field("du-from", "From", x.from, { type: "date", required: true })}${field("du-to", "To", x.to, { type: "date", required: true })}
    ${field("du-cur", "Currency", cur, { type: "currency" })}</div></fieldset>
    ${dFlight("out", "Outbound flight (travel day before)", x.out, ro)}
    ${dTable("legs", x.duty === "out" ? "Flights during the duty" : "Sectors flown (legs) and aircraft", DLEG, x.legs || [], ro)}
    ${dTable("hotels", "Hotels", DHOT, x.hotels || [], ro)}
    ${dTable("taxis", "Taxis / ground transport", DTAX, x.taxis || [], ro)}
    ${dFlight("back", "Return flight (travel day after)", x.back, ro)}
    ${field("du-notes", "Notes", x.notes, { type: "textarea", wide: true })}<div class="err" id="du-err"></div></div>
    <footer><div class="left">${x.id && !ro ? `<button type="button" class="btn danger" data-a="duty-del" data-id="${x.id}">${esc(tr("Delete"))}</button>` : ""}
      ${x.id ? `<button type="button" class="btn" data-a="duty-report" data-id="${x.id}">📄 ${esc(tr(x.duty === "fm" ? "Flying Spanner report" : "Duty report"))}</button>` : ""}
      <button type="button" class="btn" data-a="duty-roster" data-staff="${esc(x.staffId)}" data-date="${esc(x.from)}">${esc(tr("Show in roster"))}</button></div>
      <button type="button" class="btn" data-close>${esc(tr(ro ? "Close" : "Cancel"))}</button>${ro ? "" : `<button class="btn primary">${esc(tr("Save"))}</button>`}</footer></form>`, "xl");
  if (ro) { m.querySelectorAll("input,select,textarea").forEach(i => i.disabled = true); return; }
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault();
    const from = val("du-from"), to = val("du-to"); if (to < from) { m.querySelector("#du-err").textContent = tr("The end date must be after the start date."); return; }
    const one = k => dRead(m, k)[0] || null;
    const d = Object.assign(strip(x), { kind: "duty", duty: val("du-type"), station: val("du-st").toUpperCase(), from, to, currency: val("du-cur"), notes: val("du-notes"),
      out: one("out"), back: one("back"), legs: dRead(m, "legs"), hotels: dRead(m, "hotels"), taxis: dRead(m, "taxis") });
    if (!d.out) delete d.out; if (!d.back) delete d.back;
    await save("travel", x.id, d); closeModal(); toast(tr("Duty sheet saved"));
  };
}
ACTIONS["duty-del"] = el => confirmBox(tr("Delete this duty sheet? The roster frames stay."), async () => { await remove("travel", el.dataset.id); closeModal(); });
ACTIONS["duty-roster"] = el => { closeModal(); UI.rmonth = el.dataset.date.slice(0, 7); location.hash = "#roster"; render(true); };
const dutyCost = x => { const c = x.currency || "EUR", m = {}; costAdd(m, x.out?.cost, c); costAdd(m, x.back?.cost, c); (x.hotels || []).forEach(h => costAdd(m, h.cost, c)); (x.taxis || []).forEach(t => costAdd(m, t.cost, c)); return m; };

/* ---- Flying Spanner report (Excel) ---- */
ACTIONS["duty-report"] = async el => {
  const x = S.travel.find(t => t.id === el.dataset.id); if (!x) return;
  try { await loadScript("https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js"); } catch { toast(tr("Excel export unavailable for now.")); return; }
  const p = staff(x.staffId), c = x.currency || "EUR", st = settings();
  const fl = f => f ? [f.date || "", [f.airline, f.flightNo].filter(Boolean).join(" "), f.from || "", f.to || "", f.dep || "", f.arr || "", f.pnr || "", f.cost ? `${f.cost} ${c}` : ""] : ["—"];
  const regs = [...new Set((x.legs || []).map(l => [l.reg, l.acType].filter(Boolean).join(" ")).filter(Boolean))];
  const rows = [[(x.duty === "fm" ? "FLYING SPANNER REPORT" : "OUTSTATION DUTY REPORT") + (st.stationCode ? ` · ${st.stationCode}` : "")], [],
    ["Name", p?.name || ""], ["Function", STAFF_FN[p?.function] || ""], ["Duty", DUTY[x.duty]?.l || ""], ["Station / base", x.station || ""], ["Period", `${x.from} → ${x.to}`], ["Days", daysBetween(x.from, x.to) + 1], ["Aircraft", regs.join(", ")], [],
    ["OUTBOUND", "Flight", "From", "To", "Dep LT", "Arr LT", "PNR", "Cost"], fl(x.out), [],
    ["SECTORS (LEGS)"], ["Date", "Flight", "From", "To", "Aircraft reg", "Type", "Dep UTC", "Arr UTC", "Notes"], ...(x.legs || []).map(l => [l.date || "", l.flightNo || "", l.from || "", l.to || "", l.reg || "", l.acType || "", l.dep || "", l.arr || "", l.notes || ""]), ["Total legs", (x.legs || []).length], [],
    ["RETURN", "Flight", "From", "To", "Dep LT", "Arr LT", "PNR", "Cost"], fl(x.back), [],
    ["HOTELS"], ["Hotel", "City", "Check-in", "Check-out", "Nights", "Confirmation", "Cost"], ...(x.hotels || []).map(h => [h.name || "", h.city || "", h.checkIn || "", h.checkOut || "", h.checkIn && h.checkOut ? daysBetween(h.checkIn, h.checkOut) : "", h.conf || "", h.cost ? `${h.cost} ${c}` : ""]), [],
    ["TAXIS / GROUND TRANSPORT"], ["Date", "From", "To", "Cost", "Notes"], ...(x.taxis || []).map(t => [t.date || "", t.from || "", t.to || "", t.cost ? `${t.cost} ${c}` : "", t.notes || ""]), [],
    ...trReportLinked(x),
    ["TOTAL COSTS (duty sheet)", costTxt(dutyCost(x))], [], ["Notes", x.notes || ""]];
  const ws = window.XLSX.utils.aoa_to_sheet(rows); ws["!cols"] = [{ wch: 18 }, { wch: 16 }, { wch: 10 }, { wch: 10 }, { wch: 13 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 30 }];
  const wb = window.XLSX.utils.book_new(); window.XLSX.utils.book_append_sheet(wb, ws, "Report");
  await offerFile(`${x.duty === "fm" ? "flying-spanner" : "outstation"}-report-${(p?.name || "staff").replace(/\W+/g, "-").toLowerCase()}-${x.from}.xlsx`, new Blob([window.XLSX.write(wb, { bookType: "xlsx", type: "array" })], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
};

/* vols et hôtels des fiches voyage rattachés à la mission de cette fiche (positioning, Flying Spanner, hôtels réservés dans Travel) */
function trReportLinked(x) {
  const m = missions().find(k => k.x && k.x.id === x.id); if (!m || (!m.flights.length && !m.stays.length)) return [];
  const legs = m.flights.flatMap(f => trLegs(f).map((l, i) => [l.date || f.date || "", LEG_T[legT(l)][1], [l.airline, l.flightNo].filter(Boolean).join(" "), l.from || "", l.to || "", l.dep || "", l.arr || "",
    i ? "" : isFS(f) ? `Flying Spanner ${FS_MODE[f.fsMode || "operated"][0]} ${chCode(client(f.clientId)) || ""} ${f.reg || ""}`.trim() : "Duty Positioning", i ? "" : f.pnr || "", i ? "" : costTxt(trFlightCosts(f).reduce((a, k) => costAdd(a, k.amount, k.currency), {}))]));
  return [...(legs.length ? [["TRAVEL SHEETS: FLIGHTS AND STEPS"], ["Date", "Type", "Flight", "From", "To", "Dep LT", "Arr LT", "Role", "PNR", "Cost"], ...legs, []] : []),
    ...(m.stays.length ? [["TRAVEL SHEETS: HOTELS"], ["Hotel", "Check-in", "Check-out", "Nights", "Confirmation", "Cost"], ...m.stays.map(h => [hotelName(h.hotelId) || "", h.checkIn || "", h.checkOut || "", nightsOf(h), h.conf || "", +h.cost ? `${h.cost} ${h.currency || "EUR"}` : ""]), []] : [])];
}
/* ---- liens roster ↔ voyages pour une case ---- */
function rosterCellLinks(sid, d, x) {
  const du = dutyFor(sid, d), out = [];
  const nb = !x.duty && !du && x.c === "T" ? [addDays(d, 1), addDays(d, -1)].find(n => rcell(sid, n)?.duty) : null;   // T juste avant / après un cadre : même déplacement
  if (nb) out.push(`<button type="button" class="btn sm" data-a="duty-open" data-staff="${sid}" data-date="${nb}">${DUTY[rcell(sid, nb).duty].ic} ${esc(tr("Create the duty sheet (outbound / return flight included)"))}</button>`);
  else if (x.duty || du) out.push(`<button type="button" class="btn sm" data-a="duty-open" data-staff="${sid}" data-date="${d}" ${du ? `data-id="${du.id}"` : ""} data-duty="${esc(x.duty || "")}">${DUTY[(du || x).duty]?.ic || "✈"} ${esc(tr(du ? "Open the duty sheet" : "Create the duty sheet"))}</button>`);
  /* cadre noir = Flying Spanner : propose la fiche de vol FS si la personne n'en a pas sur ce déplacement */
  if ((x.duty || du?.duty) === "fm" && isOffice() && !readOnly && typeof fsCover === "function") { const [a, b] = dutyRun(sid, d);
    if (!trFlights().some(f => trActive(f) && isFS(f) && f.staffId === sid && f.date && a <= fsLast(f) && f.date <= b)) out.push(`<button type="button" class="btn sm" data-a="tr-form" data-kind="flight" data-role="fs" data-staff="${sid}" data-date="${x.c === "T" ? addDays(d, 1) : d}">✈ ${esc(tr("Add the Flying Spanner flight"))}</button>`); }
  else if (!x.duty && !du && fsCover(sid, d).length) fsCover(sid, d).forEach(f => out.push(`<button type="button" class="btn sm" data-a="tr-form" data-id="${f.id}">✈ ${esc(fsSummary(f))}</button>`));
  if (x.c === "T" && !du && !nb) {
    const fl = trFlights().filter(f => f.staffId === sid && f.date && Math.abs(daysBetween(f.date, d)) <= 1);
    fl.forEach(f => out.push(`<button type="button" class="btn sm" data-a="tr-form" data-id="${f.id}">🛫 ${esc([fmtDate(f.date), `${f.from || "?"} → ${f.to || "?"}`, f.flightNo].filter(Boolean).join(" · "))}</button>`));
    if (!fl.length && isOffice() && !readOnly) out.push(`<button type="button" class="btn sm" data-a="tr-form" data-kind="flight" data-staff="${sid}" data-date="${d}">🛫 ${esc(tr("Create the travel sheet"))}</button>`);
  }
  return out.length ? `<div class="rc-links"><div class="small muted">${esc(tr(du && x.c === "T" ? "Travel day of this duty: outbound / return flights are in the duty sheet." : "Linked sheets"))}</div><div class="row-g wrap">${out.join("")}</div></div>` : "";
}
/* jour T d'un vol dans le roster (affiché dans la fiche vol) */
function travelRosterNote(f) {
  if (!f.staffId || !f.date) return "";
  const ds = [-1, 0, 1].map(n => addDays(f.date, n)), t = ds.find(d => rcell(f.staffId, d)?.c === "T");
  return `<div class="rc-links small">${t ? `✓ ${esc(tr("Roster: travel day (T) on"))} ${fmtDate(t)}` : `⚠ ${esc(tr("No travel day (T) in the roster around this date."))}`} <button type="button" class="linkbtn" data-a="duty-roster" data-staff="${esc(f.staffId)}" data-date="${esc(t || f.date)}">${esc(tr("Show in roster"))}</button></div>`;
}

/* ---- module Voyages : onglet Missions = vue porte à porte d'un déplacement ----
   Une mission = une fiche duty (cadre noir / bleu), ou un cadre du roster sans fiche, ou un voyage (vols proches d'une même personne, sans cadre).
   Elle rassemble, dans l'ordre : vols (positioning et Flying Spanner), taxis, train, hôtels et frais, avec leurs pièces jointes.
   Tout est calculé à partir des fiches voyage et du roster : rien n'est copié. */
const M_TYPE = { fm: ["✈", "Flying Spanner"], out: ["🏢", "Outstation"], trip: ["🧳", "Duty Positioning"] };
const M_FILT = [["all", "All"], ["fm", "Flying Spanner"], ["trip", "Duty Positioning"], ["out", "Outstation"]];
const mNear = (m, d) => d && addDays(m.from, -1) <= d && d <= addDays(m.to, 1);
const mOver = (m, h) => h.checkIn && h.checkIn <= addDays(m.to, 1) && (h.checkOut || h.checkIn) >= m.from;
const fEnd = f => { const L = trLegs(f); return [f.arrDate, ...L.map(l => l.date), f.date].filter(Boolean).sort().pop(); };
function missions() {
  const ms = [], seen = new Set(), used = new Set();
  for (const x of dutyDocs()) if (trActive(x)) ms.push({ key: "duty:" + x.id, k: x.duty, x, staffId: x.staffId, from: x.from, to: x.to, station: x.station || "" });
  for (const r of S.roster || []) for (const [d, c] of Object.entries(r.days || {})) {
    if (!c || !c.duty) continue; const date = `${r.month}-${String(d).padStart(2, "0")}`;
    if (dutyFor(r.staffId, date)) continue; const [a, b, dt] = dutyRun(r.staffId, date);
    if (seen.has(r.staffId + a)) continue; seen.add(r.staffId + a);
    ms.push({ key: `frame:${r.staffId}:${a}`, k: dt, frame: true, staffId: r.staffId, from: a, to: b, station: dutyStation(r.staffId, a, b) });
  }
  for (const m of ms) {
    m.flights = trFlights().filter(f => trActive(f) && f.staffId === m.staffId && !used.has(f.id) && mNear(m, f.date));
    m.stays = trStays().filter(h => trActive(h) && h.staffId === m.staffId && !used.has(h.id) && mOver(m, h));
    m.flights.forEach(f => used.add(f.id)); m.stays.forEach(h => used.add(h.id));
  }
  /* vols sans cadre : un voyage par personne, les vols à 2 jours ou moins l'un de l'autre restent dans le même voyage */
  let cur = null;
  for (const f of trFlights().filter(f => trActive(f) && f.date && f.staffId && !used.has(f.id)).sort((a, b) => (a.staffId + a.date + (trLegs(a)[0].dep || "")).localeCompare(b.staffId + b.date + (trLegs(b)[0].dep || "")))) {
    if (cur && cur.staffId === f.staffId && daysBetween(cur.to, f.date) <= 2) { cur.flights.push(f); if (fEnd(f) > cur.to) cur.to = fEnd(f); }
    else ms.push(cur = { key: "trip:" + f.id, k: "trip", staffId: f.staffId, from: f.date, to: fEnd(f), flights: [f], stays: [] });
  }
  for (const m of ms.filter(m => m.k === "trip")) {
    m.stays = trStays().filter(h => trActive(h) && h.staffId === m.staffId && !used.has(h.id) && mOver(m, h)); m.stays.forEach(h => used.add(h.id));
    const L = m.flights.flatMap(trLegs), st = String(settings().stationCode || "TLV").toUpperCase();
    m.station = (L.find(l => l.to && l.to.toUpperCase() !== st) || {}).to || L[0]?.to || "";
    if (m.flights.some(isFS)) m.k = "fm";
  }
  return ms.sort((a, b) => a.from.localeCompare(b.from) || sName(a.staffId).localeCompare(sName(b.staffId)));
}
const mFs = m => m.flights.filter(isFS);
/* étapes dans l'ordre : vols de la fiche duty, taxis, secteurs volés, vols des fiches voyage, hôtels */
function missionSteps(m) {
  const s = [], x = m.x, c = x?.currency || "EUR";
  const fl = l => [l.airline, l.flightNo].filter(Boolean).join(" ");
  const add = o => s.push(Object.assign({ t: "", files: [] }, o));
  if (x) {
    for (const [k, l] of [["Outbound", x.out], ["Return", x.back]]) if (l && (l.from || l.to || l.flightNo)) add({ date: l.date || x.from, t: l.dep || "", arr: l.arr || "", from: l.from, to: l.to, ic: "✈", what: `${l.from || "?"} → ${l.to || "?"}`, sub: [k, fl(l), l.dep && `${l.dep}${l.arr ? "–" + l.arr : ""} LT`, l.pnr && "PNR " + l.pnr].filter(Boolean).join(" · "), cost: l.cost ? `${l.cost} ${c}` : "", a: "duty-open", id: x.id });
    for (const l of x.legs || []) add({ date: l.date || x.from, t: l.dep || "", arr: l.arr || "", utc: true, from: l.from, to: l.to, ic: "🛩", what: `${l.from || "?"} → ${l.to || "?"}`, sub: ["Sector flown", l.flightNo, [l.reg, l.acType].filter(Boolean).join(" "), l.dep && `${l.dep}${l.arr ? "–" + l.arr : ""} UTC`].filter(Boolean).join(" · "), a: "duty-open", id: x.id });
    for (const t of x.taxis || []) add({ date: t.date || x.from, t: t.dep || "", arr: t.arr || "", from: t.from, to: t.to, taxi: true, ic: "🚕", what: `${t.from || "?"} → ${t.to || "?"}`, sub: ["Taxi", t.dep && `${t.dep}${t.arr ? "–" + t.arr : ""} LT`, t.notes].filter(Boolean).join(" · "), cost: t.cost ? `${t.cost} ${c}` : "", files: t.files || [], a: "duty-open", id: x.id });
    for (const h of x.hotels || []) add({ date: h.checkIn || x.from, t: "23:59", hotel: true, out: h.checkOut || "", ic: "🏨", what: h.name || "Hotel", sub: [h.city, h.checkOut && `until ${fmtDate(h.checkOut)}`, h.checkIn && h.checkOut && `${daysBetween(h.checkIn, h.checkOut)} night(s)`, h.conf && "conf. " + h.conf].filter(Boolean).join(" · "), cost: h.cost ? `${h.cost} ${c}` : "", files: h.files || [], a: "duty-open", id: x.id });
  }
  for (const f of m.flights) trLegs(f).forEach((l, i) => add({ date: l.date || f.date, t: l.dep || "", arr: l.arr || "", from: l.from, to: l.to, taxi: !isAir(l), ic: LEG_T[legT(l)][0], what: `${l.from || "?"} → ${l.to || "?"}`,
    sub: [isAir(l) ? fl(l) : LEG_T[legT(l)][1] + (l.airline ? " " + l.airline : ""), isAir(l) && l.reg, l.dep && `${l.dep}${l.arr ? "–" + l.arr : ""}`, i === 0 && f.pnr && "PNR " + f.pnr, i === 0 && isFS(f) && `${chCode(client(f.clientId)) || "?"} ${f.reg || ""}`.trim()].filter(Boolean).join(" · "),
    chip: i === 0 ? trRoleChip(f) : "", cost: i === 0 ? costTxt(trFlightCosts(f).reduce((a, k) => costAdd(a, k.amount, k.currency), {})).replace("—", "") : "",
    files: i === 0 ? [...(f.files || []), ...(f.costs || []).flatMap(k => k.files || [])] : [], a: "tr-form", id: f.id }));
  for (const h of m.stays) add({ date: h.checkIn, t: "23:59", hotel: true, out: h.checkOut || "", ic: "🏨", what: hotelName(h.hotelId) || "Hotel", sub: [h.checkOut && `until ${fmtDate(h.checkOut)}`, `${nightsOf(h)} night(s)`, h.room && "room " + h.room, h.conf && "conf. " + h.conf].filter(Boolean).join(" · "),
    cost: +h.cost ? `${h.cost} ${h.currency || "EUR"}` : "", files: h.files || [], a: "tr-form", id: h.id });
  return s.sort((a, b) => (a.date + (a.t || "")).localeCompare(b.date + (b.t || "")));
}
/* heure locale (date AAAA-MM-JJ + HH:MM) d'un fuseau → instant UTC (ms) */
function zonedMs(date, hm, tz) {
  const [y, mo, d] = String(date).split("-").map(Number), [h, mi] = String(hm || "00:00").split(":").map(Number); if (!y || !mo || !d || isNaN(h)) return NaN;
  const guess = Date.UTC(y, mo - 1, d, h, mi || 0); if (!tz) return guess;
  const off = t => { try { const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - t; } catch { return 0; } };
  let t = guess - off(guess); t = guess - off(t); return t;
}
const apTz = c => STATION_TZ[String(c || "").trim().toUpperCase()] || "";
/* étape en cours d'une mission : début / fin de chaque étape à l'heure locale du lieu (aéroport de départ, d'arrivée),
   les secteurs volés de la fiche duty sont en UTC. Sans heure d'arrivée : taxi 2 h, sinon jusqu'à l'étape suivante.
   L'hôtel couvre le temps entre deux trajets pendant son séjour. Entre deux étapes sans hôtel : l'étape suivante est « Next ». */
function missionNow(steps, now = Date.now()) {
  let tz = stationTz() || "";
  const W = steps.map(s => { if (s.hotel) return null;
    const tf = s.utc ? "UTC" : apTz(s.from) || apTz(s.to) || tz, tt = s.utc ? "UTC" : apTz(s.to) || tf; tz = tt;
    const a = zonedMs(s.date, s.t || "00:00", tf); let b = s.arr ? zonedMs(s.date, s.arr, tt) : NaN;
    while (!isNaN(b) && b <= a) b += 86400000; if (!isNaN(b) && b - a > 3 * 86400000) b = NaN;
    return { a, b, tz: tt, noT: !s.t }; });
  steps.forEach((s, i) => { const w = W[i]; if (!w || !isNaN(w.b)) return; const nx = W.slice(i + 1).find(Boolean);
    w.b = s.taxi ? w.a + 2 * 3600000 : nx && nx.a > w.a ? nx.a : w.a + (w.noT ? 86400000 : 4 * 3600000); });
  let cur = -1, next = -1;
  W.forEach((w, i) => { if (w && cur < 0 && w.a <= now && now < w.b) cur = i; });
  if (cur < 0) steps.forEach((s, i) => { if (cur >= 0 || !s.hotel) return; const pv = W.slice(0, i).reverse().find(Boolean), z = pv ? pv.tz : tz;
    const a = Math.max(zonedMs(s.date, "00:00", z), pv ? pv.b : -Infinity), b = s.out ? zonedMs(s.out, "23:59", z) : a + 86400000;
    const nx = W.slice(i + 1).find(w => w && w.a > a); if (a <= now && now < Math.min(b, nx ? nx.a : b)) cur = i; });
  if (cur < 0) { const first = W.findIndex(Boolean), last = W.map(Boolean).lastIndexOf(true);
    if (first >= 0 && now >= W[first].a && now < W[last].b) next = W.findIndex(w => w && w.a > now); }
  return { cur, next, at: W };
}
/* frais : station (positioning, hôtels, taxis) et refacturés au client (Flying Spanner) */
function missionCost(m) {
  const st = m.x ? dutyCost(m.x) : {}, fs = {};
  for (const f of m.flights) for (const k of trFlightCosts(f)) costAdd(isFS(f) ? fs : st, k.amount, k.currency);
  for (const h of m.stays) costAdd(st, h.cost, h.currency);
  return { st, fs };
}
const mDir = m => { const ds = [...new Set(m.flights.filter(f => !isFS(f)).map(trDir).filter(Boolean))]; return ds.length === 1 ? ds[0] : ""; };
const mChip = m => `<span class="dchip d-${m.k}">${M_TYPE[m.k]?.[0] || ""} ${esc(M_TYPE[m.k]?.[1] || "")}</span>${mFs(m).length && m.k !== "fm" ? ` <span class="chip sm fs-chip">Flying Spanner</span>` : ""}${m.k === "trip" && mDir(m) ? ` <span class="chip sm tr-dir-${mDir(m)}" title="${esc(TR_DIR[mDir(m)][1])}">${TR_DIR[mDir(m)][0]}</span>` : ""}`;
/* équivalent EUR approximatif (taux BCE du jour) des frais en autre devise ; les taux arrivent en arrière-plan puis la page se redessine */
const FXV = {};
function eurEq(map) {
  const cs = Object.keys(map || {}).filter(c => map[c] && c !== "EUR"); if (!cs.length) return "";
  const miss = cs.filter(c => !(c in FXV)); if (miss.length) { miss.forEach(c => { FXV[c] = undefined; fxRate(c).then(v => { FXV[c] = v ? v.rate : null; if (route() === "voyages") render(true); }); }); return ""; }
  if (cs.some(c => FXV[c] == null)) return "";
  return `≈ ${Math.round(Object.entries(map).reduce((a, [c, v]) => a + (c === "EUR" ? v : v * FXV[c]), 0))} EUR`;
}
const mIcons = m => { const n = {}; missionSteps(m).forEach(s => n[s.ic] = (n[s.ic] || 0) + 1); return Object.entries(n).map(([i, k]) => `${i}${k > 1 ? "×" + k : ""}`).join(" "); };
function trMissionList() {
  const past = trPast(), q = UI.q.toLowerCase(), mf = UI.mFilt || "all";
  const rows = missions().filter(m => (mf === "all" || m.k === mf) && (past ? m.to < today() : m.to >= today()) && (!q || [sName(m.staffId), m.station, ...(m.x?.legs || []).map(l => l.reg), ...m.flights.map(f => [f.reg, f.flightNo, trRoute(f)].join(" "))].join(" ").toLowerCase().includes(q)));
  if (past) rows.reverse();
  return `<div class="panel">${searchBar("Name, station, aircraft, flight…", [["tous", "Current and upcoming"], ["passe", "Past"]])}
    <div class="pad row-g wrap"><div class="seg" role="group" aria-label="Mission type">${M_FILT.map(([k, l]) => `<button type="button" data-a="m-filt" data-k="${k}" class="${mf === k ? "on" : ""}">${esc(l)}</button>`).join("")}</div></div>
    <div class="pad small muted">One line per trip, door to door: flights, taxis, hotels and costs, gathered from the travel sheets, the duty sheets and the roster frames.</div>
    <div class="tablewrap"><table><thead><tr><th>Mission</th><th>Person</th><th>Station</th><th>Period</th><th>Steps</th><th class="r">Costs</th></tr></thead><tbody>${rows.map(m => { const c = missionCost(m), nf = missionSteps(m).reduce((a, s) => a + s.files.length, 0);
      return `<tr class="click" data-a="mission-open" data-key="${esc(m.key)}"><td>${mChip(m)}${m.frame ? ` <span class="chip sm c-orange" title="Roster frame without a duty sheet">No sheet yet</span>` : ""}</td><td><b>${esc(sName(m.staffId))}</b></td>
      <td class="mono">${esc(m.station || "—")}</td><td class="num small">${fmtDate(m.from)}${m.to !== m.from ? " → " + fmtDate(m.to) : ""}</td><td class="small">${mIcons(m) || "—"}${nf ? ` · 📎 ${nf}` : ""}</td>
      <td class="r num small">${esc(costTxt(c.st))}${eurEq(c.st) ? `<div class="muted">${esc(eurEq(c.st))}</div>` : ""}${Object.keys(c.fs).length ? `<div class="muted">FS rebilled: ${esc(costTxt(c.fs))}</div>` : ""}</td></tr>`; }).join("")}</tbody></table>
      ${rows.length ? "" : `<div class="empty">No mission. Missions come from the flights of the Travel module and from the black (Flying Spanner) or blue (outstation) frames of the roster.</div>`}</div></div>`;
}
ACTIONS["m-filt"] = el => { UI.mFilt = el.dataset.k; render(true); };
ACTIONS["mission-open"] = el => {
  const m = missions().find(k => k.key === el.dataset.key); if (!m) { toast("This mission no longer exists."); return; }
  const steps = missionSteps(m), c = missionCost(m), ed = isOffice() && !readOnly, d0 = m.from, mn = missionNow(steps);
  const inMin = i => { const w = mn.at[i]; if (!w) return ""; const n = Math.round((w.a - Date.now()) / 60000); return n < 60 ? `in ${n} min` : `in ${Math.floor(n / 60)} h ${String(n % 60).padStart(2, "0")}`; };
  modal(`${mHead(`${M_TYPE[m.k]?.[0] || ""} ${esc(M_TYPE[m.k]?.[1] || "Mission")} · ${esc(sName(m.staffId))}`)}<div class="body">
    <div class="row-g wrap">${mChip(m)}<span class="mono"><b>${esc(m.station || "—")}</b></span><span class="num">${fmtDate(m.from)}${m.to !== m.from ? " → " + fmtDate(m.to) : ""}</span>
      <span class="small muted">Station costs: <b>${esc(costTxt(c.st))}</b>${eurEq(c.st) ? ` (${esc(eurEq(c.st))})` : ""}${Object.keys(c.fs).length ? ` · rebilled to the customer (Flying Spanner): <b>${esc(costTxt(c.fs))}</b>` : ""}</span></div>
    ${m.frame ? `<div class="hint">Roster frame without a duty sheet: create it to add the sectors flown, taxis and hotels, and to get the report.</div>` : ""}
    <div class="tablewrap"><table class="m-steps"><thead><tr><th>Date</th><th></th><th>Step</th><th>Details</th><th class="r">Cost</th><th></th></tr></thead><tbody>${steps.map((s, i) => `<tr class="click${i === mn.cur ? " m-now" : i === mn.next ? " m-next" : ""}" data-a="${s.a}" data-id="${esc(s.id)}"${i === mn.cur ? ' aria-current="step"' : ""}>
      <td class="num small">${fmtDate(s.date)}${s.t && s.t !== "23:59" ? `<div class="mono muted">${esc(s.t)}</div>` : ""}</td><td class="m-ic">${s.ic}</td><td>${i === mn.cur ? `<span class="chip sm m-now-chip">● Now</span> ` : i === mn.next ? `<span class="chip sm m-next-chip">Next · ${esc(inMin(i))}</span> ` : ""}<b class="mono">${esc(s.what)}</b>${s.chip ? `<div>${s.chip}</div>` : ""}</td>
      <td class="small">${esc(s.sub)}</td><td class="r num small">${esc(s.cost || "")}</td><td class="small">${s.files.length ? "📎 " + s.files.length : ""}</td></tr>`).join("")}</tbody></table>
      ${steps.length ? "" : `<div class="empty">No step yet: add the flights, or create the duty sheet.</div>`}</div></div>
    <footer><div class="left">${m.x ? `<button type="button" class="btn" data-a="duty-open" data-id="${m.x.id}">✎ Duty sheet</button><button type="button" class="btn" data-a="duty-report" data-id="${m.x.id}">📄 ${esc(m.k === "fm" ? "Flying Spanner report" : "Duty report")}</button>`
      : m.frame && ed ? `<button type="button" class="btn" data-a="duty-open" data-staff="${esc(m.staffId)}" data-date="${esc(d0)}" data-duty="${esc(m.k)}">✎ Create the duty sheet</button>` : ""}
      ${ed ? `<button type="button" class="btn" data-a="tr-form" data-kind="flight" data-staff="${esc(m.staffId)}" data-date="${esc(d0)}">+ Flight</button><button type="button" class="btn" data-a="tr-form" data-kind="hotel" data-staff="${esc(m.staffId)}" data-date="${esc(d0)}">+ Hotel</button>` : ""}
      <button type="button" class="btn" data-a="duty-roster" data-staff="${esc(m.staffId)}" data-date="${esc(d0)}">Show in roster</button></div><button type="button" class="btn" data-close>Close</button></footer>`, "xl");
};
/* récap mensuel des frais par personne : vols, hôtels, taxis (fiches voyage et fiches duty) */
function trCostRows(ym) {
  const by = {}, row = sid => by[sid] || (by[sid] = { sid, fl: {}, ho: {}, tx: {}, n: 0 }), inM = d => (d || "").slice(0, 7) === ym;
  /* Duty Positioning : billet + frais du vol (taxi, hôtel…) ; les frais d'un Flying Spanner sont refacturés au client (tableau suivant) */
  for (const f of trFlights()) if (trActive(f) && !isFS(f) && inM(f.date)) { const r = row(f.staffId); r.n++;
    for (const c of trFlightCosts(f)) costAdd(c.what === "Hotel" ? r.ho : c.what === "Taxi" ? r.tx : c.what === "Flight ticket" ? r.fl : r.ot || (r.ot = {}), c.amount, c.currency); }
  for (const h of trStays()) if (trActive(h) && inM(h.checkIn)) { costAdd(row(h.staffId).ho, h.cost, h.currency); row(h.staffId).n++; }
  for (const x of dutyDocs()) { if (!trActive(x)) continue; const c = x.currency || "EUR", r = () => row(x.staffId);
    for (const f of [x.out, x.back]) if (f && inM(f.date || x.from)) { costAdd(r().fl, f.cost, c); r().n++; }
    for (const h of x.hotels || []) if (inM(h.checkIn || x.from)) { costAdd(r().ho, h.cost, c); r().n++; }
    for (const t of x.taxis || []) if (inM(t.date || x.from)) { costAdd(r().tx, t.cost, c); r().n++; } }
  return Object.values(by).map(r => Object.assign(r, { ot: r.ot || {} })).map(r => Object.assign(r, { tot: [r.fl, r.ho, r.tx, r.ot].reduce((m, x) => { Object.entries(x).forEach(([c, v]) => costAdd(m, v, c)); return m; }, {}) })).sort((a, b) => sName(a.sid).localeCompare(sName(b.sid)));
}
function trCostList() {
  const ym = UI.trMonth || today().slice(0, 7), rows = trCostRows(ym), all = {};
  rows.forEach(r => Object.entries(r.tot).forEach(([c, v]) => costAdd(all, v, c)));
  return `<div class="panel"><div class="row-sb pad"><h3 class="np">${esc(tr("Travel costs per person"))}</h3><div class="row-g"><button class="btn sm" data-a="tr-month" data-n="-1" aria-label="${esc(tr("Previous month"))}">‹</button><b>${esc(fmtMonth(ym))}</b><button class="btn sm" data-a="tr-month" data-n="1" aria-label="${esc(tr("Next month"))}">›</button><button class="btn sm" data-a="tr-cost-xls">${esc(tr("Export (Excel)"))}</button></div></div>
    <div class="pad small muted">Duty Positioning: costs of the station (not rebilled).</div>
    <div class="tablewrap"><table><thead><tr><th>${esc(tr("Person"))}</th><th class="r">${esc(tr("Flights"))}</th><th class="r">${esc(tr("Hotels"))}</th><th class="r">${esc(tr("Taxis"))}</th><th class="r">Other</th><th class="r">${esc(tr("Total"))}</th></tr></thead><tbody>${rows.map(r => `<tr><td><b>${esc(sName(r.sid))}</b></td><td class="r num">${esc(costTxt(r.fl))}</td><td class="r num">${esc(costTxt(r.ho))}</td><td class="r num">${esc(costTxt(r.tx))}</td><td class="r num">${esc(costTxt(r.ot))}</td><td class="r num"><b>${esc(costTxt(r.tot))}</b></td></tr>`).join("")}
      ${rows.length ? `<tr class="tot"><td><b>${esc(tr("Total"))}</b></td><td></td><td></td><td></td><td></td><td class="r num"><b>${esc(costTxt(all))}</b></td></tr>` : ""}</tbody></table>
      ${rows.length ? "" : `<div class="empty">${esc(tr("No travel cost this month."))}</div>`}</div><div class="pad hint">${esc(tr("Flights by flight date, hotels by check-in date, taxis by date; from the travel sheets and the duty sheets (flight mech / outstation)."))}</div></div>${trFsCostPanel(ym)}`;
}
/* Flying Spanner : frais refacturés au client (Charge Sheet → facture), avec leurs pièces jointes */
const trFsOf = ym => trFlights().filter(f => trActive(f) && isFS(f) && (f.date || "").slice(0, 7) === ym).sort((a, b) => String(a.date).localeCompare(String(b.date)));
function trFsState(f) {
  const ls = S.chargeLines.filter(l => l.src && l.src.item === f.id); if (!ls.length) return `<span class="chip sm warn">Not in the Charge Sheet yet</span>`;
  const inv = ls.find(l => l.invoiced); return inv ? `<span class="chip sm ok">Invoiced${inv.invoiceNo ? " " + esc(inv.invoiceNo) : ""}</span>` : `<span class="chip sm">In the Charge Sheet</span>`;
}
function trFsCostPanel(ym) {
  const fs = trFsOf(ym); if (!fs.length) return "";
  return `<div class="panel" style="margin-top:12px"><div class="row-sb pad wrap"><h3 class="np">Flying Spanner · rebilled to the customer</h3>${isOffice() ? `<a class="btn sm" href="#charge">Open the Charge Sheet</a>` : ""}</div>
    <div class="tablewrap"><table><thead><tr><th>Date</th><th>Customer</th><th>Aircraft · flight</th><th>Person</th><th>Costs</th><th class="r">Total</th><th class="r">📎</th><th>Billing</th></tr></thead><tbody>${fs.map(f => { const cs = trFlightCosts(f), t = {}; cs.forEach(c => costAdd(t, c.amount, c.currency));
      return `<tr class="click" data-a="tr-form" data-id="${f.id}"><td class="num">${fmtDate(f.date)}</td><td><b>${esc(chCode(client(f.clientId)) || "—")}</b></td><td class="mono small">${esc(f.reg || "")} ${esc(trLegs(f)[0].flightNo || "")}<div class="muted">${esc(FS_MODE[f.fsMode || "operated"][0])}</div></td><td>${esc(sName(f.staffId))}</td>
        <td class="small">${cs.map(c => `${esc(c.what)} ${esc(costTxt({ [c.currency]: c.amount }))}${c.orig ? ` <span class="muted">(${esc(c.orig)})</span>` : ""}`).join("<br>") || "—"}</td><td class="r num"><b>${esc(costTxt(t))}</b></td><td class="r small">${cs.reduce((a, c) => a + (c.files || []).length, 0) || ""}</td><td>${trFsState(f)}</td></tr>`; }).join("")}</tbody></table></div>
    <div class="pad hint">Charge Sheet: "Prepare" proposes one Flying Spanner line (price from Standard jobs, kind "Flying Spanner") and one Expenses line per cost, with its receipt attached. They then go on the customer's invoice.</div></div>`;
}
ACTIONS["tr-cost-xls"] = async () => {
  const ym = UI.trMonth || today().slice(0, 7);
  try { await loadScript("https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js"); } catch { toast(tr("Excel export unavailable for now.")); return; }
  const rows = [["Travel costs " + ym], [], ["Person", "Flights", "Hotels", "Taxis", "Other", "Total"], ...trCostRows(ym).map(r => [sName(r.sid), costTxt(r.fl), costTxt(r.ho), costTxt(r.tx), costTxt(r.ot), costTxt(r.tot)]),
    ...(trFsOf(ym).length ? [[], ["Flying Spanner (rebilled)"], ["Date", "Customer", "Aircraft", "Flight", "Mode", "Person", "Cost", "Amount", "Currency"],
      ...trFsOf(ym).flatMap(f => trFlightCosts(f).map(c => [f.date, chCode(client(f.clientId)), f.reg || "", trLegs(f)[0].flightNo || "", FS_MODE[f.fsMode || "operated"][0], sName(f.staffId), c.what + (c.note ? " · " + c.note : ""), c.amount, c.currency]))] : [])];
  const ws = window.XLSX.utils.aoa_to_sheet(rows); ws["!cols"] = [{ wch: 26 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 18 }];
  const wb = window.XLSX.utils.book_new(); window.XLSX.utils.book_append_sheet(wb, ws, ym);
  await offerFile(`travel-costs-${ym}.xlsx`, new Blob([window.XLSX.write(wb, { bookType: "xlsx", type: "array" })], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
};
