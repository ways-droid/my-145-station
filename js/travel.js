"use strict";
/* ======================= VOYAGES DU PERSONNEL : VOLS ET HÔTELS =======================
   travel/<id> = { kind: flight|hotel, staffId, status: booked|cancel, notes, cost, currency,
                   flight : date, from, to, flightNo, dep, arr, pnr, airline
                   hotel  : hotelId, checkIn, checkOut, room, conf }
   hotels/<id> = { name, address, phone, email, contact, rate, currency, notes }
   Vols : role "pos" (Duty Positioning, défaut) ou "fs" (Flying Spanner : clientId, fsMode operated|covered, reg, alsoPos = sert aussi de positioning).
   Flying Spanner = toujours le vol au DÉPART de l'avion pris en charge. files = billet et autres pièces jointes ; costs = [{ id, what, note, amount, currency, files }]
   (frais en plus du billet). Les frais d'un Flying Spanner se refacturent au client : Charge Sheet → facture, avec leurs pièces jointes.
   « À organiser » : jours T (voyage) du roster sans vol réservé pour la personne ce jour-là (ou la veille / le lendemain).
   Le terrain ne voit que ses propres voyages (contrôlé sur le serveur). */
const trActive = x => x.status !== "cancel";
const trFlights = () => S.travel.filter(x => x.kind === "flight");
const isFS = f => f.role === "fs";
/* étapes d'un voyage : legs (LGG-MUC-FRA-TLV = 3 vols) ; les anciens vols n'ont qu'une étape, prise dans les champs du vol */
const dutySteps = x => [x.out, ...(x.taxis || []).map(t => Object.assign({ type: "taxi", airline: t.notes || "" }, t)), ...(x.legs || []), x.back].filter(l => l && (l.from || l.to || l.flightNo))
  .map(l => Object.assign({ date: x.from }, l)).sort((a, b) => (a.date + (a.dep || "")).localeCompare(b.date + (b.dep || "")));
/* pièces jointes d'un voyage : voyage entier + chaque leg + chaque frais */
const trFileCount = f => (f.files || []).length + (f.legs || []).reduce((a, l) => a + ((l && l.files) || []).length, 0) + (f.costs || []).reduce((a, c) => a + (c.files || []).length, 0);
const trLegs = f => f.kind === "duty" ? (dutySteps(f).length ? dutySteps(f) : [{ date: f.from, from: "", to: f.station || "", flightNo: "" }]) : f.legs && f.legs.length ? f.legs : [{ date: f.date || "", from: f.from || "", to: f.to || "", airline: f.airline || "", flightNo: f.flightNo || "", dep: f.dep || "", arr: f.arr || "" }];
/* sens du voyage : "in" = vient à la station pour son shift (vert), "out" = quitte la station après le shift (orange).
   Choisi dans la fiche, sinon déduit de la station : arrivée à la station = in, départ de la station = out ;
   pour une correspondance (LHR → SNN), les autres vols du même PNR de la même personne à ±2 jours décident. */
const TR_DIR = { in: ["→ To the station", "Coming to the station for the shift"], out: ["← Leaving the station", "Leaving the station after the shift"],
  oin: ["→ To outstation", "Going to an outstation (blue frame in the roster)"], oout: ["← Leaving outstation", "Leaving an outstation (blue frame in the roster)"] };
/* outstation : un cadre bleu du roster dont le code est l'aéroport d'arrivée (to) ou de départ (from) du voyage, le jour même ou à ±1 jour */
const trOutst = (sid, d, ap) => !!(sid && d && ap && typeof rcell === "function" && [-1, 0, 1].some(n => { const x = rcell(sid, addDays(d, n)); return x && x.duty === "out" && x.c === ap; }));
function trDir(f) {
  if (TR_DIR[f.dir]) return f.dir; if (f.dir === "none") return "";
  const st = String(settings().stationCode || "TLV").toUpperCase(), L = trLegs(f), A = (L[0].from || "").toUpperCase(), Z = (L[L.length - 1].to || "").toUpperCase();
  if (Z === st) return "in"; if (A === st) return "out";
  if (trOutst(f.staffId, L[L.length - 1].date || f.date, Z)) return "oin"; if (trOutst(f.staffId, L[0].date || f.date, A)) return "oout";
  const pnr = String(f.pnr || "").trim().toUpperCase(); if (!pnr || !f.date) return "";
  const sib = trFlights().filter(g => g.id !== f.id && g.staffId === f.staffId && String(g.pnr || "").trim().toUpperCase() === pnr && g.date && Math.abs(daysBetween(g.date, f.date)) <= 2);
  if (sib.some(g => g.date <= f.date && (trLegs(g)[0].from || "").toUpperCase() === st)) return "out";
  if (sib.some(g => g.date >= f.date && (trLegs(g).slice(-1)[0].to || "").toUpperCase() === st)) return "in";
  return "";
}
const trDirChip = f => { const d = trDir(f); return d ? `<span class="chip sm tr-dir-${d}" title="${esc(TR_DIR[d][1])}">${TR_DIR[d][0]}</span>` : ""; };
/* étapes d'un trajet porte à porte : vol (défaut), taxi, train, voiture ; seuls les vols sont suivis par FR24 / ADS-B */
const LEG_T = { flight: ["✈", "Flight"], taxi: ["🚕", "Taxi"], train: ["🚆", "Train"], car: ["🚗", "Car"] };
const legT = l => LEG_T[l.type] ? l.type : "flight";
const isAir = l => legT(l) === "flight";
const trRoute = f => { const L = trLegs(f), ic = L.some(l => !isAir(l)); return [L[0].from || "?", ...L.map(l => (ic ? LEG_T[legT(l)][0] + " " : "") + (l.to || "?"))].join(" → "); };
const isPos = f => !isFS(f) || (f.alsoPos && f.fsMode !== "covered");
const FS_MODE = { operated: ["Operated", "Technician on board"], covered: ["Covered", "Technician handles the aircraft on the ground, does not board"] };
const TR_COST = ["Flight ticket", "Hotel", "Taxi", "Per diem", "Excess baggage", "Meals", "Other"];
/* frais d'un vol : billet + autres frais ; une dépense dans une autre devise compte pour son montant converti en EUR quand il est connu */
const inEur = (c, amt, cur, eur) => eur != null && eur !== "" && cur !== "EUR" ? Object.assign(c, { amount: +eur, currency: "EUR", orig: `${amt} ${cur}` }) : Object.assign(c, { amount: +amt, currency: cur });
const trFlightCosts = f => [...(+f.cost ? [inEur({ id: "ticket", what: "Flight ticket", note: [f.airline, f.flightNo, (f.from || "?") + "-" + (f.to || "?")].filter(Boolean).join(" "), files: f.files || [] }, f.cost, f.currency || "EUR", f.eur)] : []),
  ...(f.costs || []).filter(c => +c.amount).map(c => inEur(Object.assign({}, c), c.amount, c.currency || f.currency || "EUR", c.eur))];
/* Flying Spanner d'une date (pour le shift et le roster) ; le shift est celui de l'heure de départ du premier vol, sinon tous les shifts du jour */
const fsOn = date => trFlights().filter(f => trActive(f) && isFS(f) && f.date === date);
/* jours couverts par un Flying Spanner (du premier au dernier vol) : cadre noir du roster */
const fsLast = f => [f.date, f.arrDate, ...trLegs(f).map(l => l.date)].filter(Boolean).sort().pop();
const fsCover = (sid, date) => trFlights().filter(f => trActive(f) && isFS(f) && f.staffId === sid && f.date && f.date <= date && date <= fsLast(f));
/* « FS T » : jour T du roster juste avant ou juste après des jours Flying Spanner (aller vers le vol et retour au point de départ) ; facturé au client.
   Le T seul reste le Duty Positioning de la station (non facturé). */
const fsTOf = (sid, d) => typeof rcell === "function" && rcell(sid, d)?.c === "T" ? (fsCover(sid, addDays(d, 1))[0] || fsCover(sid, addDays(d, -1))[0] || null) : null;
/* Flying Spanner Days d'un vol FS : un jour complet facturé par jour, quel que soit le nombre de legs ; FS T compris ; f.fsNoBill = dates à ne pas facturer */
function fsDays(f) {
  if (!f.date || !isFS(f)) return []; const z = fsLast(f), out = [];
  if (fsTOf(f.staffId, addDays(f.date, -1)) === f) out.push({ date: addDays(f.date, -1), t: true });
  for (let d = f.date; d <= z; d = addDays(d, 1)) out.push({ date: d, t: false });
  if (fsTOf(f.staffId, addDays(z, 1)) === f) out.push({ date: addDays(z, 1), t: true });
  return out.map(x => Object.assign(x, { bill: !(f.fsNoBill || []).includes(x.date) }));
}
const fsShiftOf = f => { const l = trLegs(f)[0], st = String(settings().stationCode || "TLV").toUpperCase();
  return l.dep && hmOk(l.dep) && (!l.from || l.from.toUpperCase() === st) && typeof stationUtcM === "function" ? shiftOfUtc(stationUtcM(f.date, hmMin(hmNorm(l.dep)))) : ""; };
const fsSummary = f => { const L = trLegs(f), m = FS_MODE[f.fsMode || "operated"];
  return `Flying Spanner ${m[0]} · ${client(f.clientId)?.name || chCode(client(f.clientId)) || "?"} ${f.reg || ""} · ${L.map(l => [l.flightNo, `${l.from || "?"}-${l.to || "?"}`, l.dep && "dep " + l.dep].filter(Boolean).join(" ")).join(" / ")}${f.fsMode === "covered" ? " · stays on the ground" : ""}`; };
function shiftFs(id, date, sh) {
  const fs = fsOn(date).filter(f => { const k = fsShiftOf(f); return !k || k === id; }); if (!fs.length) return "";
  return `<details class="panel fs-sec" ${UI.fsOpen ? "open" : ""}><summary class="pad small"><span class="chip sm fs-chip">Flying Spanner</span> ${fs.length} · ${esc(fs.map(f => sName(f.staffId) + " (" + (f.reg || "?") + ")").join(", "))}</summary>
    <div class="tablewrap"><table class="small"><tbody>${fs.map(f => `<tr class="click" data-a="tr-form" data-id="${f.id}"><td><b>${esc(sName(f.staffId))}</b></td><td>${trRoleChip(f)}</td><td><b>${esc(chCode(client(f.clientId)) || "—")}</b> <span class="mono">${esc(f.reg || "")}</span></td>
      <td class="mono">${esc(trRoute(f))}</td><td class="mono">${trLegs(f).map(l => esc([l.flightNo, l.dep].filter(Boolean).join(" "))).join("<br>")}</td><td class="r">${trFileCount(f) ? "📎 " + trFileCount(f) : ""}</td></tr>`).join("")}</tbody></table></div></details>`;
}
document.addEventListener("toggle", e => { if (e.target.classList && e.target.classList.contains("fs-sec")) UI.fsOpen = e.target.open; }, true);
const trRoleChip = f => isFS(f) ? `<span class="chip sm fs-chip" title="${esc(FS_MODE[f.fsMode || "operated"][1])}">Flying Spanner · ${FS_MODE[f.fsMode || "operated"][0]}</span>${isPos(f) ? ` <span class="chip sm">+ Positioning</span>` : ""}` : `<span class="chip sm">Duty Positioning</span>`;
const trStays = () => S.travel.filter(x => x.kind === "hotel");
const hotelName = id => (S.hotels || []).find(h => h.id === id)?.name || "";
const nightsOf = x => x.checkIn && x.checkOut ? Math.max(0, daysBetween(x.checkIn, x.checkOut)) : 0;
/* nuits d'hôtel couvrant une date (arrivée incluse, départ exclu) */
const staysOn = date => trStays().filter(x => trActive(x) && x.checkIn && x.checkOut && x.checkIn <= date && date < x.checkOut);
/* jours T du roster (aujourd'hui → +60 j) sans vol réservé à ±1 jour */
function travelToBook(days = 60) {
  const out = [], end = addDays(today(), days);
  for (const r of S.roster) for (const [d, x] of Object.entries(r.days || {})) {
    if (!x || x.c !== "T") continue;
    const date = `${r.month}-${String(d).padStart(2, "0")}`; if (date < today() || date > end) continue;
    const p = staff(r.staffId); if (!p || p.active === false) continue;
    if ([1, -1].some(n => rcell(r.staffId, addDays(date, n))?.c === "UFC")) continue;   // T à côté d'un UFC : la personne ne vient pas, pas de vol à réserver
    const du = typeof dutyFor === "function" ? dutyFor(r.staffId, date) : null;   // T d'un déplacement Flying Spanner / outstation : vol dans la fiche duty
    const ok = du ? [du.out, du.back].some(f => f && (f.flightNo || f.pnr) && Math.abs(daysBetween(f.date || date, date)) <= 1)
      : trFlights().some(f => trActive(f) && f.staffId === r.staffId && trLegs(f).some(l => (l.date || f.date) && Math.abs(daysBetween(l.date || f.date, date)) <= 1));
    if (!ok) out.push({ staffId: r.staffId, date });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || sName(a.staffId).localeCompare(sName(b.staffId)));
}

VIEWS.voyages = {
  render() {
    const tab = curTab("voyages", "vols"), tb = isOffice() ? travelToBook() : [], fut = trFlights().filter(f => trActive(f) && f.date >= today()), tonight = staysOn(today());
    return head("Voyages", isOffice() ? "Vols et hôtels du personnel" : "Mes vols et mes nuits d'hôtel",
      readOnly || !isOffice() ? "" : `<button class="btn" data-a="tr-form" data-kind="hotel">Réserver un hôtel</button><button class="btn primary" data-a="tr-form" data-kind="flight">Ajouter un vol</button>`) +
      `<div class="pipeline"><div class="panel tile c-blue"><div class="lbl">Vols à venir</div><div class="val">${fut.length}</div><div class="note">${fut.filter(f => f.date <= addDays(today(), 7)).length} dans les 7 jours</div></div>
        <div class="panel tile c-teal"><div class="lbl">À l'hôtel cette nuit</div><div class="val">${tonight.length}</div></div>
        ${isOffice() ? `<div class="panel tile c-orange ${tb.length ? "alert" : ""}"><div class="lbl">Voyages à organiser</div><div class="val">${tb.length}</div><div class="note">Jours T du roster sans vol</div></div>` : ""}</div>` +
      tabs("voyages", [["vols", "Vols", fut.length], ["sejours", "Hôtel", trStays().filter(x => trActive(x) && x.checkOut >= today()).length], ["duties", "Missions", missions().filter(m => m.to >= today()).length], ...(isOffice() ? [["organiser", "À organiser", tb.length, tb.length > 0], ["hotels", "Hôtels", (S.hotels || []).length || ""], ["costs", "Costs"]] : [])]) +
      ({ vols: trFlightList, sejours: trStayList, duties: trMissionList, organiser: trToBookList, hotels: trHotelList, costs: trCostList })[tab]();
  },
  after() { if (curTab("voyages", "vols") !== "vols" || !SERVER || !trTrips().length) return;
    const go = () => { if (FR24 && FR24.configured && (!TRK || Date.now() - Date.parse(TRK.at) > 5 * 60000)) trTrackRun(true); };
    if (typeof fr24Status === "function" && !FR24) fr24Status().then(go); else go(); }
};
const trPast = () => UI.filter === "passe";
/* ---- où est le technicien ? suivi des vols du voyage (FR24 / ADS-B Exchange), étape par étape ---- */
let TRK = null;   // { at, items: { FLIGHTNO: { live?, last? } }, errors }
const trNo = n => String(n || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const trStayOf = (sid, d) => staysOn(d).find(x => x.staffId === sid);
const trTrips = () => [...trFlights(), ...(typeof dutyDocs === "function" ? dutyDocs() : [])].filter(f => trActive(f) && !(isFS(f) && f.fsMode === "covered") && trLegs(f).some(l => l.date && Math.abs(daysBetween(l.date, today())) <= 1))
  .sort((a, b) => sName(a.staffId).localeCompare(sName(b.staffId)));
const trNowHM = () => { try { return new Intl.DateTimeFormat("en-GB", { timeZone: (typeof stationTz === "function" && stationTz()) || undefined, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()); } catch { return new Date().toTimeString().slice(0, 5); } };
const hhmm = iso => iso ? String(iso).slice(11, 16) + " UTC" : "";
/* "sched 09:10 → est 09:57 LT (+0h47) · gate A41" for a flight leg, from the official schedule (AeroDataBox) */
function trSched(l) {
  const a = l && isAir(l) && TRK && TRK.sched ? TRK.sched[trNo(l.flightNo) + "|" + l.date] : null; if (!a) return "";
  const D = a.departure || {}, A = a.arrival || {}, hm = x => String(x || "").slice(11, 16);
  if (A.actual_runway_local || A.actual_local) return `landed ${hm(A.actual_runway_local || A.actual_local)} LT${a.arrival_delay ? " (" + a.arrival_delay + ")" : ""}`;
  if (D.actual_runway_local || D.actual_local) return `took off ${hm(D.actual_runway_local || D.actual_local)} LT${a.departure_delay ? " (" + a.departure_delay + ")" : ""}${A.estimated_local ? " · est. arr. " + hm(A.estimated_local) + " LT" : ""}`;
  const est = D.estimated_local || D.predicted_local;
  return [D.scheduled_local ? `sched ${hm(D.scheduled_local)}${est && est !== D.scheduled_local ? " → est " + hm(est) : ""} LT${a.departure_delay && a.departure_delay !== "+0h00" ? " (" + a.departure_delay + ")" : ""}` : "", a.status || "", D.gate ? "gate " + D.gate : ""].filter(Boolean).join(" · ");
}
function trWhere(f) {
  /* un vol FR24 ne compte que s'il correspond à la date et à l'heure du leg : décollage à moins de 14 h de l'heure prévue (heure locale inconnue, fuseaux ±14 h),
     sinon c'est le même numéro de vol un autre jour (ex. LH1348 d'hier) ; une position en direct ne compte que dans la même fenêtre autour de maintenant */
  const legT0 = l => Date.parse(`${l.date}T${l.dep && hmOk(l.dep) ? hmNorm(l.dep) : "12:00"}:00Z`), WIN = 14 * 3600e3;
  const near = (l, iso) => l.date && iso && Math.abs(Date.parse(iso) - legT0(l)) <= WIN + (l.dep ? 0 : 12 * 3600e3);
  const L = trLegs(f), T = (TRK && TRK.items) || {}, st = L.map(l => { if (!isAir(l)) return {}; const t = T[trNo(l.flightNo)] || {}, o = {};
    if (t.last && near(l, t.last.takeoff || t.last.landed)) o.last = t.last;
    if (t.live && (!l.date || near(l, t.live.at || new Date().toISOString()))) o.live = t.live;
    return o; });
  const ho = trStayOf(f.staffId, today()), hoTxt = ho ? ` · hotel ${hotelName(ho.hotelId) || "?"} tonight` : "";
  const okLast = (l, t) => t.last && t.last.landed;
  const li = st.findIndex(t => t.live && !t.live.ground);
  if (li >= 0) { const l = L[li], v = st[li].live;
    return { ic: "✈", cls: "c-blue", txt: `In the air on ${l.flightNo} ${l.from || v.from || "?"} → ${l.to || v.to || "?"}`, sub: [v.alt ? `FL${Math.round(v.alt / 100)}` : "", v.gspeed ? v.gspeed + " kt" : "", v.eta ? "ETA " + hhmm(v.eta) : "", trSched(l), `leg ${li + 1}/${L.length}`, v.src].filter(Boolean).join(" · ") }; }
  let k = -1; st.forEach((t, i) => { if (okLast(L[i], t) || (t.live && t.live.ground)) k = i; });
  if (k >= 0) { const l = L[k], t = st[k], nx = L[k + 1];
    return { ic: nx ? "⇄" : "✓", cls: nx ? "c-orange" : "c-teal", txt: nx ? `At ${l.to || "?"}, then ${isAir(nx) ? nx.flightNo || "the next flight" : LEG_T[legT(nx)][0] + " " + LEG_T[legT(nx)][1]} → ${nx.to || "?"}` : `Arrived at ${l.to || "?"}${hoTxt}`,
      sub: [t.last && t.last.landed ? `${l.flightNo} landed ${hhmm(t.last.landed)}` : `${l.flightNo} on the ground`, nx && nx.dep ? `next dep. ${nx.dep} local` : "", nx ? trSched(nx) : "", `leg ${k + 1}/${L.length}`].filter(Boolean).join(" · ") }; }
  /* rien vu : position théorique d'après les dates et heures du trajet (heures locales, comparées à l'heure de la station : approximatif) */
  const d = today(), now = trNowHM(), stp = x => isAir(x) ? (x.flightNo || "flight") : LEG_T[legT(x)][0] + " " + LEG_T[legT(x)][1] + (x.airline ? " " + x.airline : "");
  const done = x => x.date && (x.date < d || (x.date === d && x.arr && hmOk(x.arr) && hmNorm(x.arr) <= now && (!x.dep || hmNorm(x.dep) <= hmNorm(x.arr))));
  const past = L.filter(done).length;
  if (past >= L.length) return { ic: "✓", cls: "c-teal", txt: `Should be at ${L[L.length - 1].to || "?"}${hoTxt}`, sub: "theoretical: every step of the trip is over" };
  const l = L[past];
  if (l.date === d && l.dep && hmOk(l.dep) && hmNorm(l.dep) <= now) return { ic: isAir(l) ? "✈" : LEG_T[legT(l)][0], cls: "c-blue", txt: `On the way: ${stp(l)} ${l.from || "?"} → ${l.to || "?"}`, sub: `dep. ${l.dep}${l.arr ? ", arr. " + l.arr : ""} local · step ${past + 1}/${L.length} · ${trSched(l) || "theoretical"}` };
  return { ic: "○", cls: "", txt: past ? `Should be at ${L[past - 1].to || "?"}` : `At ${l.from || "?"}, before departure`, sub: `next: ${stp(l)} ${l.from || "?"} → ${l.to || "?"} on ${fmtDate(l.date)}${l.dep ? " at " + l.dep + " local" : ""}${trSched(l) ? " · " + trSched(l) : " · theoretical"}` };
}
function trTrackPanel() {
  const ts = trTrips(); if (!ts.length) return "";
  const can = SERVER && typeof FR24 !== "undefined" && FR24 && FR24.configured;
  return `<div class="panel"><div class="row-sb pad wrap"><h3 class="np">Travelling now</h3><div class="row-g small muted">${TRK ? `Positions ${esc(fmtDT(TRK.at))}` : can ? "" : "Positions from the flight dates (add a Flightradar24 or ADS-B Exchange key in Settings for live tracking)"}
    ${can ? `<button class="btn sm" data-a="tr-track">↻ Refresh positions</button>` : ""}</div></div>
    <div class="tablewrap"><table><tbody>${ts.map(f => { const w = trWhere(f); return `<tr class="click" data-a="${f.kind === "duty" ? "duty-open" : "tr-form"}" data-id="${f.id}"><td><b>${esc(sName(f.staffId))}</b><div class="small muted mono">${esc(trRoute(f))}</div></td>
      <td><span class="chip sm ${w.cls}">${w.ic}</span> ${esc(w.txt)}<div class="small muted">${esc(w.sub)}</div></td><td>${f.kind === "duty" ? `<span class="dchip d-${f.duty}">${DUTY[f.duty]?.ic || ""} ${esc(DUTY[f.duty]?.l || "Duty")}</span>` : trRoleChip(f)}</td></tr>`; }).join("")}</tbody></table></div>
    ${TRK && TRK.errors && TRK.errors.length ? `<div class="pad small txt-warn">${esc(TRK.errors[0])}</div>` : ""}</div>`;
}
async function trTrackRun(quiet) {
  const nos = [...new Set(trTrips().flatMap(f => trLegs(f).filter(isAir).map(l => trNo(l.flightNo))).filter(Boolean))]; if (!nos.length || !SERVER || !API) return;
  try { const r = await API.call("POST", "fr24/flights", { flights: nos }); TRK = { at: r.at || new Date().toISOString(), items: r.items || {}, errors: r.errors || [], sched: (TRK && TRK.sched) || {} }; if (!quiet) toast("Positions updated"); }
  catch (e) { if (!quiet) toast(e.message || "Tracking unavailable for now."); return; }
  /* official schedules (AeroDataBox) of the flight legs of today and tomorrow: scheduled / estimated times, gate */
  try { const q = [...new Map(trTrips().flatMap(f => trLegs(f).filter(l => isAir(l) && trNo(l.flightNo) && l.date && l.date >= addDays(today(), -1) && l.date <= addDays(today(), 1)).map(l => [trNo(l.flightNo) + "|" + l.date, { flight: trNo(l.flightNo), date: l.date }]))).values()];
    if (q.length) { const r = await API.call("POST", "fr24/schedules", { items: q }); if (!r.off) { TRK.sched = Object.assign(TRK.sched || {}, r.items || {}); if ((r.errors || []).length) TRK.errors = [...TRK.errors, ...r.errors]; } } } catch (e) { }
  if (route() === "voyages") render(true);
}
ACTIONS["tr-track"] = () => trTrackRun(false);
function trFlightList() {
  const q = UI.q.toLowerCase(), past = trPast(), sub = UI.trRole || "all", inSub = f => sub === "all" || (sub === "fs" ? isFS(f) : isPos(f));
  const end = f => f.arrDate || f.date, base = trFlights().filter(f => past ? end(f) < today() : end(f) >= today() || !f.date);
  const rows = base.filter(f => inSub(f) && (!q || [sName(f.staffId), trRoute(f), f.flightNo, f.pnr, f.airline, f.reg, f.clientId ? chCode(client(f.clientId)) : ""].join(" ").toLowerCase().includes(q)))
    .sort((a, b) => past ? String(b.date).localeCompare(String(a.date)) : String(a.date).localeCompare(String(b.date)) || String(a.dep || "").localeCompare(String(b.dep || "")));
  const seg = [["all", "All flights", base.length], ["pos", "Duty Positioning", base.filter(isPos).length], ["fs", "Flying Spanner", base.filter(isFS).length]];
  return `<div class="stack">${past ? "" : trTrackPanel()}<div class="panel"><div class="pad row-sb wrap"><div class="seg" role="group" aria-label="Flight sections">${seg.map(([k, l, n]) => `<button type="button" class="${sub === k ? "on" : ""}" data-a="tr-role" data-k="${k}">${l} <span class="muted small">${n}</span></button>`).join("")}</div>
      ${readOnly || !isOffice() ? "" : `<div class="row-g"><button class="btn sm" data-a="tr-form" data-kind="flight">+ Duty Positioning</button><button class="btn sm primary" data-a="tr-form" data-kind="flight" data-role="fs">+ Flying Spanner</button></div>`}</div>
    ${searchBar("Name, airport, flight No., PNR, customer, registration…", [["tous", "Upcoming"], ["passe", "Past"]])}
    <div class="tablewrap"><table><thead><tr><th>Date</th><th>Person</th><th>Section</th><th>Customer · aircraft</th><th>Route</th><th>Flight</th><th>Times</th><th>PNR</th><th class="r">📎</th><th></th></tr></thead><tbody>${rows.map(f => { const nf = trFileCount(f);
      return `<tr class="click ${trActive(f) ? "" : "muted"} ${trDir(f) ? "tr-row-" + trDir(f) : ""}" data-a="tr-form" data-id="${f.id}">
      <td class="num">${fmtDate(f.date)}</td><td><b>${esc(sName(f.staffId))}</b>${demoTag(f)}</td><td>${trDirChip(f)} ${trRoleChip(f)}</td><td class="small">${isFS(f) ? `<b>${esc(chCode(client(f.clientId)) || "—")}</b> <span class="mono">${esc(f.reg || "")}</span>` : ""}</td>
      <td class="mono">${esc(trRoute(f))}</td><td class="mono small">${trLegs(f).map(l => isAir(l) ? esc(l.flightNo || "—") : LEG_T[legT(l)][0] + " " + esc(LEG_T[legT(l)][1])).join("<br>")}</td>
      <td class="mono small">${trLegs(f).map(l => esc([l.dep, l.arr].filter(Boolean).join(" → ") || "—")).join("<br>")}</td><td class="mono small">${esc(f.pnr || "—")}</td><td class="r small">${nf || ""}</td><td>${trActive(f) ? "" : `<span class="chip">Cancelled</span>`}</td></tr>`; }).join("")}</tbody></table>
      ${rows.length ? "" : `<div class="empty">${past ? "No past flight." : "No upcoming flight."}</div>`}</div></div></div>`;
}
function trStayList() {
  const past = trPast(), ym = UI.trMonth || today().slice(0, 7);
  const q = UI.q.toLowerCase(), rows = trStays().filter(x => (past ? x.checkOut < today() : x.checkOut >= today() || !x.checkOut) && (!q || [sName(x.staffId), hotelName(x.hotelId), x.room, x.conf].join(" ").toLowerCase().includes(q))).sort((a, b) => past ? String(b.checkIn).localeCompare(String(a.checkIn)) : String(a.checkIn).localeCompare(String(b.checkIn)));
  const days = ymDays(ym), hs = (S.hotels || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const grid = isOffice() && hs.length ? `<div class="panel"><div class="row-sb pad"><h3 class="np">Chambres occupées par nuit</h3><div class="row-g"><button class="btn sm" data-a="tr-month" data-n="-1" aria-label="Mois précédent">‹</button><b>${esc(fmtMonth(ym))}</b><button class="btn sm" data-a="tr-month" data-n="1" aria-label="Mois suivant">›</button></div></div>
    <div class="tablewrap"><table class="occ"><thead><tr><th>Hôtel</th>${Array.from({ length: days }, (_, i) => `<th class="r">${i + 1}</th>`).join("")}<th class="r">Nuits</th></tr></thead><tbody>${hs.map(h => { let tot = 0;
      return `<tr><td><b>${esc(h.name)}</b></td>${Array.from({ length: days }, (_, i) => { const d = `${ym}-${String(i + 1).padStart(2, "0")}`, n = staysOn(d).filter(x => x.hotelId === h.id).length; tot += n; return `<td class="r num ${n ? "" : "muted"}" title="${esc(staysOn(d).filter(x => x.hotelId === h.id).map(x => sName(x.staffId)).join(", "))}">${n || "·"}</td>`; }).join("")}<td class="r num"><b>${tot}</b></td></tr>`; }).join("")}</tbody></table></div></div>` : "";
  return `<div class="stack">${grid}<div class="panel">${searchBar("Nom, hôtel, chambre, confirmation…", [["tous", "En cours et à venir"], ["passe", "Passés"]])}
    <div class="tablewrap"><table><thead><tr><th>Personne</th><th>Hôtel</th><th>Check-in</th><th>Check-out</th><th class="r">Nuits</th><th>Chambre</th><th>Confirmation</th></tr></thead><tbody>${rows.map(x => `<tr class="click ${trActive(x) ? "" : "muted"}" data-a="tr-form" data-id="${x.id}">
      <td><b>${esc(sName(x.staffId))}</b>${demoTag(x)}</td><td>${esc(hotelName(x.hotelId) || "—")}</td><td class="num">${fmtDate(x.checkIn)}</td><td class="num">${fmtDate(x.checkOut)}</td><td class="r num">${nightsOf(x)}</td>
      <td class="mono small">${esc(x.room || "—")}</td><td class="mono small">${esc(x.conf || "—")}${trActive(x) ? "" : ` <span class="chip">Annulé</span>`}</td></tr>`).join("")}</tbody></table>
      ${rows.length ? "" : `<div class="empty">Aucune nuit d'hôtel ${past ? "passée" : "prévue"}.</div>`}</div></div></div>`;
}
const fmtMonth = ym => { try { return new Date(ym + "-01T12:00:00").toLocaleDateString(LANG === "en" ? "en-GB" : "fr-BE", { month: "long", year: "numeric" }); } catch { return ym; } };
ACTIONS["tr-role"] = el => { UI.trRole = el.dataset.k; render(true); };
ACTIONS["tr-month"] = el => { UI.trMonth = ymAdd(UI.trMonth || today().slice(0, 7), +el.dataset.n); render(true); };
function trToBookList() {
  const rows = travelToBook();
  return `<div class="panel"><div class="pad muted small">Jours T (voyage) des 60 prochains jours dans le roster, sans vol enregistré pour la personne ce jour-là, la veille ou le lendemain.</div>
    ${rows.length ? `<div class="tablewrap"><table><thead><tr><th>Date</th><th>Personne</th><th>Fonction</th><th></th></tr></thead><tbody>${rows.map(r => `<tr><td class="num">${fmtDate(r.date)}</td><td><b>${esc(sName(r.staffId))}</b></td><td class="small">${esc(STAFF_FN[staff(r.staffId)?.function] || "")}</td>
      <td class="r">${readOnly ? "" : `${typeof dutyFor === "function" && dutyFor(r.staffId, r.date) ? `<button class="btn sm primary" data-a="duty-open" data-staff="${r.staffId}" data-date="${r.date}">${esc(tr("Open the duty sheet"))}</button>` : `<button class="btn sm primary" data-a="tr-form" data-kind="flight" data-staff="${r.staffId}" data-date="${r.date}">Ajouter le vol</button>`}`}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="empty">Tous les jours de voyage du roster ont un vol.</div>`}</div>`;
}
function trHotelList() {
  const hs = (S.hotels || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  return `<div class="panel"><div class="row-sb pad"><h3 class="np">${plural(hs.length, "hôtel")}</h3>${readOnly ? "" : `<button class="btn primary sm" data-a="hotel-form">Ajouter un hôtel</button>`}</div>
    ${hs.length ? `<div class="tablewrap"><table><thead><tr><th>Hôtel</th><th>Adresse</th><th>Contact</th><th class="r">Tarif</th><th class="r">Ce soir</th></tr></thead><tbody>${hs.map(h => `<tr class="click" data-a="hotel-form" data-id="${h.id}">
      <td><b>${esc(h.name)}</b>${demoTag(h)}</td><td class="small">${esc(h.address || "")}</td><td class="small">${esc(h.contact || "")}${h.phone ? `<div class="muted">${esc(h.phone)}</div>` : ""}${h.email ? `<div class="muted">${esc(h.email)}</div>` : ""}</td>
      <td class="r num">${h.rate ? esc(h.rate + " " + (h.currency || "")) : "—"}</td><td class="r num">${staysOn(today()).filter(x => x.hotelId === h.id).length}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="empty">Aucun hôtel. Ajoutez les hôtels où loge le personnel de la station.</div>`}</div>`;
}
ACTIONS["tr-form"] = el => {
  if (!isOffice() && !el.dataset.id) return;
  const x = S.travel.find(t => t.id === el.dataset.id) || (el.dataset.kind === "hotel" ? { kind: "hotel", status: "booked", staffId: el.dataset.staff || "", checkIn: el.dataset.date || today(), checkOut: addDays(el.dataset.date || today(), 1) }
    : Object.assign({ kind: "flight", status: "booked", staffId: el.dataset.staff || "", date: el.dataset.date || today(), to: el.dataset.staff ? settings().stationCode || "TLV" : "" },
      el.dataset.role === "fs" ? { role: "fs", fsMode: "operated", from: settings().stationCode || "TLV", to: "" } : {}));
  const ro = readOnly || !isOffice(), crew = staffActive().slice().sort(staffSort), hs = (S.hotels || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const f = x.kind === "flight", cls = (S.clients || []).slice().sort(byName);
  let role = x.role === "fs" ? "fs" : "pos", mode = x.fsMode === "covered" ? "covered" : "operated";
  const legs = trLegs(x).map(l => Object.assign({}, l, { files: (l.files || []).slice() }));
  const files = (x.files || []).slice(), costs = (x.costs || []).map(c => Object.assign({}, c, { files: (c.files || []).slice() }));
  const m = modal(`${mHead(f ? (x.id ? "Vol" : "Nouveau vol") : (x.id ? "Nuits d'hôtel" : "Réserver un hôtel"))}<form><div class="body"><fieldset ${ro ? "disabled" : ""} class="plain"><div class="fields">
    ${field("tr-staff", "Personne", x.staffId, { type: "select", required: true, options: [["", "Choisir…"], ...crew.map(p => [p.id, p.name])] })}
    ${f ? `<div class="wide stack" style="grid-column:1/-1"><div class="seg" role="group" aria-label="Section"><button type="button" data-trrole="pos" class="${role === "pos" ? "on" : ""}">Duty Positioning</button><button type="button" data-trrole="fs" class="${role === "fs" ? "on" : ""}">Flying Spanner</button></div>
      <div id="tr-fs" class="fields" ${role === "fs" ? "" : "hidden"}>
        ${field("tr-client", "Customer (operated for)", x.clientId || "", { type: "select", options: [["", "Choose…"], ...cls.map(c => [c.id, chCode(c) ? chCode(c) + " · " + c.name : c.name])] })}${field("tr-reg", "Aircraft registration", x.reg || "", { cls: "mono", ph: "9H-CAZ" })}
        <div class="wide"><div class="seg" role="group" aria-label="Operated or Covered">${Object.entries(FS_MODE).map(([k, [l, d]]) => `<button type="button" data-trmode="${k}" class="${mode === k ? "on" : ""}" title="${esc(d)}">${l}</button>`).join("")}</div>
          <div class="hint" id="tr-mode-h">${esc(FS_MODE[mode][1])}. Always the aircraft's departing flight (not the arrival).</div></div>
        <label class="chk wide" id="tr-alsopos-l"><input type="checkbox" id="tr-alsopos" ${x.alsoPos ? "checked" : ""}> This flight also serves as duty positioning for the technician</label>
        <div class="wide"><b class="small">Flying Spanner Days billed to the customer</b> <span class="small muted">(one full day per day, whatever the number of legs; FS T = travel day to or from the flight)</span>
          <div class="row-g wrap" id="tr-fsdays">${x.id && isFS(x) ? fsDays(x).map(k => `<label class="chk"><input type="checkbox" data-fsday="${k.date}" ${k.bill ? "checked" : ""}> ${fmtDate(k.date)}${k.t ? ` <span class="chip sm fs-chip">FS T</span>` : ""}</label>`).join("") || `<span class="small muted">No day yet.</span>` : `<span class="small muted">Listed here once the flight is saved (flight days, plus the FS T days of the roster).</span>`}</div></div></div></div>
      <div class="f wide" style="grid-column:1/-1"><span>Door-to-door trip, one line per step: taxi, flights, train… (e.g. 🚕 home → BRU, ✈ BRU → MUC, ✈ MUC → BOM). Times are local. The hotel is booked in the Hotel tab.</span><div class="tablewrap"><table class="small tr-legs"><thead><tr><th></th><th>Date</th><th>From</th><th>To</th><th>Airline / company</th><th>Flight No.</th><th>Reg</th><th>Dep.</th><th>Arr.</th><th title="Documents of this leg (Tech Log, GENDEC, boarding pass…)">📎 Leg files</th><th></th></tr></thead><tbody id="tr-legs"></tbody></table></div>
        ${ro ? "" : `<div><button type="button" class="btn sm" data-trladd>+ Connection (next leg)</button> <button type="button" class="btn sm" data-trladd="taxi">+ 🚕 Taxi</button></div>`}</div>
      ${field("tr-pnr", "PNR / réservation", x.pnr, { cls: "mono" })}${field("tr-dir", "Direction", x.dir || "", { type: "select", options: [["", "Automatic (from the station and the PNR)"], ["in", "Coming to the station (green)"], ["out", "Leaving the station (orange)"], ["oin", "Going to an outstation (blue)"], ["oout", "Leaving an outstation (blue)"], ["none", "Neither"]] })}`
      : `${field("tr-hotel", "Hôtel", x.hotelId, { type: "select", required: true, options: [["", hs.length ? "Choisir…" : "Ajoutez d'abord un hôtel (onglet Hôtels)"], ...hs.map(h => [h.id, h.name])] })}${field("tr-in", "Arrivée (check-in)", x.checkIn, { type: "date", required: true })}${field("tr-out", "Départ (check-out)", x.checkOut, { type: "date", required: true })}
      ${field("tr-room", "Chambre", x.room, { cls: "mono" })}${field("tr-conf", "N° de confirmation", x.conf, { cls: "mono" })}`}
    ${isOffice() ? `${field("tr-cost", f ? "Ticket cost" : "Coût", x.cost, { type: "number", step: "0.01" })}${field("tr-cur", "Devise", x.currency || "EUR", { type: "currency" })}
      ${f ? `<div class="row-g wrap" id="tr-tconv" style="grid-column:1/-1" ${(x.currency || "EUR") === "EUR" ? "hidden" : ""}><label class="small">Ticket purchase date <input type="date" id="tr-pdate" value="${esc(x.pdate || x.date || "")}"></label>
        <label class="small">Ticket in EUR <input id="tr-eur" class="mono" value="${esc(x.eur ?? "")}" inputmode="decimal" style="width:100px"></label><span class="small muted" id="tr-eur-h">${x.eur != null && x.eurBy !== "manual" ? `Suggested conversion${x.rate ? ` (1 ${esc(x.currency)} = ${x.rate} EUR, ECB ${esc(x.rateDate || "")})` : ""}` : x.eurBy === "manual" ? "Set by hand" : ""}</span></div>` : ""}` : ""}</div>
    ${field("tr-notes", "Notes", x.notes, { type: "textarea", wide: true })}
    ${f ? `<div class="f wide"><span>Ticket and other attachments</span><div id="tr-files" class="row-g wrap"></div></div>
      ${isOffice() ? `<div class="f wide"><span id="tr-costs-h"></span><div id="tr-costs" class="stack"></div><div><button type="button" class="btn sm" data-trcadd>+ Cost</button></div></div>` : ""}<input type="file" id="tr-up" multiple hidden>` : ""}</fieldset>${f && x.staffId && typeof travelRosterNote === "function" ? travelRosterNote(x) : ""}<div class="err" id="tr-err"></div></div>
    <footer>${x.id && !ro ? `<div class="left"><button type="button" class="btn danger" data-a="tr-del" data-id="${x.id}">Supprimer</button>${trActive(x) ? ` <button type="button" class="btn" data-a="tr-cancel" data-id="${x.id}">Annulé</button>` : ""}</div>` : ""}<button type="button" class="btn" data-close>${ro ? "Fermer" : "Annuler"}</button>${ro ? "" : `<button class="btn primary">Enregistrer</button>`}</footer></form>`, "lg");
  /* pièces jointes du vol (upTo = -1) ou d'un coût (index) */
  let upTo = -1;
  const canUp = !ro && typeof assets !== "undefined" && assets;
  const drawFiles = () => { const b = m.querySelector("#tr-files"); if (!b) return; b.innerHTML = files.map((y, j) => fileThumb(y, ro ? "" : `data-trfdel="${j}"`)).join("") + (canUp ? `<button type="button" class="btn sm" data-trfadd>📎 Attach ticket / file</button><span class="muted small">or drop files here</span>` : files.length ? "" : `<span class="muted small">None</span>`); };
  const drawCosts = () => { const b = m.querySelector("#tr-costs"); if (!b) return;
    m.querySelector("#tr-costs-h").textContent = role === "fs" ? "Flying Spanner costs (rebilled to the customer, with their attachments)" : "Other costs (hotel, taxi, per diem…)";
    b.innerHTML = costs.map((c, i) => `<div class="row-g wrap tr-cost" data-ci="${i}"><select data-ck="what">${TR_COST.map(w => `<option ${w === c.what ? "selected" : ""}>${w}</option>`).join("")}</select>
      <input data-ck="note" value="${esc(c.note || "")}" placeholder="Detail" style="flex:1;min-width:140px"><input data-ck="amount" class="mono" value="${esc(c.amount ?? "")}" placeholder="Amount" inputmode="decimal" style="width:100px">
      ${curInput('data-ck="currency" style="width:90px"', c.currency || val("tr-cur") || "EUR")}
      <span class="tr-conv row-g" ${(c.currency || "EUR") === "EUR" ? "hidden" : ""}><label class="small">Purchase date <input type="date" data-ck="date" value="${esc(c.date || x.date || "")}" style="width:140px"></label>
        <label class="small">EUR <input data-ck="eur" class="mono" value="${esc(c.eur ?? "")}" inputmode="decimal" style="width:90px"></label><span class="small muted tr-conv-h">${c.eur && c.eurBy !== "manual" ? `Suggested conversion${c.rate ? ` (1 ${esc(c.currency)} = ${c.rate} EUR, ECB ${esc(c.rateDate || "")})` : ""}` : c.eurBy === "manual" ? "Set by hand" : ""}</span></span>
      ${c.files.map((y, j) => fileThumb(y, ro ? "" : `data-tcfdel="${j}"`)).join("")}${canUp ? `<button type="button" class="btn sm" data-tcfadd="${i}" title="Attach the receipt">📎</button>` : ""}<button type="button" class="x" data-tcdel="${i}" aria-label="Remove">×</button></div>`).join(""); };
  /* frais dans une autre devise que l'euro : date d'achat, conversion suggérée au taux BCE de ce jour, modifiable à la main */
  const convRow = async i => { const c = costs[i], r = m.querySelector(`[data-ci="${i}"]`); if (!c || !r) return; const cur = curFind(c.currency) || "EUR", box = r.querySelector(".tr-conv"); box.hidden = cur === "EUR";
    if (cur === "EUR" || c.eurBy === "manual") return; const amt = +String(c.amount || "").replace(",", "."); if (!amt) return;
    const fx = await fxRate(cur, c.date || x.date); const h = r.querySelector(".tr-conv-h");
    if (!fx) { h.textContent = "No reference rate found: enter the EUR amount by hand"; return; }
    c.eur = Math.round(amt * fx.rate * 100) / 100; c.rate = Math.round(fx.rate * 1e6) / 1e6; c.rateDate = fx.date; c.eurBy = "auto"; r.querySelector('[data-ck="eur"]').value = c.eur; h.textContent = `Suggested conversion (1 ${cur} = ${c.rate} EUR, ECB ${fx.date})`; };
  const tk = { eurBy: x.eurBy || "", rate: x.rate, rateDate: x.rateDate };
  const convTicket = async () => { const box = m.querySelector("#tr-tconv"); if (!box) return; const cur = curFind(val("tr-cur")) || "EUR"; box.hidden = cur === "EUR";
    if (cur === "EUR" || tk.eurBy === "manual") return; const amt = +String(val("tr-cost") || "").replace(",", "."); if (!amt) return;
    const fx = await fxRate(cur, val("tr-pdate") || val("tr-date")); const h = m.querySelector("#tr-eur-h");
    if (!fx) { h.textContent = "No reference rate found: enter the EUR amount by hand"; return; }
    Object.assign(tk, { eurBy: "auto", rate: Math.round(fx.rate * 1e6) / 1e6, rateDate: fx.date }); m.querySelector("#tr-eur").value = Math.round(amt * fx.rate * 100) / 100; h.textContent = `Suggested conversion (1 ${cur} = ${tk.rate} EUR, ECB ${fx.date})`; };
  if (f && !ro && isOffice()) { ["tr-cost", "tr-cur", "tr-pdate"].forEach(i => m.querySelector("#" + i)?.addEventListener("change", convTicket));
    m.querySelector("#tr-eur")?.addEventListener("input", e => { tk.eurBy = e.target.value.trim() ? "manual" : ""; m.querySelector("#tr-eur-h").textContent = tk.eurBy ? "Set by hand" : ""; }); }
  const drawRole = () => { if (!f) return; m.querySelector("#tr-fs").hidden = role !== "fs"; m.querySelectorAll("[data-trrole]").forEach(b => b.classList.toggle("on", b.dataset.trrole === role));
    m.querySelectorAll("[data-trmode]").forEach(b => b.classList.toggle("on", b.dataset.trmode === mode)); m.querySelector("#tr-mode-h").textContent = FS_MODE[mode][1] + ". Always the aircraft's departing flight (not the arrival).";
    const ap = m.querySelector("#tr-alsopos"); ap.disabled = ro || mode === "covered"; if (mode === "covered") ap.checked = false; m.querySelector("#tr-alsopos-l").style.opacity = mode === "covered" ? .5 : "";
    m.querySelector("header h2").textContent = (x.id ? (role === "fs" ? "Flying Spanner flight" : "Duty Positioning flight") : (role === "fs" ? "New Flying Spanner flight" : "New Duty Positioning flight")); drawCosts(); };
  const drawLegs = () => { const b = m.querySelector("#tr-legs"); if (!b) return; const inp = (i, k, v, a = "") => `<input data-lk="${k}" value="${esc(v || "")}" ${a} ${ro ? "disabled" : ""}>`;
    b.innerHTML = legs.map((l, i) => `<tr data-li="${i}"><td><select data-lk="type" ${ro ? "disabled" : ""} aria-label="Kind">${Object.entries(LEG_T).map(([k, [ic, n]]) => `<option value="${k}" ${legT(l) === k ? "selected" : ""}>${ic} ${n}</option>`).join("")}</select></td><td>${inp(i, "date", l.date, 'type="date" style="width:140px"')}</td><td>${inp(i, "from", l.from, `class="${isAir(l) ? "mono" : ""}" placeholder="${isAir(l) ? "LGG" : "Home"}" style="width:${isAir(l) ? 60 : 110}px"`)}</td><td>${inp(i, "to", l.to, `class="${isAir(l) ? "mono" : ""}" placeholder="${isAir(l) ? "MUC" : "BRU"}" style="width:${isAir(l) ? 60 : 110}px"`)}</td>
      <td>${inp(i, "airline", l.airline, 'style="width:110px"')}</td><td>${isAir(l) ? inp(i, "flightNo", l.flightNo, 'class="mono" placeholder="LH2001" style="width:90px"') : ""}</td><td>${isAir(l) ? inp(i, "reg", l.reg, 'class="mono" placeholder="OO-ACE" title="Aircraft registration (optional)" style="width:80px"') : ""}</td><td>${inp(i, "dep", l.dep, 'class="mono" placeholder="06:00" style="width:64px"')}</td><td>${inp(i, "arr", l.arr, 'class="mono" placeholder="08:10" style="width:64px"')}</td>
      <td class="tr-legf"><div class="row-g wrap">${(l.files || []).map((y, j) => fileThumb(y, ro ? "" : `data-tlfdel="${j}"`)).join("")}${canUp ? `<button type="button" class="btn sm" data-tlfadd="${i}" title="Attach a document to this leg (or drop it on the row)">📎</button>` : !(l.files || []).length ? `<span class="muted">–</span>` : ""}</div></td>
      <td>${!ro && legs.length > 1 ? `<button type="button" class="x" data-trldel="${i}" aria-label="Remove leg">×</button>` : ""}</td></tr>`).join(""); };
  if (f) { drawLegs(); drawFiles(); drawRole();
    const lb = m.querySelector("#tr-legs"), lupd = e => { const r = e.target.closest("[data-li]"); if (r && e.target.dataset.lk) legs[+r.dataset.li][e.target.dataset.lk] = e.target.value; };
    lb.addEventListener("input", lupd); lb.addEventListener("change", e => { lupd(e); if (e.target.dataset.lk === "type") drawLegs(); }); }
  if (ro) return;
  if (f) {
    const addFiles = async (to, fs) => { const add = await uploadFiles(fs); if (!add.length) return; if (typeof to === "string" && to[0] === "L" && legs[+to.slice(1)]) { const l = legs[+to.slice(1)]; (l.files = l.files || []).push(...add); drawLegs(); } else if (to >= 0 && costs[to]) { costs[to].files.push(...add); drawCosts(); } else { files.push(...add); drawFiles(); } toast("File added"); };
    m.querySelector("#tr-up").addEventListener("change", e => { const fs = [...e.target.files]; e.target.value = ""; addFiles(upTo, fs); });
    const cb = m.querySelector("#tr-costs");
    if (cb) { const upd = e => { const r = e.target.closest("[data-ci]"), k = e.target.dataset.ck; if (!r || !k) return; const i = +r.dataset.ci; costs[i][k] = e.target.value;
        if (k === "eur") { costs[i].eurBy = e.target.value.trim() ? "manual" : ""; r.querySelector(".tr-conv-h").textContent = costs[i].eurBy ? "Set by hand" : ""; }
        if (e.type === "change" && ["currency", "amount", "date"].includes(k)) convRow(i); };
      cb.addEventListener("input", upd); cb.addEventListener("change", upd); }
    m.addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; const r = b.closest("[data-ci]");
      if (b.dataset.trrole) { role = b.dataset.trrole; drawRole(); }
      else if (b.hasAttribute("data-trladd")) { const p = legs[legs.length - 1] || {}, tx = b.dataset.trladd === "taxi"; legs.push(Object.assign(tx ? { type: "taxi" } : {}, { date: p.date || "", from: p.to || "", to: "", airline: tx ? "" : p.airline || "", flightNo: "", dep: "", arr: "" })); drawLegs(); }
      else if (b.dataset.trldel != null) { legs.splice(+b.dataset.trldel, 1); drawLegs(); }
      else if (b.dataset.trmode) { mode = b.dataset.trmode; drawRole(); }
      else if (b.hasAttribute("data-trfadd")) { upTo = -1; m.querySelector("#tr-up").click(); }
      else if (b.dataset.trfdel != null) { files.splice(+b.dataset.trfdel, 1); drawFiles(); }
      else if (b.dataset.tlfadd != null) { upTo = "L" + b.dataset.tlfadd; m.querySelector("#tr-up").click(); }
      else if (b.dataset.tlfdel != null) { const lr = b.closest("[data-li]"); if (lr) { legs[+lr.dataset.li].files.splice(+b.dataset.tlfdel, 1); drawLegs(); } }
      else if (b.hasAttribute("data-trcadd")) { costs.push({ id: uid(), what: role === "fs" ? "Hotel" : "Taxi", note: "", amount: "", currency: val("tr-cur") || "EUR", files: [] }); drawCosts(); }
      else if (b.dataset.tcdel != null) { costs.splice(+b.dataset.tcdel, 1); drawCosts(); }
      else if (b.dataset.tcfadd != null) { upTo = +b.dataset.tcfadd; m.querySelector("#tr-up").click(); }
      else if (b.dataset.tcfdel != null && r) { costs[+r.dataset.ci].files.splice(+b.dataset.tcfdel, 1); drawCosts(); } });
    if (canUp) { const zone = e => e.target.closest?.("[data-ci]") || e.target.closest?.("#tr-legs [data-li]") || m.querySelector("#tr-files"), clear = () => m.querySelectorAll(".drop-on").forEach(z => z.classList.remove("drop-on"));
      m.addEventListener("dragover", e => { if (![...(e.dataTransfer?.types || [])].includes("Files")) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; const z = zone(e); if (!z.classList.contains("drop-on")) { clear(); z.classList.add("drop-on"); } });
      m.addEventListener("dragleave", e => { if (!e.relatedTarget || !m.contains(e.relatedTarget)) clear(); });
      m.addEventListener("drop", e => { const fs = [...(e.dataTransfer?.files || [])]; if (!fs.length) return; e.preventDefault(); const z = zone(e); clear(); addFiles(z.dataset.ci != null ? +z.dataset.ci : z.dataset.li != null ? "L" + z.dataset.li : -1, fs); }); }
  }
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault();
    const d = Object.assign(strip(x), { staffId: val("tr-staff"), notes: val("tr-notes"), cost: +val("tr-cost") || 0, currency: val("tr-cur") || "EUR" });
    if (f) { const num = v => +String(v || "").replace(",", ".") || 0;
      if (role === "fs" && !val("tr-client")) { m.querySelector("#tr-err").textContent = "Choose the customer this Flying Spanner flight is operated for."; return; }
      const L = legs.map(l => { const a = isAir(l), up = v => a ? String(v || "").toUpperCase().trim() : String(v || "").trim();
        return Object.assign(a ? {} : { type: legT(l) }, { date: l.date || "", from: up(l.from), to: up(l.to), airline: String(l.airline || "").trim(), flightNo: a ? String(l.flightNo || "").toUpperCase().replace(/\s+/g, "") : "", dep: String(l.dep || "").trim(), arr: String(l.arr || "").trim() }, a && String(l.reg || "").trim() ? { reg: String(l.reg).toUpperCase().replace(/\s+/g, "") } : {}, (l.files || []).length ? { files: l.files } : {}); })
        .filter(l => l.from || l.to || l.flightNo);
      if (!L.length || !L[0].date) { m.querySelector("#tr-err").textContent = "Fill in at least the date and route of the first flight."; return; }
      L.forEach((l, i) => { if (!l.date) l.date = L[i - 1].date; });
      const a = L[0], z = L[L.length - 1];
      Object.assign(d, { legs: L, date: a.date, from: a.from, to: z.to, airline: [...new Set(L.map(l => l.airline).filter(Boolean))].join(" / "), flightNo: L.map(l => l.flightNo).filter(Boolean).join(" / "), dep: a.dep, arr: z.arr, arrDate: z.date, pnr: val("tr-pnr").toUpperCase(), dir: val("tr-dir"),
        role, files, ...(isOffice() ? (() => { const cur = curFind(val("tr-cur")) || "EUR";
          return cur === "EUR" || !+d.cost ? { eur: null, rate: null, rateDate: null, eurBy: null, pdate: null } : { eur: val("tr-eur") === "" ? null : num(val("tr-eur")), rate: tk.rate ?? null, rateDate: tk.rateDate ?? null, eurBy: tk.eurBy || null, pdate: val("tr-pdate") || null }; })() : {}),
        costs: costs.filter(c => num(c.amount) || c.files.length).map(c => { const cur = curFind(c.currency) || "EUR", o = Object.assign(c, { amount: num(c.amount), currency: cur });
          if (cur === "EUR") { delete o.eur; delete o.rate; delete o.rateDate; delete o.eurBy; } else o.eur = String(o.eur ?? "").trim() === "" ? null : num(o.eur); return o; }) });
      if (role === "fs") Object.assign(d, { clientId: val("tr-client"), reg: val("tr-reg").toUpperCase().replace(/\s+/g, ""), fsMode: mode, alsoPos: mode !== "covered" && m.querySelector("#tr-alsopos").checked, fsNoBill: [...m.querySelectorAll("[data-fsday]")].filter(i => !i.checked).map(i => i.dataset.fsday) });
      else { delete d.clientId; delete d.reg; delete d.fsMode; delete d.alsoPos; delete d.fsNoBill; } }
    else { if (val("tr-out") <= val("tr-in")) { m.querySelector("#tr-err").textContent = tr("Le départ doit être après l'arrivée."); return; } Object.assign(d, { hotelId: val("tr-hotel"), checkIn: val("tr-in"), checkOut: val("tr-out"), room: val("tr-room"), conf: val("tr-conf") }); }
    await save("travel", x.id, d); closeModal(); toast(f ? "Vol enregistré" : "Nuits d'hôtel enregistrées");
  };
};
ACTIONS["tr-cancel"] = el => confirmBox("Marquer cette réservation comme annulée ?", async () => { await patch("travel", el.dataset.id, { status: "cancel" }); closeModal(); }, "Annulée");
ACTIONS["tr-del"] = el => confirmBox("Supprimer cette réservation ?", () => remove("travel", el.dataset.id));
ACTIONS["hotel-form"] = el => {
  const h = (S.hotels || []).find(x => x.id === el.dataset.id) || { currency: "USD" };
  const ro = readOnly || !isOffice();
  const m = modal(`${mHead(h.id ? esc(h.name) : "Nouvel hôtel")}<form><div class="body"><fieldset ${ro ? "disabled" : ""} class="plain"><div class="fields">
    ${field("ho-name", "Nom", h.name, { required: true, wide: true })}${field("ho-addr", "Adresse", h.address, { wide: true })}${field("ho-contact", "Contact person", h.contact)}${field("ho-phone", "Téléphone", h.phone)}${field("ho-email", "E-mail", h.email, { type: "email" })}
    ${field("ho-rate", "Tarif par nuit", h.rate, { type: "number", step: "0.01" })}${field("ho-cur", "Devise", h.currency || "EUR", { type: "currency" })}</div>
    ${field("ho-notes", "Notes (contrat, petit-déjeuner, navette…)", h.notes, { type: "textarea", wide: true })}</fieldset></div>
    <footer>${h.id && !ro ? `<div class="left"><button type="button" class="btn danger" data-a="hotel-del" data-id="${h.id}">Supprimer</button></div>` : ""}<button type="button" class="btn" data-close>${ro ? "Fermer" : "Annuler"}</button>${ro ? "" : `<button class="btn primary">Enregistrer</button>`}</footer></form>`);
  if (ro) return;
  m.querySelector("form").onsubmit = async e => { e.preventDefault(); await save("hotels", h.id, Object.assign(strip(h), { name: val("ho-name"), address: val("ho-addr"), contact: val("ho-contact"), phone: val("ho-phone"), email: val("ho-email"), rate: +val("ho-rate") || 0, currency: val("ho-cur"), notes: val("ho-notes") })); closeModal(); toast("Hôtel enregistré"); };
};
ACTIONS["hotel-del"] = el => { const n = trStays().filter(x => x.hotelId === el.dataset.id && trActive(x) && x.checkOut >= today()).length;
  confirmBox(n ? `${plural(n, "réservation")} en cours ou à venir dans cet hôtel. Supprimer quand même ?` : "Supprimer cet hôtel ?", async () => { await remove("hotels", el.dataset.id); closeModal(); }); };

WIDGETS.travel_next = { h: 7, t: "Voyages", ic: "🛫", c: "blue", m: "voyages", size: "m", d: "Prochains vols du personnel, nuits d'hôtel, jours de voyage sans vol.",
  r() { const fut = trFlights().filter(f => trActive(f) && f.date >= today()).sort((a, b) => a.date.localeCompare(b.date)), tb = isOffice() ? travelToBook().length : 0;
    return `<div class="w-stats">${wStat(fut.filter(f => f.date <= addDays(today(), 7)).length, "vols dans 7 j")}${wStat(staysOn(today()).length, "à l'hôtel ce soir")}${isOffice() ? wStat(tb, "à organiser", tb ? "warn" : "") : ""}</div>
      <div class="w-list">${fut.slice(0, 4).map(f => `<div class="list-row"><span><b>${esc(sName(f.staffId))}</b> <span class="mono small muted">${esc(f.from || "?")} → ${esc(f.to || "?")} ${esc(f.flightNo || "")}</span></span><span class="small">${fmtDate(f.date)}</span></div>`).join("") || wEmpty("Aucun vol à venir.")}</div>${wLink("voyages")}`; } };
