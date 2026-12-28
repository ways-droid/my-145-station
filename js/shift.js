"use strict";
/* ======================= SHIFTS ET HANDOVER =======================
   Une fiche par shift (jour 08-20, nuit 20-08, heure de la station), avec les 5 sections du handover Notion
   approuvé par l'autorité : 1. travail non terminé, 2. travail prévu / fait par avion, 3. équipement et matériel,
   4. Station Control (contrôles de fin de shift), 5. manpower et signatures des chefs d'équipe.
   handovers/<AAAA-MM-JJ>-<clé du shift : day, evening, night… selon le découpage> = { date, shift, foreman, extra[], checks{}, out{by,at}, in{by,at} }
   shiftItems/<id> = { ho, kind: todo|visit|equip, … } (une ligne = un document : plusieurs personnes saisissent en même temps)
   Le bouton Notion écrit la page du shift sous la page Notion choisie dans Paramètres (api/notion.php). Rien ici ne remplace la CRS dans AMOS. */
/* découpage des shifts de la station (Paramètres → Shift split) : 2 × 12 h, 3 × 8 h ou personnalisé. L'id d'un shift reste
   <date>-<clé> ; la date est le jour où commence le premier shift du découpage (la nuit de 00:00 en 3 × 8 appartient à la veille).
   Un shift remis garde son horaire d'alors (shDef sur la fiche) : changer le découpage ne touche pas les shifts remis. */
const SHIFT_PRESETS = {
  "2x12": [{ k: "day", name: "Day", code: "D", start: "08:00", end: "20:00" }, { k: "night", name: "Night", code: "N", start: "20:00", end: "08:00" }],
  "3x8": [{ k: "day", name: "Day", code: "D", start: "08:00", end: "16:30" }, { k: "evening", name: "Evening", code: "E", start: "16:00", end: "00:30" }, { k: "night", name: "Night", code: "N", start: "00:00", end: "08:30" }]
};
const SHIFT_LEGACY = { day: { k: "day", name: "Day", code: "D", a: 480, b: 1200 }, evening: { k: "evening", name: "Evening", code: "E", a: 960, b: 1470 }, night: { k: "night", name: "Night", code: "N", a: 1200, b: 1920 } };
const hmMin = s => { const m = /^(\d{1,2}):?(\d{2})$/.exec(String(s || "").trim()); return m ? +m[1] * 60 + +m[2] : null; };
const minHm = m => `${pad(Math.floor(((m % 1440) + 1440) % 1440 / 60))}:${pad(((m % 60) + 60) % 60)}`;
/* liste → définitions avec a / b en minutes depuis minuit du jour du shift (b > a ; un shift après minuit est le lendemain) */
function planDefs(list) {
  const l = (list || []).filter(x => x && x.k && hmMin(x.start) != null && hmMin(x.end) != null); if (!l.length) return null;
  const base = hmMin(l[0].start);
  return l.map(x => { const st = hmMin(x.start), a = base + (st - base + 1440) % 1440, d = (hmMin(x.end) - st + 1440) % 1440 || 1440;
    return { k: String(x.k), name: String(x.name || x.k), code: String(x.code || "").toUpperCase(), start: minHm(st), end: minHm(st + d), a, b: a + d }; }).sort((p, q) => p.a - q.a);
}
let planMemo = ["", null];
function shiftPlan() {
  const p = settings().shiftPlan || {}, key = JSON.stringify(p); if (planMemo[0] === key && planMemo[1]) return planMemo[1];
  const defs = (p.preset === "custom" && planDefs(p.shifts)) || planDefs(SHIFT_PRESETS[p.preset] || SHIFT_PRESETS["2x12"]);
  planMemo = [key, defs]; return defs;
}
const shiftKeys = () => shiftPlan().map(x => x.k);
/* définition d'un shift : celle figée sur la fiche remise, sinon celle du découpage, sinon l'ancien horaire */
function shDefOf(id) {
  const h = hoDoc(id), k = id.slice(11);
  if (h && h.shDef && h.shDef.a != null) return h.shDef;
  const d = shiftPlan().find(x => x.k === k) || SHIFT_LEGACY[k]; if (d) return Object.assign({ start: minHm(d.a), end: minHm(d.b) }, d);
  return { k, name: k, code: "", start: "08:00", end: "20:00", a: 480, b: 1200 };
}
const shDefK = sh => shiftPlan().find(x => x.k === sh) || SHIFT_LEGACY[sh] || { k: sh, name: sh, code: "", a: 480, b: 1200 };
const shTitle = (d, sh) => { const x = shDefOf(hoId(d, sh)); return `${x.name} (${x.start || minHm(x.a)}-${x.end || minHm(x.b)} LT)`; };
/* contrôles du handover approuvé (modifiables dans Paramètres), écrits dans Notion deux par ligne */
const STATION_CHECKS = ["Tool Check Per MOE 2.6.5", "Temp / Humidity Per MOE 2.3.1", "Cleanliness of Office", "Line Vans Cleaned and Restocked"];
const stationChecks = () => { const s = String(settings().stationChecks || "").split("\n").map(x => x.trim()).filter(Boolean); return s.length ? s : STATION_CHECKS; };
const hoId = (date, sh) => `${date}-${sh}`;
const hoDoc = id => S.handovers.find(h => h.id === id);
/* ordre : avions, puis Station, puis Other */
const tgtRank = x => x.target === "station" ? 1 : x.target === "other" ? 2 : 0;
const hoItems = (id, kind) => S.shiftItems.filter(x => x.ho === id && (!kind || x.kind === kind)).sort((a, b) => tgtRank(a) - tgtRank(b) || (a.order || 0) - (b.order || 0) || String(a.arr || "").localeCompare(String(b.arr || "")));
/* shift précédent / suivant dans le découpage (un ancien shift hors découpage est rattaché au shift qui contient son début) */
function prevShift(date, sh) { const ks = shiftKeys(), i = ks.indexOf(sh);
  if (i < 0) { const id = shiftOfUtc(shiftWindow(hoId(date, sh))[0]); return [id.slice(0, 10), id.slice(11)]; }
  return i > 0 ? [date, ks[i - 1]] : [addDays(date, -1), ks[ks.length - 1]]; }
function nextShift(date, sh) { const ks = shiftKeys(), i = ks.indexOf(sh);
  if (i < 0) { const id = shiftOfUtc(shiftWindow(hoId(date, sh))[1] - 60000); return id === hoId(date, sh) ? [addDays(date, 1), ks[0]] : nextShift(id.slice(0, 10), id.slice(11)); }
  return i < ks.length - 1 ? [date, ks[i + 1]] : [addDays(date, 1), ks[0]]; }
/* shift en cours à l'heure de la station (fuseau des paramètres, sinon celui de l'appareil) */
function currentShift() { const id = shiftOfUtc(Date.now()); return [id.slice(0, 10), id.slice(11)]; }
const shiftName = (date, sh) => `${fmtDate(date)} · ${shTitle(date, sh)}`;
const sName = id => staff(id)?.name || "?";
/* contrôle des qualifications d'un avion : au moins un CRS affecté qui a le droit de le signer. Avec la fiche de l'avion
   (section Avions) : Type Rating sur le type, le modèle et le moteur, conditions ET / OU de la fiche, autorisation compagnie.
   Sans fiche : qualifié sur le type, avec I pour un 4X-. */
/* qualifiée sur cet avion : peut signer le CRS (fiche avion : type, modèle, moteur, règle ET/OU ; sans fiche : type, + I pour un 4X-) */
function qualOn(p, reg, acType) {
  if (!p || !acType) return false;
  const ac0 = typeof aircraftOf === "function" ? aircraftOf(reg) : null, ac = ac0 && ac0.acType === acType ? ac0 : null;
  const sp = ac ? acSpec(ac) : { acType, variant: "", engine: "" }, rule = ac ? acRule(ac) : { op: "and", items: /^4X/i.test(reg || "") ? ["I"] : [] };
  try { return canSign(p, sp, rule); } catch { return false; }
}
function visitCheck(v) {
  if (!v.acType) return { ok: true, msg: "" };
  const crs = (v.crs || []).map(staff).filter(Boolean), is4X = /^4X/i.test(v.reg || "");
  if (!crs.length) return { ok: false, msg: "Aucun CRS affecté" };
  const ac0 = typeof aircraftOf === "function" ? aircraftOf(v.reg) : null, ac = ac0 && ac0.acType === v.acType ? ac0 : null;
  const sp = ac ? acSpec(ac) : { acType: v.acType, variant: "", engine: "" }, rule = ac ? acRule(ac) : { op: "and", items: is4X ? ["I"] : [] };
  if (crs.some(p => canSign(p, sp, rule))) return { ok: true, msg: "" };
  const nm = ac ? acName(ac) : v.acType, rt = ruleText(rule);
  if (crs.some(p => trQualif(p, sp, rule).length)) return { ok: false, lvl: "amber", msg: `${normReg(v.reg)} : CRS qualifié ${nm} mais sans autorisation compagnie` };
  if (!crs.some(p => staffTR(p).some(r => r.t === v.acType))) return { ok: false, lvl: "amber", msg: `Aucun CRS qualifié ${v.acType}` };
  if (!ac) return { ok: false, lvl: "amber", msg: `4X- : aucun CRS avec I sur ${v.acType}` };
  return { ok: false, lvl: "amber", msg: `${normReg(v.reg)} : aucun CRS qualifié ${nm}${rt ? " avec " + rt : ""}` };
}
const hoClosed = h => !!(h && h.in && h.in.at);
/* un shift ne peut être remis ni repris que si le shift précédent est entièrement passé (remis ET repris).
   Un shift précédent jamais utilisé (aucune fiche, aucune ligne) ne bloque pas : c'est le début de l'historique.
   Renvoie l'id du shift précédent qui bloque, ou "" */
function prevBlock(id) {
  const me = hoDoc(id); if (me && me.override && me.override.at) return "";      // Override du Station Lead
  const [pd, ps] = prevShift(id.slice(0, 10), id.slice(11)), pid = hoId(pd, ps), P = hoDoc(pid);
  if (P && P.out && P.out.at && P.in && P.in.at) return "";
  if (!P && !S.shiftItems.some(x => x.ho === pid)) return "";
  return pid;
}

/* petit visuel jour / nuit à côté du titre : soleil qui tourne doucement, ou lune et étoiles qui scintillent */
/* jour (début entre 05 h et 14 h), soirée (14 h - 20 h) ou nuit, d'après l'heure de début du shift */
const shPhase = x => { const h = ((x.a % 1440) + 1440) % 1440 / 60; return h >= 5 && h < 14 ? "day" : h >= 14 && h < 20 ? "evening" : "night"; };
function dnBadge(sh, date) {
  const x = date ? shDefOf(hoId(date, sh)) : shDefK(sh), ph = shPhase(x);
  const icon = ph === "day"
    ? `<svg viewBox="0 0 24 24" aria-hidden="true"><g class="dn-rays">${[0, 45, 90, 135, 180, 225, 270, 315].map(a => `<line x1="12" y1="1.8" x2="12" y2="4.6" transform="rotate(${a} 12 12)"/>`).join("")}</g><circle cx="12" cy="12" r="5"/></svg>`
    : ph === "evening"
    ? `<svg viewBox="0 0 24 24" aria-hidden="true"><g class="dn-rays">${[-90, -45, 0, 45, 90].map(a => `<line x1="12" y1="5" x2="12" y2="7.6" transform="rotate(${a} 12 15)"/>`).join("")}</g><path class="dn-sunset" d="M6.5 15a5.5 5.5 0 0 1 11 0z"/><line class="dn-horizon" x1="3" y1="15.5" x2="21" y2="15.5"/><line class="dn-horizon" x1="6" y1="19" x2="18" y2="19"/></svg>`
    : `<svg viewBox="0 0 24 24" aria-hidden="true"><path class="dn-moon" d="M15.5 3.2a8.6 8.6 0 1 0 5.3 13.9A7 7 0 0 1 15.5 3.2z"/><circle class="dn-star s1" cx="19" cy="5" r="1.1"/><circle class="dn-star s2" cx="22" cy="10" r=".8"/><circle class="dn-star s3" cx="16.5" cy="9.5" r=".6"/></svg>`;
  return `<span class="dn-badge ${ph}" title="${esc(x.name)} shift, ${x.start || minHm(x.a)}-${x.end || minHm(x.b)} LT">${icon}<span>${esc(x.name)}</span></span>`;
}

VIEWS.shift = {
  after() { if (typeof wxLoad === "function") wxLoad(); if (SERVER && !FR24) fr24Status().then(s => { if (s && s.configured) { render(true); fr24AutoRun(); } }); else if (SERVER) fr24AutoRun(); if (SERVER && !NOTION) notionStatus().then(s => { if (s && s.configured) render(true); }); if (SERVER && !OD) odStatus(); },
  render() {
    if (!UI.shift) UI.shift = currentShift();
    const [date, sh] = UI.shift, id = hoId(date, sh), h = hoDoc(id) || {}, cur = currentShift(), isCur = cur[0] === date && cur[1] === sh;
    const visits = hoItems(id, "visit"), bad = visits.filter(v => !visitCheck(v).ok).length;
    const top = head("Shift " + dnBadge(sh, date), "Planning des avions et handover : les 5 sections du handover de la station", "",
      `<div class="row-g wrap"><button class="btn sm" data-a="shift-go" data-n="-1" aria-label="Shift précédent">‹</button><b class="rmonth">${esc(shiftName(date, sh))}</b><button class="btn sm" data-a="shift-go" data-n="1" aria-label="Shift suivant">›</button>
        <input type="date" id="shift-date" value="${esc(date)}" aria-label="Date"><div class="seg">${[...shiftKeys(), ...(shiftKeys().includes(sh) ? [] : [sh])].map(k => `<button data-a="shift-sh" data-sh="${k}" class="${k === sh ? "on" : ""}">${esc(shDefOf(hoId(date, k)).name)}</button>`).join("")}</div>
        <a class="btn sm" href="${stnHref("#mur")}" target="_blank" rel="noopener" title="${esc(tr("Plein écran pour la TV du bureau"))}">📺 Station Wall</a><a class="btn sm" href="${stnHref("#fids")}" target="_blank" rel="noopener" title="Arrivals and departures board for the customers, full screen">🛫 Station FIDS</a>
        ${isCur ? `<span class="chip good">Shift en cours</span>` : `<button class="btn sm" data-a="shift-now">Shift en cours</button>`}
        <button class="btn sm" data-a="ho-export" title="ZIP: the full handover (printable, 5 sections) and every attachment of the shift">⬇ Export Handover</button>
        ${h.notion?.url ? `<a class="btn sm" href="${esc(h.notion.url)}" target="_blank" rel="noopener" title="${esc(tr("Envoyé par") + " " + (h.notion.by || "") + " · " + fmtDT(h.notion.at))}">Page Notion ↗</a>` : ""}
        ${NOTION && NOTION.configured && h.date && !readOnly ? `<button class="btn sm" data-a="ho-notion" data-ho="${id}">${h.notion?.url ? "Renvoyer vers Notion" : "Envoyer vers Notion"}</button>` : ""}</div>`);
    const tabsH = (typeof wxBanner === "function" ? wxBanner() : "") + tabs("shift", [["shift", "Shift"], ["briefing", "Briefing"], ["all", "All shifts"]]);
    if (curTab("shift", "shift") === "briefing" && typeof shiftBriefing === "function") return top + tabsH + shiftBriefing(id, date, sh);
    if (curTab("shift", "shift") === "all") return top + tabsH + shiftMonthList(date);
    /* shift vide : aucun avion, aucune ligne Station / Other, aucune tâche ou matériel */
    const noAct = !S.shiftItems.some(x => x.ho === id);
    return top + tabsH +
      (noAct ? `<div class="no-act" role="status"><span aria-hidden="true">∅</span> No activity input for this shift</div>` : "") +
      (prevBlock(id) && !hoClosed(h) && !(h.out && h.out.at) ? `<div class="ho-lockbar" role="status">🔒 ${esc(tr("Ce shift peut être préparé et encodé, mais pas encore remis ni repris : le shift précédent"))} <button class="linkbtn" data-a="shift-go" data-n="-1">${esc(shiftLabel(prevBlock(id)))}</button> ${esc(tr("n'est pas encore remis et repris."))}${canOverrideShift() && !readOnly ? ` <button class="btn sm" data-a="ho-override" title="Station Lead: unlock this shift for handover and take over, recorded in the audit log">Override</button>` : ""}</div>` : "") +
      (h.override && h.override.at ? `<div class="banner warn">⚠ Override by ${esc(h.override.by || "?")} (${fmtDT(h.override.at)}): this shift is unlocked although the previous shift ${esc(h.override.prev ? shiftLabel(h.override.prev) : "")} was not handed over and taken over${h.override.reason ? `. Reason: ${esc(h.override.reason)}` : ""}.${canOverrideShift() && !readOnly && !(h.out && h.out.at) ? ` <button class="btn sm" data-a="ho-override-off">Cancel override</button>` : ""}</div>` : "") +
      (h.out && h.out.at ? (hoLocked(h) ? `<div class="ho-lockbar ho-done" role="status">🔒 ${esc(tr("Shift remis par"))} ${esc(h.out.by || "?")} (${fmtDT(h.out.at)}) : ${esc(tr("plus aucune modification possible."))} ${canReopenShift() && !readOnly ? `<button class="btn sm" data-a="ho-reopen">${esc(tr("Réactiver la modification"))}</button>` : `<span class="small">${esc(tr("Le Station Lead peut le réactiver."))}</span>`}</div>`
        : `<div class="banner warn">✏️ ${esc(tr("Modification réactivée par"))} ${esc(h.reopen.by || "?")} (${fmtDT(h.reopen.at)}). ${!readOnly ? `<button class="btn sm" data-a="ho-relock">${esc(tr("Terminer et reverrouiller"))}</button>` : ""}</div>`) : "") +
      (hoClosed(h) ? `<div class="banner good">Handover terminé : remis par ${esc(h.out?.by || "?")} et repris par ${esc(h.in.by)} (${fmtDT(h.in.at)}).</div>` : "") +
      (bad ? `<div class="banner warn">${plural(bad, "avion")} sans CRS qualifié affecté : voir la section 2.</div>` : "") +
      (typeof shiftSituations === "function" ? shiftSituations() : "") +
      shiftManpower(id, date, sh, h) + (typeof shiftFs === "function" ? shiftFs(id, date, sh) : "") + `<div class="${prevBlock(id) && !hoClosed(h) && !(h.out && h.out.at) ? "ho-locked" : ""}">` + shiftTodo(id, date, sh) + shiftVisits(id) + shiftEquip(id) + (hoEd(id) ? shiftChecks(id, h) + shiftCrew(id, date, sh, h)
        : (shiftChecks(id, h) + shiftCrew(id, date, sh, h)).replace('id="ho-ckn"', 'id="ho-ckn" disabled').replace('id="ho-fm"', 'id="ho-fm" disabled')) + `</div>`;
  }
};
/* tous les shifts d'un mois, une ligne par shift comme la page mensuelle Notion (« TLV - NOV 2026 ») ; un clic ouvre le shift */
const MON3 = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const STATION_FLAG = { TLV: "🇮🇱", ETM: "🇮🇱", HFA: "🇮🇱", LGG: "🇧🇪", BRU: "🇧🇪", CRL: "🇧🇪", MLA: "🇲🇹" };
function shiftMonthList(date) {
  const ym = UI.shiftMonth || date.slice(0, 7), [y, m] = ym.split("-").map(Number), days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const st = stationIata(), flag = STATION_FLAG[st] || "✈", cur = currentShift(), sel = UI.shift || cur;
  const rows = [];
  for (let d = 1; d <= days; d++) { const ds0 = `${ym}-${String(d).padStart(2, "0")}`;
    /* shifts du découpage, plus les shifts remis d'un ancien découpage qui ont des données */
    const ks = [...shiftKeys(), ...S.handovers.filter(h => h.id.slice(0, 10) === ds0 && !shiftKeys().includes(h.id.slice(11)) && h.out && h.out.at).map(h => h.id.slice(11))].sort((p, q) => shKey(hoId(ds0, p)).localeCompare(shKey(hoId(ds0, q))));
    for (const sh of ks) {
    const ds = ds0, id = hoId(ds, sh), sd = shDefOf(id), h = hoDoc(id) || {}, n = hoItems(id, "visit").length;
    const empty = !S.shiftItems.some(x => x.ho === id) && shKey(id) <= shKey(hoId(...cur));
    const state = hoClosed(h) ? ["good", "Handed over and received"] : h.out && h.out.at ? ["warn", "Handed over · not received"] : n || (h.checks && Object.keys(h.checks).length) ? ["info", "In progress"] : null;
    const isCur = cur[0] === ds && cur[1] === sh, isSel = sel[0] === ds && sel[1] === sh;
    rows.push(`<button type="button" class="sm-row${isCur ? " cur" : ""}${isSel ? " sel" : ""}" data-a="shift-open" data-d="${ds}" data-sh="${sh}"><span class="sm-flag" aria-hidden="true">${flag}</span>
      <span class="sm-t">${String(d).padStart(2, "0")} ${MON3[m - 1]} ${String(y).slice(2)} ${esc(sd.name.toUpperCase())} HANDOVER ${sd.start || minHm(sd.a)}LT TO ${sd.end || minHm(sd.b)}LT</span>
      ${isCur ? `<span class="chip sm good">Current shift</span>` : ""}${n ? `<span class="chip sm">${n} aircraft</span>` : ""}${state ? `<span class="chip sm ${state[0]}">${state[1]}</span>` : ""}${empty ? `<span class="chip sm no-act-chip">No activity</span>` : ""}${h.notion?.url ? `<span class="chip sm" title="Sent to Notion">Notion ✓</span>` : ""}</button>`);
  } }
  return `<div class="card sm-card"><div class="row-g wrap sm-head"><button class="btn sm" data-a="shift-month" data-n="-1" aria-label="Previous month">‹</button><h2 class="sm-title">${esc(st || "STATION")} - ${MON3[m - 1]} ${y}</h2><button class="btn sm" data-a="shift-month" data-n="1" aria-label="Next month">›</button>
    ${ym !== cur[0].slice(0, 7) ? `<button class="btn sm" data-a="shift-month" data-n="0">This month</button>` : ""}</div><div class="sm-list">${rows.join("")}</div></div>`;
}
ACTIONS["shift-month"] = el => { const n = +el.dataset.n, base = UI.shiftMonth || (UI.shift || currentShift())[0].slice(0, 7);
  if (!n) UI.shiftMonth = currentShift()[0].slice(0, 7); else { const [y, m] = base.split("-").map(Number), d = new Date(Date.UTC(y, m - 1 + n, 1)); UI.shiftMonth = d.toISOString().slice(0, 7); }
  render(true); };
ACTIONS["shift-open"] = el => { UI.shift = [el.dataset.d, el.dataset.sh]; UI.shiftMonth = null; UI.shiftPinned = true; UI.tab.shift = "shift"; render(true); window.scrollTo(0, 0); };

/* shift remis (out) : verrouillé pour tous tant que le Station Lead (ou un Shift Foreman qu'il autorise) ne le réactive pas */
const hoLocked = h => !!(h && h.out && h.out.at && !(h.reopen && h.reopen.at));
const canReopenShift = () => { if (isAdmin()) return true; const p = typeof meStaff === "function" ? meStaff() : null; return !!p && (p.function === "lead" || (p.function === "foreman" && !!settings().reopenForemen)); };
const hoEd = id => !readOnly && !hoLocked(hoDoc(id)) && (!hoClosed(hoDoc(id)) || isOffice());
function lockCardShell() {
  const p = typeof meStaff === "function" ? meStaff() : null; if (!SERVER || !(isAdmin() || (p && p.function === "lead"))) return "";
  return `<div class="panel" style="max-width:820px;margin-bottom:16px"><div class="pad stack"><h3 class="np">${esc(tr("Shifts remis"))}</h3>
    <div class="muted small">${esc(tr("Un shift remis est verrouillé. Le Station Lead peut le réactiver ; cette option permet aussi aux Shift Foremen de le faire."))}</div>
    <label class="chk line"><input type="checkbox" data-a="lock-deleg" ${settings().reopenForemen ? "checked" : ""}> ${esc(tr("Autoriser les Shift Foremen à réactiver un shift remis"))}</label></div></div>`;
}
ACTIONS["lock-deleg"] = async el => { try { await patch("settings", "company", { reopenForemen: el.checked }); toast(el.checked ? "Shift Foremen autorisés" : "Réservé au Station Lead"); } catch (e) { el.checked = !el.checked; toast(tr(e.message)); } };
/* Override : le Station Lead (ou un administrateur) débloque un shift dont le shift précédent n'est pas remis et repris */
const canOverrideShift = () => { if (isAdmin()) return true; const p = typeof meStaff === "function" ? meStaff() : null; return !!p && p.function === "lead"; };
ACTIONS["ho-override"] = () => { const id = hoId(...UI.shift), pb = prevBlock(id); if (!pb || !canOverrideShift()) return;
  const m = modal(`${mHead("Override")}<form><div class="body stack"><div>Unlock <b>${esc(shiftLabel(id))}</b> for handover and take over, although <b>${esc(shiftLabel(pb))}</b> is not handed over and taken over yet. Your name and the time are recorded in the shift and the audit log.</div>
    ${field("ov-reason", "Reason", "", { type: "textarea", wide: true, ph: "e.g. previous shift not used in the tool" })}</div>
    <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Override</button></footer></form>`);
  m.querySelector("form").onsubmit = async e => { e.preventDefault(); await hoPatch(id, { override: { by: meName(), at: new Date().toISOString(), prev: pb, reason: val("ov-reason").trim().slice(0, 300) } }); closeModal(); toast("Shift unlocked"); render(true); }; };
ACTIONS["ho-override-off"] = () => confirmBox("Cancel the override? The shift is locked again until the previous shift is handed over and taken over.", async () => { await hoPatch(hoId(...UI.shift), { override: null }); render(true); }, "Cancel override");
ACTIONS["ho-reopen"] = () => { const id = hoId(...UI.shift);
  confirmBox(esc(tr("Réactiver la modification de ce shift remis ? L'action est tracée dans l'historique.")), async () => { await hoPatch(id, { reopen: { by: meName(), at: new Date().toISOString() } }); render(true); }, tr("Réactiver")); };
ACTIONS["ho-relock"] = async () => { await hoPatch(hoId(...UI.shift), { reopen: null }); toast("Shift verrouillé"); render(true); };
const sec = (n, title, sub, actions, body) => `<section class="panel ho-sec"><div class="pad row-sb"><div><h3><span class="ho-n">${n}</span>${title}</h3>${sub ? `<div class="muted small">${sub}</div>` : ""}</div><div class="row-g">${actions || ""}</div></div>${body}</section>`;

/* 1. travail non terminé */
function shiftTodo(id, date, sh) {
  const rows = hoItems(id, "todo"), ed = hoEd(id), pid = hoId(...prevShift(date, sh));
  const prevOpen = [...hoItems(pid, "todo").filter(x => !x.done), ...hoItems(pid, "visit").filter(v => v.open)].filter(x => !rows.some(r => r.from === x.id));
  return sec(1, "Travail non terminé", "Ce qui reste à faire, repris par le shift suivant.", ed ? `${prevOpen.length ? `<button class="btn sm" data-a="todo-carry" data-id="${id}" data-prev="${pid}">Reprendre du shift précédent (${prevOpen.length})</button>` : ""}<button class="btn sm" data-a="todo-form" data-ho="${id}">Ajouter</button>` : "",
    rows.length ? `<div class="tablewrap"><table><thead><tr><th style="width:40px"></th><th>Avion</th><th>Travail</th><th>Remarque</th></tr></thead><tbody>${rows.map(x => `<tr class="${ed ? "click" : ""} ${x.done ? "muted" : ""}" ${ed ? `data-a="todo-form" data-ho="${id}" data-id="${x.id}"` : ""}>
      <td><input type="checkbox" data-a="todo-done" data-id="${x.id}" ${x.done ? "checked" : ""} ${ed ? "" : "disabled"} aria-label="Fait"></td><td class="mono"><b>${esc(x.reg || "")}</b></td><td class="pre">${x.unc ? `<span class="chip sm bad unc-chip">${esc(tr("Uncompleted maintenance task"))}</span> ` : ""}${esc(x.text || "")}${x.unc && x.visitRef && S.shiftItems.some(y => y.id === x.visitRef) ? ` <button class="linkbtn small" data-a="visit-form" data-ho="${id}" data-id="${x.visitRef}">${esc(tr("Tech Log de l'avion"))} ↗</button>` : ""}</td><td class="small">${esc(x.note || "")}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="pad muted">Rien en attente.</div>`);
}
ACTIONS["todo-form"] = el => {
  const x = S.shiftItems.find(i => i.id === el.dataset.id) || { kind: "todo", ho: el.dataset.ho };
  const m = modal(`${mHead(x.id ? "Travail non terminé" : "Nouveau travail non terminé")}<form><div class="body"><div class="fields">
    ${field("td-reg", "Immatriculation", x.reg, { cls: "mono", ph: "9H-ABC" })}${field("td-text", "Travail à faire", x.text, { type: "textarea", wide: true, required: true })}${field("td-note", "Remarque", x.note, { wide: true })}</div></div>
    <footer>${x.id ? `<div class="left"><button type="button" class="btn danger" data-a="item-del" data-id="${x.id}">Supprimer</button></div>` : ""}<button type="button" class="btn" data-close>Annuler</button><button class="btn primary" ${dis()}>Enregistrer</button></footer></form>`);
  m.querySelector("form").onsubmit = async e => { e.preventDefault(); await save("shiftItems", x.id, Object.assign(strip(x), { reg: val("td-reg").toUpperCase(), text: val("td-text"), note: val("td-note"), order: x.order || Date.now() })); closeModal(); };
};
document.addEventListener("change", e => { const t = e.target; if (t.dataset && t.dataset.a === "todo-done") patch("shiftItems", t.dataset.id, { done: t.checked }); });
ACTIONS["todo-done"] = () => { };
ACTIONS["todo-carry"] = async el => {
  const id = el.dataset.id, pid = el.dataset.prev, have = hoItems(id, "todo").map(r => r.from);
  const src = [...hoItems(pid, "todo").filter(x => !x.done).map(x => ({ reg: x.reg, text: x.text, note: x.note, from: x.id })),
    ...hoItems(pid, "visit").filter(v => v.open).map(v => ({ reg: v.reg, text: v.openText || v.planned || "", note: v.notes || "", from: v.id }))].filter(x => !have.includes(x.from));
  for (const [i, x] of src.entries()) await save("shiftItems", null, Object.assign({ kind: "todo", ho: id, order: Date.now() + i }, x));
  toast(plural(src.length, "travail repris", "travaux repris"));
};
/* un avion sur plusieurs shifts : ses lignes vides des autres shifts partent avec lui ; celles avec du travail restent */
/* supprimer une ligne (avion, travail à reprendre, équipement) : confirmation dans la fiche même, sans la fermer.
   Un avion sur plusieurs shifts : ses lignes vides des autres shifts partent avec lui ; celles avec du travail restent */
ACTIONS["item-del"] = el => {
  const v = S.shiftItems.find(x => x.id === el.dataset.id), g = v && v.kind === "visit" ? visitGroup(v).filter(x => x.id !== v.id) : [];
  const msg = v && v.kind === "visit" ? `${esc(tr("Êtes-vous sûr de vouloir supprimer l'avion"))} <b>${esc(v.reg || "")}</b> ${esc(tr("de ce shift ?"))} ${esc(tr("Le Tech Log de ce shift sera perdu."))}${g.length ? " " + esc(tr("Ses lignes vides des autres shifts sont aussi retirées ; celles où du travail est encodé restent.")) : ""}`
    : esc(tr("Êtes-vous sûr de vouloir supprimer cette ligne ?"));
  const linked = v && v.kind === "visit" ? S.shiftItems.filter(x => x.kind === "equip" && x.visitId === v.id && x.taskId && !x.item) : [];
  const go = async () => { await remove("shiftItems", el.dataset.id); for (const x of [...g.filter(x => !hasWork(x)), ...linked]) await remove("shiftItems", x.id); closeModal(); toast("C'est fait"); };
  const box = el.closest(".left");
  if (!box) return confirmBox(msg, go);
  box.innerHTML = `<span class="tl-sure">${msg} <button type="button" class="btn sm" data-dno>${esc(tr("Non"))}</button> <button type="button" class="btn sm danger" data-dyes>${esc(tr("Oui, supprimer"))}</button></span>`;
  box.querySelector("[data-dyes]").onclick = go;
  box.querySelector("[data-dno]").onclick = () => { box.innerHTML = `<button type="button" class="btn danger" data-a="item-del" data-id="${esc(el.dataset.id)}">${esc(tr("Supprimer"))}</button>`; };
};

/* ---- avion sur plusieurs shifts ----
   Une escale = un groupe de lignes (une par shift, même visitId = id de la première ligne). Les données de l'escale
   (immatriculation, type, ARR, DEP et leurs dates UTC, vol) sont recopiées sur toutes les lignes du groupe ; le travail
   (CRS, mécanos, prévu, fait, MHRS, ATL…) appartient au shift de sa ligne et ne se modifie que depuis ce shift. */
const VISIT_SHARED = ["reg", "acType", "clientId", "arr", "dep", "arrDate", "depDate", "flight", "flightAuto", "stand"];
const visitGid = v => v.visitId || v.id;
const visitGroup = v => S.shiftItems.filter(x => x.kind === "visit" && visitGid(x) === visitGid(v));
/* clé de tri d'un shift : date + minute de début */
const shKey = id => id.slice(0, 10) + String(shDefK(id.slice(11)).a).padStart(4, "0");
/* rotation non couverte par CHT (case décochée et « Covered by » rempli) : grisée, inactive, ne bloque pas la remise */
/* avion au sol à la station : arrivé (ATA saisie ou atterrissage Flightradar24) et pas encore reparti */
const onGround = v => { if (!v.reg || (v.chtOff && String(v.chtBy || "").trim())) return false; const r = v.fr24 ? fr24Rot(v) : null;
  const landed = !!v.ata || !!(r && r.arr && !r.arr.eta && r.arr.ms != null), gone = !!v.atd || !!(r && r.dep); return landed && !gone; };
const groundTag = v => onGround(v) ? `<div class="gnd-tag">GROUND${v.stand ? " PK " + esc(v.stand) : ""}</div>` : "";
const visitOff = v => !!(v.chtOff && String(v.chtBy || "").trim());
/* ligne du shift qui n'est pas un avion : tâches de la station (Station) ou autres (Other) ; pas de vol, de LogBook ni de Flightradar24 */
const NONAC = { station: "Station", other: "Other" };
const visitNonAc = v => !!(v && NONAC[v.target]);
const hasWork = v => !!((v.tasks || []).length || (v.crs || []).length || (v.mech || []).length || v.planned || v.done || v.notes || v.mhrs || v.atl || v.cht || v.chtOff || (v.scans || []).length);
/* shift (id) qui contient un instant UTC, à l'heure de la station */
function shiftOfUtc(ms) {
  let date = iso(new Date(ms));
  try { const tz = stationTz(); const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz || undefined, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    date = `${p.year}-${p.month}-${p.day}`; } catch { }
  let best = null, bt = -Infinity;
  for (const d of [date, addDays(date, -1), addDays(date, -2)]) for (const x of shiftPlan()) { const t = stationUtcM(d, x.a); if (t <= ms && t > bt) { bt = t; best = hoId(d, x.k); } }
  return best || hoId(date, shiftKeys()[0]);
}
const hmOk = s => /^([01]?\d|2[0-3]):?([0-5]\d)$/.test(String(s || "").trim());
const hmNorm = s => { const m = /^([01]?\d|2[0-3]):?([0-5]\d)$/.exec(String(s || "").trim()); return m ? `${pad(+m[1])}:${m[2]}` : ""; };
const atUtc = (date, hm) => Date.parse(`${date}T${hmNorm(hm)}:00Z`);
/* instants UTC d'arrivée et de départ d'une escale. Sans date : l'ARR est l'heure qui tombe dans le shift (ou juste avant),
   le DEP la première occurrence après l'arrivée (23:00 → 05:00 = le lendemain). Les heures FR24 sont montrées à part (fr24Times). */
function visitTimes(v, ho) {
  const [a, b] = shiftWindow(ho || v.ho); let arr = null, dep = null;
  if (hmOk(v.arr)) { if (v.arrDate) arr = atUtc(v.arrDate, v.arr);
    else { const d0 = new Date(a).toISOString().slice(0, 10); arr = [d0, addDays(d0, 1), addDays(d0, -1)].map(d => atUtc(d, v.arr)).find(t => t >= a - 6 * 3600000 && t <= b) ?? atUtc(d0, v.arr); } }
  if (hmOk(v.dep)) { if (v.depDate) dep = atUtc(v.depDate, v.dep);
    else { const from = arr ?? a, d0 = new Date(from).toISOString().slice(0, 10); dep = [d0, addDays(d0, 1), addDays(d0, 2)].map(d => atUtc(d, v.dep)).find(t => t >= from) ?? null; } }
  return { arr, dep };
}
/* shifts couverts par l'escale : du shift de la ligne (ou de l'arrivée, si plus tôt) au shift du départ, 30 au plus */
function visitShifts(v) {
  const t = visitTimes(v), out = [];
  let cur = v.ho; if (t.arr != null) { const s = shiftOfUtc(t.arr); if (shKey(s) < shKey(cur)) cur = s; }
  const end = t.dep != null ? shiftOfUtc(t.dep) : v.ho;
  for (let i = 0; i < 30 && shKey(cur) <= shKey(end); i++) { out.push(cur); const [d, sh] = nextShift(cur.slice(0, 10), cur.slice(11)); cur = hoId(d, sh); }
  return out.length ? out : [v.ho];
}
/* après l'enregistrement d'une ligne : données de l'escale recopiées sur le groupe, lignes créées sur les shifts couverts,
   lignes vides retirées des shifts qui ne sont plus couverts (une ligne avec du travail est gardée) */
async function visitSync(v) {
  if (hmOk(v.arr) && !v.arrDate) { const t = visitTimes(v); if (t.arr != null) { v = Object.assign({}, v, { arrDate: new Date(t.arr).toISOString().slice(0, 10) }); await patch("shiftItems", v.id, { arrDate: v.arrDate }); } }
  const gid = visitGid(v), shared = Object.fromEntries(VISIT_SHARED.map(k => [k, v[k] ?? ""])), want = visitShifts(v);
  const group = S.shiftItems.filter(x => x.kind === "visit" && visitGid(x) === gid && x.id !== v.id);
  for (const x of group) {
    if (!want.includes(x.ho) && !hasWork(x)) { await remove("shiftItems", x.id); continue; }
    if (VISIT_SHARED.some(k => (x[k] ?? "") !== shared[k]) || x.visitId !== gid) await patch("shiftItems", x.id, Object.assign({ visitId: gid }, shared));
  }
  for (const ho of want) if (ho !== v.ho && !group.some(x => x.ho === ho))
    await save("shiftItems", `${gid}_${ho}`, Object.assign({ kind: "visit", ho, visitId: gid, crs: [], mech: [], order: v.order || Date.now() }, shared));
  if (!v.visitId && want.length > 1) await patch("shiftItems", v.id, { visitId: gid });
}
/* avion créé ou modifié ailleurs que dans le formulaire (Huginn, Flightradar24, autre appareil) : les shifts couverts par
   l'escale (heures Z converties à l'heure de la station) reçoivent leur ligne. Identifiant fixe par shift : deux appareils
   qui réparent en même temps écrivent la même ligne, sans doublon. Les shifts remis (verrouillés) ne sont pas touchés. */
let healT = null, healing = false;
const visitHealSoon = () => { clearTimeout(healT); healT = setTimeout(visitHeal, 1500); };
async function visitHeal() {
  if (healing || readOnly || mode !== "db" || !S.loaded.shiftItems || !S.loaded.handovers) return;
  healing = true;
  try {
    const lim = addDays(today(), -10), groups = new Map();
    for (const x of S.shiftItems) if (x.kind === "visit" && x.ho >= lim) { const g = visitGid(x); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(x); }
    for (const [g, rows] of groups) {
      const src = rows.slice().sort((a, b) => shKey(a.ho).localeCompare(shKey(b.ho)))[0];
      if (!hmOk(src.arr) && !hmOk(src.dep)) continue;
      const shared = Object.fromEntries(VISIT_SHARED.map(k => [k, src[k] ?? ""]));
      const missing = visitShifts(src).filter(ho => !rows.some(r => r.ho === ho) && hoEd(ho) && !S.shiftItems.some(x => x.id === `${g}_${ho}`));
      for (const ho of missing) { try { await db.collection("shiftItems").doc(`${g}_${ho}`).set(Object.assign({ kind: "visit", ho, visitId: g, crs: [], mech: [], order: src.order || Date.now() }, shared)); } catch (e) { } }
      if (missing.length && !src.visitId) { try { await db.collection("shiftItems").doc(src.id).update({ visitId: g }); } catch (e) { } }
    }
  } finally { healing = false; }
}
const shiftLabel = ho => shiftName(ho.slice(0, 10), ho.slice(11));
/* code IATA de la station (paramètres ; TLV si non renseigné) */
const stationIata = () => (settings().stationCode || "TLV").toUpperCase();
/* état FR24 de l'avion : en vol (bleu) ou posé à la station (vert) */
function regState(v) {
  const r = fr24Rot(v); if (!r) return "";
  if (r.live) return "reg-air";
  return r.arr && !r.dep ? "reg-in" : "";
}
/* rotation FR24 de la ligne : le vol en cours vers la station (ETA) prime ; sinon l'atterrissage à la station pendant le shift
   (ou dans les 12 h avant) et le décollage de la station qui suit. Les vols plus anciens (nuit passée…) sont ignorés. */
function fr24Rot(v) {
  const f = v.fr24; if (!f) return null;
  const st = stationIata(), [a, b] = shiftWindow(v.ho), ms = iso => { const x = Date.parse(iso || ""); return isNaN(x) ? null : x; };
  const r = { arr: null, dep: null, live: !!f.live };
  if (f.live && f.live.to === st) { r.arr = { ms: ms(f.live.eta), fl: f.live.flight || "", eta: true }; return r; }
  const lands = [f.arr && { ms: ms(f.arr.at), fl: f.arr.flight || "" }, f.last && f.last.to === st && { ms: ms(f.last.landed), fl: f.last.flight || "" }]
    .filter(x => x && x.ms != null && x.ms >= a - 12 * 3600000 && x.ms <= b).sort((x, y) => y.ms - x.ms);
  r.arr = lands[0] || null;
  const d = f.dep && ms(f.dep.at);
  if (d != null && (r.arr ? d > r.arr.ms : d >= a && d <= b + 12 * 3600000)) r.dep = { ms: d, fl: f.dep.flight || "" };
  return r;
}
function fr24Times(v) {
  const r = fr24Rot(v); if (!r) return "";
  const hm = x => utcHM(new Date(x).toISOString()) + "Z";
  const arr = r.arr && r.arr.ms != null ? (r.arr.eta ? "ETA " : "") + hm(r.arr.ms) : "", dep = r.dep ? hm(r.dep.ms) : "";
  const fl = [r.arr && r.arr.fl, r.dep && r.dep.fl].filter(Boolean).filter((x, i, l) => l.indexOf(x) === i).join(" / ");
  /* valeur non trouvée chez FR24 : en magenta */
  const nf = `<span class="fr-nf" title="${esc(tr("Non trouvé chez Flightradar24"))}">${esc(tr("non trouvé"))}</span>`;
  /* avion pas encore reparti : FR24 ne connaît pas encore le vol retour, ce n'est pas une erreur */
  const dnf = r.arr && !r.dep ? `<span class="muted" title="Flightradar24 only knows a departure once the aircraft has left">DEP not yet known</span>` : nf;
  if (!fl && !arr && !dep) return `<div class="fr-t fr-none" title="Flightradar24: no recent flight for this registration">FR24: no flight</div>${fidsTimes(v)}`;
  return `<div class="fr-t" title="${esc(tr("Heures Flightradar24 (réelles, ou estimée en vol)"))}">FR24 ${fl ? esc(fl) : `<span class="fr-nf">${esc(tr("vol ?"))}</span>`} · ${arr ? esc(arr) : nf} / ${dep ? esc(dep) : dnf}</div>${fidsTimes(v)}`;
}
/* Live times. A real or estimated time (ATA / ATD, Flightradar24 landing, take-off or ETA in flight) replaces the planned
   ARR / DEP typed by hand when they differ by 10 min or more: the planned time is then "outdated" and shown struck through.
   A live time more than 24 h away from the planned one is another rotation and is ignored. */
const LIVE_MIN = 10 * 60000;
function visitLive(v) {
  const t = visitTimes(v), r = visitNonAc(v) ? null : fr24Rot(v), base = shiftWindow(v.ho)[0];
  const near = (hm, ref) => { if (!hmOk(hm)) return null; const b = ref ?? base, d0 = new Date(b).toISOString().slice(0, 10);
    return [addDays(d0, -1), d0, addDays(d0, 1)].map(d => atUtc(d, hm)).sort((x, y) => Math.abs(x - b) - Math.abs(y - b))[0]; };
  const one = (man, act, fr) => {
    let at = null, src = "";
    if (!visitNonAc(v) && hmOk(act)) { at = near(act, man ?? (fr && fr.ms)); src = "act"; }
    else if (fr && fr.ms != null) { at = fr.ms; src = fr.eta ? "eta" : "act"; }
    if (at == null || (man != null && Math.abs(at - man) > 24 * 3600000)) return { at: man, man, live: false, stale: false, delta: 0, src: "" };
    const delta = man != null ? at - man : 0, stale = man != null && Math.abs(delta) >= LIVE_MIN;
    return { at, man, live: man == null || stale, stale, delta, src };
  };
  /* no FR24 arrival: the official schedule's actual or estimated arrival (AeroDataBox) */
  const c = !visitNonAc(v) && v.sched && !v.sched.none ? v.sched : null, cms = c && Date.parse(c.ata || c.eta || "");
  const arrFr = r && r.arr && r.arr.ms != null ? r.arr : c && !isNaN(cms) && (c.ata || c.eta && c.eta !== c.sta) ? { ms: cms, eta: !c.ata, sched: true } : null;
  const arr = one(t.arr, v.ata, arrFr), dep = one(t.dep, v.atd, r && r.dep);
  if (arrFr && arrFr.sched && arr.src && !hmOk(v.ata)) arr.src = c.ata ? "sact" : "seta";
  /* a live arrival after the planned departure pushes the departure: it is unknown until a new one is entered */
  if (arr.live && dep.at != null && !dep.live && arr.at >= dep.at) dep.pushed = true;
  return { arr, dep };
}
/* +5h45 / −0h20 : gap between the live time and the planned time */
const liveDelta = ms => { const m = Math.round(Math.abs(ms) / 60000); return (ms < 0 ? "−" : "+") + Math.floor(m / 60) + "h" + pad(m % 60); };
/* official schedule of the arrival flight (AeroDataBox via RapidAPI): v.sched = { fl, date, status, sta, eta, ata, term, gate, at } (UTC ISO) */
async function schedRun(id, vs) {
  const cur = vs.map(v => S.shiftItems.find(x => x.id === v.id) || v).filter(v => v.flight && !visitNonAc(v));
  const q = cur.map(v => { const t = visitTimes(v); return { v, flight: String(v.flight).replace(/\s+/g, "").toUpperCase(), date: v.arrDate || (t.arr != null ? new Date(t.arr).toISOString().slice(0, 10) : id.slice(0, 10)) }; });
  if (!q.length) return;
  const r = await API.call("POST", "fr24/schedules", { items: q.map(x => ({ flight: x.flight, date: x.date })) }); if (r.off) return;
  for (const x of q) { const k = `${fidsNorm(x.flight) || x.flight}|${x.date}`, a = (r.items || {})[k] ?? (r.items || {})[`${x.flight}|${x.date}`]; if (a === undefined) continue;
    const A = a && a.arrival || {}, sc = a ? { fl: x.flight, date: x.date, status: a.status || "", sta: A.scheduled_utc || "", eta: A.estimated_utc || A.predicted_utc || "", ata: A.actual_runway_utc || A.actual_utc || "", term: A.terminal || "", gate: A.gate || "", at: new Date().toISOString() } : { fl: x.flight, date: x.date, none: true, at: new Date().toISOString() };
    const old = x.v.sched || {}; if (["status", "sta", "eta", "ata", "gate", "none"].some(k2 => (old[k2] || "") !== (sc[k2] || "")) || old.fl !== sc.fl) await patch("shiftItems", x.v.id, { sched: sc }); }
  if ((r.errors || []).length) FR24ERR = [FR24ERR, ...r.errors].filter(Boolean).join(" · ");
}
/* "SCHED 5C770 · STA 09:10Z · ETA 09:57Z +0h47 · Delayed · gate B4" */
function schedTimes(v) {
  const c = v.sched; if (!c || c.none || !c.sta && !c.eta && !c.ata) return "";
  const hm = iso => iso ? utcHM(iso) + "Z" : "", d = c.sta && (c.ata || c.eta) ? Date.parse(c.ata || c.eta) - Date.parse(c.sta) : 0;
  return `<div class="sc-t" title="Official schedule (AeroDataBox), updated ${esc(fmtDT(c.at))}">SCHED ${esc(c.fl)}${c.sta ? ` · STA ${esc(hm(c.sta))}` : ""}${c.ata ? ` · ATA <b>${esc(hm(c.ata))}</b>` : c.eta ? ` · ETA <b>${esc(hm(c.eta))}</b>` : ""}${Math.abs(d) >= LIVE_MIN ? ` <span class="lv-d ${d > 0 ? "late" : "early"}">${esc(liveDelta(d))}</span>` : ""}${c.status ? ` · ${esc(c.status)}` : ""}${c.gate ? ` · gate ${esc(c.gate)}` : ""}</div>`;
}
const liveSrc = x => ({ eta: "Flightradar24 estimate (aircraft in flight)", act: "actual time (Flightradar24 or entered by hand)", seta: "airline estimate (official schedule, AeroDataBox)", sact: "actual time (official schedule, AeroDataBox)" })[x.src] || "";
/* "ARR ~~03:40Z~~ 09:25Z +5h45" : planned time struck through when a live time replaces it */
function liveHM(x, planned, day, noEta) {
  const d = ms => day ? ` <span class="lv-day">${esc(new Date(ms).toISOString().slice(8, 10) + " " + ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][new Date(ms).getUTCMonth()])}</span>` : "";
  if (!x.live) return `<b>${esc(zHM(planned))}</b>${x.at != null ? d(x.at) : ""}`;
  const hm = utcHM(new Date(x.at).toISOString()) + "Z";
  return `${x.stale ? `<s class="lv-old" title="Planned time, outdated">${esc(zHM(planned))}</s> ` : ""}<b class="lv-new" title="${esc(liveSrc(x))}">${(x.src === "eta" || x.src === "seta") && !noEta ? "ETA " : ""}${esc(hm)}</b>${d(x.at)}${x.stale ? ` <span class="lv-d ${x.delta > 0 ? "late" : "early"}">${esc(liveDelta(x.delta))}</span>` : ""}`;
}
ACTIONS["live-ok"] = async el => {
  const v = S.shiftItems.find(x => x.id === el.dataset.id); if (!v) return;
  const L = visitLive(v), up = {};
  for (const k of ["arr", "dep"]) if (L[k].stale && (!el.dataset.k || el.dataset.k === k)) { const iso = new Date(L[k].at).toISOString(); up[k] = utcHM(iso); up[k + "Date"] = iso.slice(0, 10); }
  if (!Object.keys(up).length) return;
  await patch("shiftItems", v.id, up); await visitSync(Object.assign({}, v, up));
  toast(`${v.reg}: ${Object.entries(up).filter(([k]) => !/Date/.test(k)).map(([k, x]) => (k === "arr" ? "ARR " : "DEP ") + x + "Z").join(", ")} saved`); render(true);
};
/* ---- FIDS de Ben Gourion (TLV) : lu au clic sur Flightradar24, d'après les n° de vol (FR24 et champ « N° de vol ») ----
   v.fids = { at, arr: { fl, sched, est, status, other }, dep: {…} } ; heures locales (LT) telles que publiées par l'aéroport */
const fidsHM = s => String(s || "").slice(11, 16);
function fidsTimes(v) {
  const f = v.fids; if (!f) return "";
  if (!f.arr && !f.dep) return `<div class="fids-t muted" title="${esc((f.tried || []).join(", "))} not listed on the Ben Gurion airport FIDS${f.err ? ` (${f.err})` : " (cargo flights are often not published)"}">FIDS: ${f.err ? "unavailable" : "not listed"}</div>`;
  const one = (k, x) => { if (!x) return ""; const late = x.est && x.sched && x.est !== x.sched;
    return `${k} ${esc(x.fl)}${x.guess ? ` <span class="muted" title="Next or previous flight number of the same airline, usual for the return leg">(likely)</span>` : ""} <b>${esc(fidsHM(x.est || x.sched))} LT</b>${late ? ` <span class="muted">(sched ${esc(fidsHM(x.sched))})</span>` : ""}${x.status ? ` · ${esc(x.status)}` : ""}`; };
  return `<div class="fids-t" title="Ben Gurion airport FIDS (Israel Airports Authority), local times">FIDS TLV · ${[one("ARR", f.arr), one("DEP", f.dep)].filter(Boolean).join(" / ")}</div>`;
}
/* « 2026-11-19T03:40:00 » heure locale de la station → ms UTC */
function ltMs(s) {
  const guess = Date.parse(String(s).slice(0, 19) + "Z"); if (isNaN(guess)) return null;
  const tz = stationTz(); if (!tz) return guess;
  try { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(guess)).map(x => [x.type, x.value]));
    return guess - (Date.parse(`${p.year}-${p.month}-${p.day}T${String(+p.hour % 24).padStart(2, "0")}:${p.minute}:00Z`) - guess); } catch { return guess; }
}
const fidsNorm = f => { const s = String(f || "").toUpperCase().replace(/[^A-Z0-9]/g, ""), m = s.match(/^([A-Z0-9]{2}[A-Z]?)0*(\d{1,4}[A-Z]?)$/); return m ? m[1] + m[2] : ""; };
async function fidsRun(id, vs) {
  if (stationIata() !== "TLV" || !vs.length) return "";
  const cur = vs.map(v => S.shiftItems.find(x => x.id === v.id) || v);
  const fls = v => { const x = v.fr24 || {}; return [v.flight, x.live && x.live.flight, x.arr && x.arr.flight, x.dep && x.dep.flight, x.last && x.last.flight].map(fidsNorm).filter(Boolean); };
  /* vol retour probable : même compagnie, n° voisin (X6 600 → 601, 5C 102 → 101), utilisé seulement si le départ n'est pas connu autrement */
  const nxt = f => { const m = f.match(/^([A-Z0-9]{2}[A-Z]?)(\d{1,4})$/); return m ? [m[1] + (+m[2] + 1), +m[2] > 1 ? m[1] + (+m[2] - 1) : ""].filter(Boolean) : []; };
  const all = [...new Set(cur.flatMap(v => fls(v).flatMap(f => [f, ...nxt(f)])).filter(Boolean))]; if (!all.length) return "";
  const r = await API.call("POST", "fids/tlv", { flights: all });
  if (r.error) { for (const v of cur) if (fls(v).length) await patch("shiftItems", v.id, { fids: { at: r.at, arr: null, dep: null, tried: fls(v), err: r.error } }); return r.error; }
  const [a, b] = shiftWindow(id);
  let n = 0;
  for (const v of cur) {
    const rows = fls(v).flatMap(fl => (r.items[fl] || []).map(x => Object.assign({ fl }, x))).map(x => Object.assign(x, { ms: ltMs(x.est || x.sched) })).filter(x => x.ms != null && x.ms >= a - 12 * 3600000 && x.ms <= b + 12 * 3600000);
    const pick = dir => rows.filter(x => x.dir === dir).sort((p, q) => Math.abs(p.ms - (a + b) / 2) - Math.abs(q.ms - (a + b) / 2))[0];
    const arr = pick("A");
    let dep = pick("D");
    if (!dep) { const g = [...new Set(fls(v).flatMap(nxt))].flatMap(fl => (r.items[fl] || []).filter(x => x.dir === "D").map(x => Object.assign({ fl, guess: true }, x)))
      .map(x => Object.assign(x, { ms: ltMs(x.est || x.sched) })).filter(x => x.ms != null && x.ms >= (arr ? arr.ms : a - 12 * 3600000) && x.ms <= b + 24 * 3600000).sort((p, q) => p.ms - q.ms);
      dep = g[0]; }
    const slim = x => x ? Object.assign({ fl: x.fl, sched: x.sched, est: x.est, status: x.status, other: x.other }, x.guess ? { guess: true } : {}) : null;
    await patch("shiftItems", v.id, { fids: { at: r.at, arr: slim(arr), dep: slim(dep), tried: [...new Set(fls(v))] } }); if (arr || dep) n++;
  }
  return n;
}

/* ---- Tech Log de l'avion ----
   Chaque ligne d'avion (par shift) porte des tâches, comme un Technical Log : défaut ou tâche à gauche, action à droite.
   tasks[] = { id, text, action, logPage, wo, techs: [{ id: staffId, h: heures }], mhrs (total saisi quand pas d'heures par technicien), from (tâche reprise) }
   Les champs texte planned / done / mhrs de la ligne sont recalculés à l'enregistrement (Charge Sheet, Notion, Huginn). */
const TASK_PRESETS = ["Daily Inspection", "Transit Inspection", "Weekly Inspection", "Arrival Inspection", "Pre-Departure Check"];
/* tâches standard (Daily, Transit, Pre-Departure…) : définies dans Standard jobs (Station Lead / bureau).
   Heures standard et prix fixes : pas de MHRS à encoder dans le shift ; les heures de defects incluses se déduisent dans la Charge Sheet. */
const jobSlug = n => String(n || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "job";
const jobTypes = () => { const s = settings(); if (Array.isArray(s.jobTypes)) return s.jobTypes;
  const l = String(s.taskPresets || "").split("\n").map(x => x.trim()).filter(Boolean);
  return (l.length ? l : TASK_PRESETS).map(n => ({ id: jobSlug(n), name: n, hours: "", incl: "", price: "", currency: "EUR", prices: [] })); };
const taskPresets = () => jobTypes().map(j => j.name);
/* portée d'une tâche standard : un client, un type d'avion, des immatriculations (vide = toutes) ;
   un avion ne voit que ses tâches propres s'il en a, sinon les tâches générales */
const jobNorm = x => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const jobRegs = j => String(j.regs || "").split(/[\s,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean);
const jobScoped = j => !!(j.clientId || j.acType || jobRegs(j).length);
const jobFits = (j, reg, ty, cid) => (!j.clientId || j.clientId === cid) && (!j.acType || (!!ty && jobNorm(ty).includes(jobNorm(j.acType)))) && (!jobRegs(j).length || jobRegs(j).includes(String(reg || "").toUpperCase()));
const jobsFor = (reg, ty, cid) => { const fit = jobTypes().filter(j => j.kind !== "fs" && jobFits(j, reg, ty, cid)), own = fit.filter(jobScoped); return own.length ? own : fit; };
/* Flying Spanner : prix défini dans Standard jobs (une tâche de type « Flying Spanner », même prix Operated / Covered),
   avec la même portée que les autres (client, type, immatriculations) : la plus précise gagne */
const fsJobFor = (reg, cid) => { const ty = (typeof aircraftOf === "function" && aircraftOf(reg)?.acType) || "", fit = jobTypes().filter(j => j.kind === "fs" && jobFits(j, reg, ty, cid));
  return fit.find(jobScoped) || fit[0] || null; };
const jobInfo = j => j ? [numH(j.hours) ? `${fmtH(numH(j.hours))} h standard` : "", numH(j.incl) ? `incl. ${fmtH(numH(j.incl))} h defect rectification` : ""].filter(Boolean).join(" · ") || "No MHRS: set in Standard jobs" : "";
/* la tâche standard d'une ligne du Tech Log (par son id, sinon par son nom exact pour les anciennes lignes) */
const jobOf = t => { if (!t || t.sp) return null; const js = jobTypes();
  return (t.job && (js.find(j => j.id === t.job) || { id: t.job, name: t.jobName || t.text, hours: "", incl: "" })) || (t.text ? js.find(j => j.name.toLowerCase() === String(t.text).trim().toLowerCase()) || null : null); };
const numH = x => { const n = parseFloat(String(x ?? "").replace(",", ".")); return isNaN(n) ? 0 : n; };
const taskH = t => { const j = jobOf(t); if (j) return numH(j.hours); const s = (t.techs || []).reduce((a, x) => a + numH(x.h), 0); return s || numH(t.mhrs); };
const fmtH = n => n ? String(Math.round(n * 100) / 100) : "";
/* tâches d'une ligne : les anciennes lignes (texte prévu / fait) deviennent une tâche */
const visitTasks = v => Array.isArray(v.tasks) ? v.tasks : (v.planned || v.done ? [{ id: "legacy", text: v.planned || "", action: v.done || "", mhrs: v.mhrs || "" }] : []);
const visitH = v => visitTasks(v).reduce((a, t) => a + taskH(t), 0) || numH(v.mhrs);
/* tâche encodée par Huginn : à vérifier par une personne (case), puis « Vérifié et validé par … » en vert */
/* noms de l'assistant (anciens compris, pour les données déjà enregistrées) */
const AI_NAMES = ["Huginn", "Muninn", "Sindri"];
/* une tâche spéciale cochée Done par une personne vaut validation (elle n'a pas de case « J'ai vérifié » à part) */
const aiTaskOpen = t => !!t.ai && !t.ok && !(t.sp && t.spDone && t.spDone.by && !AI_NAMES.includes(t.spDone.by));
const aiTaskPending = id => hoItems(id, "visit").reduce((n, v) => n + visitTasks(v).filter(aiTaskOpen).length, 0);
function aiTaskChip(v, t) {
  if (!t.ai) return "";
  if (!t.ok && !aiTaskOpen(t)) return `<div class="ai-ok">✔ ${esc(tr("Vérifié et validé par"))} ${esc(t.spDone.by)}</div>`;
  if (t.ok) return `<div class="ai-ok">✔ ${esc(tr("Vérifié et validé par"))} ${esc(t.ok.by || "")} · ${fmtDT(t.ok.at)}${hoEd(v.ho) ? ` <button type="button" class="linkbtn small" data-a="tl-verify" data-v="${v.id}" data-t="${esc(t.id)}">${esc(tr("annuler"))}</button>` : ""}</div>`;
  return `<div class="ai-todo"><span class="chip sm warn">✦ ${esc(tr("Encodée par Huginn – à vérifier"))}</span>${hoEd(v.ho) ? ` <label class="chk ai-chk" data-a="tl-verify" data-v="${v.id}" data-t="${esc(t.id)}"><input type="checkbox" data-a="tl-verify" data-v="${v.id}" data-t="${esc(t.id)}"> ${esc(tr("J'ai vérifié, c'est validé"))}</label>` : ""}</div>`;
}
ACTIONS["tl-verify"] = async el => {
  const v = S.shiftItems.find(x => x.id === el.dataset.v); if (!v || !hoEd(v.ho)) return;
  const tid = el.dataset.t, t0 = visitTasks(v).find(t => t.id === tid); if (!t0) return;
  const ok = !t0.ok;
  if (ok && !meName()) return;
  const tasks = visitTasks(v).map(t => { if (t.id !== tid) return t; const x = Object.assign({}, t); if (ok) x.ok = { by: meName(), at: new Date().toISOString() }; else delete x.ok; return x; });
  await patch("shiftItems", v.id, { tasks }); render(true);
};
function techLogHtml(v) {
  const ts = visitTasks(v);
  if (!ts.length) return `<span class="muted">—</span>`;
  const taken = new Set(S.shiftItems.filter(x => x.kind === "visit" && x.ho !== v.ho && visitGid(x) === visitGid(v)).flatMap(x => (x.tasks || []).map(t => t.from)).filter(Boolean));
  return `<div class="tl">${ts.map(t => { if (t.sp) return `<div class="tl-row tl-box tl-sp${tlFull(t) ? " full" : ""}"><div class="tl-d">${aiTaskChip(v, t)}<span class="chip sm sp-chip">SPECIAL TASK</span> <span class="sp-txt">${esc(t.text || "—")}</span></div>
      <div class="tl-a ${t.spDone ? "" : "tl-open"}">${t.spDone ? `✔ Done · ${esc(t.spDone.by || "")}` : "To do"}${(t.techs || []).length || taskH(t) ? `<div class="muted">${[(t.techs || []).map(x => sName(x.id) + (numH(x.h) ? " " + fmtH(numH(x.h)) + "h" : "")).join(", "), taskH(t) ? `<b>${fmtH(taskH(t))} h</b>` : ""].filter(Boolean).map(x => x.startsWith("<b>") ? x : esc(x)).join(" · ")}</div>` : ""}</div></div>`;
    const meta = [t.logPage ? "LP " + t.logPage : "", t.wo ? "WO " + t.wo : ""].filter(Boolean).join(" · "), who = (t.techs || []).map(x => sName(x.id) + (numH(x.h) ? " " + fmtH(numH(x.h)) + "h" : "")).join(", ");
    const jb = jobOf(t);
    return `<div class="tl-row tl-box${jb ? " tl-job" : ""}${tlFull(t, visitNonAc(v)) ? " full" : ""} ${t.unc ? "tl-row-unc" : ""} ${aiTaskOpen(t) ? "tl-row-ai" : ""}"><div class="tl-d">${aiTaskChip(v, t)}${t.unc ? `<span class="chip sm bad unc-chip">✔ ${esc(tr("Non terminée · passée au shift suivant"))}</span> ` : ""}${t.from && uncSrc(t.from) ? `<span class="chip sm warn">${esc(tr("Reprise du shift précédent"))}</span> ` : ""}${jb ? `<span class="chip sm job-chip">STANDARD JOB</span> <span class="job-txt">${esc(t.text || jb.name)}</span>` : esc(t.text || "—")}${(t.files || []).length ? ` <span class="chip sm att-chip">📎 ${t.files.length}</span>` : ""}${meta ? `<div class="mono muted">${esc(meta)}</div>` : ""}</div>
      <div class="tl-a ${t.action || taken.has(t.id) ? "" : "tl-open"}">${t.action ? esc(t.action) : taken.has(t.id) ? `<span class="muted">${esc(tr("Reprise par un shift suivant"))}</span>` : esc(tr("À faire"))}${who || taskH(t) ? `<div class="muted">${[who ? esc(who) : "", taskH(t) ? `<b>${fmtH(taskH(t))} h</b>` : ""].filter(Boolean).join(" · ")}</div>` : ""}</div></div>`; }).join("")}</div>`;
}

ACTIONS["vo-toggle"] = el => { UI.voOpen = UI.voOpen || new Set(); const g = el.dataset.g; UI.voOpen.has(g) ? UI.voOpen.delete(g) : UI.voOpen.add(g); render(true); };

/* 2. travail prévu / fait par avion */
function shiftVisits(id) {
  const rows = hoItems(id, "visit"), ed = hoEd(id);
  return sec(2, "Travail du shift (prévu et fait)", "Un avion par ligne. Le client est retrouvé par l'immatriculation. La CRS se fait dans AMOS.", (FR24 && FR24.configured && (rows.length || (S.aircraft || []).length) ? `<button class="btn sm" data-a="fr24-track" data-ho="${id}">Flightradar24</button>` : "") + (ed ? `<button class="btn sm" data-a="visit-form" data-ho="${id}" data-tgt="station" title="Tasks not on an aircraft: Station or Other">Station / Other</button><button class="btn sm primary" data-a="visit-form" data-ho="${id}">Ajouter un avion</button>` : ""),
    (aiTaskPending(id) ? `<div class="banner warn">✦ ${plural(aiTaskPending(id), "tâche")} ${esc(tr("du Tech Log encodée(s) par Huginn : vérifiez chacune et cochez « J'ai vérifié, c'est validé ». Le shift ne peut pas être remis avant."))}</div>` : "") +
    (FR24ERR && rows.length ? `<div class="banner warn">${esc(tr(FR24ERR))}</div>` : "") +
    (typeof pmUnmatched === "function" && pmUnmatched(id.slice(0, 10), rows).length ? `<div class="banner info">📦 Parts transfers on a flight of this day, not matched to an aircraft of this shift: ${pmUnmatched(id.slice(0, 10), rows).map(pm => `<button type="button" class="linkbtn" data-a="pm-open" data-id="${pm.id}">${esc(pm.pn || "part")} · ${esc(pmFltTxt(pm))}</button>`).join(", ")}</div>` : "") +
    (rows.length ? `<div class="tablewrap"><table class="visits"><thead><tr><th>Avion</th><th>ARR / DEP (UTC)</th><th>CRS</th><th>Mécanos</th><th>Tech Log : défaut / tâche → action</th><th>MHRS</th><th title="${esc(tr("LogBook n° d'arrivée"))}">LogBook</th></tr></thead>${rows.map(v => { const ck = visitCheck(v), c = clientOfReg(v.reg);
      const other = visitGroup(v).filter(x => x.id !== v.id && hasWork(x)).sort((x, y) => shKey(x.ho).localeCompare(shKey(y.ho)));
      const prev = other.filter(x => shKey(x.ho) < shKey(id)), next = other.filter(x => shKey(x.ho) > shKey(id));
      const span = visitShifts(v), t = visitTimes(v), L = visitLive(v);
      const stay = span.length > 1 ? `<div class="muted small">${esc(tr("Escale"))} : ${t.arr != null ? esc(fmtDate(new Date(t.arr).toISOString().slice(0, 10))) + " " + esc(utcHM(new Date(t.arr).toISOString())) : "?"} → ${t.dep != null ? esc(fmtDate(new Date(t.dep).toISOString().slice(0, 10))) + " " + esc(utcHM(new Date(t.dep).toISOString())) : "?"} UTC · ${esc(plural(span.length, "shift"))}</div>` : "";
      const ghost = (x, i, kind) => `<tr class="vo-other ${i % 2 ? "vo-g2" : "vo-g1"}"><td colspan="2"><div class="vo-lbl"><b class="mono">${esc(v.reg || "")}</b> · ${esc(tr(kind === "prev" ? "Données de shift précédent" : "Données de shift suivant"))}<br>${esc(shiftLabel(x.ho))}</div></td>
        <td class="small">${crsHtml(x, "<br>") || "—"}</td><td class="small">${(x.mech || []).map(s => esc(sName(s))).join("<br>") || "—"}</td>
        <td class="small">${techLogHtml(x)}${x.notes ? `<div class="muted">${esc(x.notes)}</div>` : ""}</td><td class="mono small">${fmtH(visitH(x))}</td><td class="mono small">${esc(x.atl || "")}</td></tr>`;
      /* lignes des autres shifts repliées par défaut ; une pastille montre combien il y en a (↑ précédents, ↓ suivants) */
      const gid = visitGid(v), open = UI.voOpen && UI.voOpen.has(gid);
      const tog = other.length ? `<button type="button" class="vo-tog ${open ? "on" : ""}" data-a="vo-toggle" data-g="${esc(gid)}" title="${esc(tr(open ? "Masquer les données des autres shifts" : "Afficher les données des autres shifts"))}">${open ? "▾" : "▸"} ${esc(tr(plural(other.length, "autre shift", "autres shifts")))} <span class="vo-n">(${[prev.length ? "↑" + prev.length : "", next.length ? "↓" + next.length : ""].filter(Boolean).join(" ")})</span></button>` : "";
      if (!open) { prev.length = 0; next.length = 0; }
      return `<tbody class="vgrp${open ? " multi" : ""}${visitOff(v) ? " v-off" : ""}" ${visitOff(v) ? `title="Not covered by CHT: covered by ${esc(v.chtBy)}"` : ""}>` + prev.map((x, i) => ghost(x, prev.length - 1 - i, "prev")).join("") + `<tr class="vo-main ${ed ? "click" : ""}" ${ed ? `data-a="visit-form" data-ho="${id}" data-id="${v.id}"` : ""}><td>${visitNonAc(v) ? `<b class="vt-reg nonac-lbl ${esc(v.target)}">${v.target === "station" ? "🏢" : "🧰"} ${esc(NONAC[v.target]).toUpperCase()}</b>` : `${groundTag(v)}<b class="mono reg vt-reg ${regState(v)}">${esc(v.reg || "")}</b>`}${attCount(v) ? `<div><span class="chip sm att-chip" title="Attachments on this line and its tasks">📎 ${attCount(v)}</span></div>` : ""}${typeof pmForVisit === "function" ? pmForVisit(v).map(pm => `<div>${pmBadge(pm)}</div>`).join("") : ""}${visitOff(v) ? `<div class="small v-off-l">Not covered by CHT · covered by ${esc(v.chtBy)}</div>` : ""}${tog ? " " + tog : ""} <span class="muted small">${esc(v.acType || "")}</span><div class="muted small">${esc(c ? c.code || c.name : "")}${(v.scans || []).length ? ` · <span title="${esc(tr("Scans dans OneDrive"))}">📎 ${v.scans.length}</span>` : ""}</div>${ck.ok ? "" : `<span class="chip sm ${ck.lvl || "bad"}">${esc(ck.msg)}</span>`}${v.open ? ` <span class="chip sm warn">Non terminé</span>` : ""}</td>
        <td class="mono small vt-td"><div class="vt-man"><span class="vt-k">${visitNonAc(v) ? "START" : "ETA"}</span> ${L.arr.stale ? liveHM(L.arr, v.arr, false, true) : `<b>${esc(zHM(v.arr))}</b>`}${v.arrDate && v.arrDate !== v.ho.slice(0, 10) ? ` <span class="muted">(${esc(fmtDate(v.arrDate))})</span>` : ""} · <span class="vt-k">${visitNonAc(v) ? "END" : "ETD"}</span> ${L.dep.stale ? liveHM(L.dep, v.dep) : `<b>${esc(zHM(v.dep))}</b>`}${v.depDate && span.length > 1 ? ` <span class="muted">(${esc(fmtDate(v.depDate))})</span>` : ""}</div>${L.arr.stale || L.dep.stale || L.dep.pushed ? `<div class="lv-warn">⚠ ${L.arr.stale || L.dep.stale ? "Planned time outdated" : ""}${L.dep.pushed ? `${L.arr.stale || L.dep.stale ? " · " : ""}arrives after the planned DEP` : ""}${ed && (L.arr.stale || L.dep.stale) ? ` <button type="button" class="btn sm lv-ok" data-a="live-ok" data-id="${v.id}" title="Replace the planned time by the live time">Use live time</button>` : ""}</div>` : ""}
          ${visitNonAc(v) ? "" : `<div class="vt-act" title="Actual times: Flightradar24 flight history, or entered by hand"><span class="vt-k">ATA</span> <b>${esc(zHM(v.ata))}</b> · <span class="vt-k">ATD</span> <b>${esc(zHM(v.atd))}</b></div><div class="vt-src">${fr24Times(v)}${schedTimes(v)}${fr24Line(v)}</div>`}${stay}</td><td class="small">${crsHtml(v, "<br>") || "—"}</td><td class="small">${(v.mech || []).map(s => esc(sName(s))).join("<br>") || "—"}</td>
        <td class="small">${techLogHtml(v)}${v.notes ? `<div class="muted">${esc(v.notes)}</div>` : ""}</td><td class="mono small">${fmtH(visitH(v))}</td><td class="mono small">${esc(v.atl || "")}</td></tr>` + next.map((x, i) => ghost(x, i, "next")).join("") + `</tbody>`; }).join("")}</table></div>`
      : `<div class="pad muted">Aucun avion pour ce shift.</div>`));
}
function staffPick(id, label, sel, list, lead) {
  /* plus de liste des licences : le nom passe en turquoise si la personne est qualifiée sur l'avion (mis à jour avec l'immat / le type) */
  const it = p => `<label class="chk"><input type="checkbox" value="${p.id}" ${sel.includes(p.id) ? "checked" : ""}> <span class="sp-nm" data-sid="${p.id}">${esc(p.name)}</span></label>`;
  if (lead === undefined) return `<div class="f wide"><span>${label}</span><div class="pick" id="${id}">${list.map(it).join("")}</div></div>`;
  /* CRS : case « CRS in charge » (un seul) ; sa ligne passe en tête et en vert */
  const ord = list.slice().sort((a, b) => (b.id === lead) - (a.id === lead));
  return `<div class="f wide"><span>${label}</span><div class="pick crs-pick" id="${id}">${ord.map(p => `<div class="crs-it${p.id === lead ? " lead" : ""}" data-id="${p.id}">${it(p)}<label class="crs-ic" title="Only one CRS can be in charge"><input type="radio" name="${id}-lead" value="${p.id}" ${p.id === lead ? "checked" : ""}> CRS in charge</label></div>`).join("")}</div></div>`;
}
/* CRS affectés, le CRS in charge en premier et en vert */
const crsOrd = v => { const l = v.crsLead && (v.crs || []).includes(v.crsLead) ? v.crsLead : ""; return (v.crs || []).slice().sort((a, b) => (b === l) - (a === l)); };
const crsHtml = (v, sep) => crsOrd(v).map(s => s === v.crsLead ? `<span class="crs-lead" title="CRS in charge">★ ${esc(sName(s))}</span>` : esc(sName(s))).join(sep);
/* « CRS in charge » : cocher la case coche aussi le CRS ; décocher le CRS retire « in charge » ; la ligne passe en tête et en vert */
function crsLeadUi(m, t) {
  const box = m.querySelector("#vi-crs"), it = t && t.closest(".crs-it"); if (!it) return;
  if (t.type === "radio" && t.checked) { it.querySelector('input[type="checkbox"]').checked = true; box.prepend(it); }
  if (t.type === "checkbox" && !t.checked) { const r = it.querySelector('input[type="radio"]'); if (r) r.checked = false; }
  box.querySelectorAll(".crs-it").forEach(x => x.classList.toggle("lead", !!x.querySelector('input[type="radio"]:checked')));
}
/* tâche du Tech Log complète : cadre vert (défaut, action, LogPage, WO, au moins un technicien, heures) */
/* tâche spéciale (non maintenance, ex. COMAT offload) : verte quand décrite et cochée « Done » */
/* pièces jointes d'une ligne du shift ou d'une tâche : [{ id, name, mime }] ; vignette pour une image, bouton sinon */
const isImgF = f => /^image\//.test(f.mime || "") || /\.(jpe?g|png|gif|webp|heic)$/i.test(f.name || "");
const fileThumb = (f, del) => `<span class="att-it">${isImgF(f) ? `<a class="pm-thumb" href="${esc(blobUrl(f.id))}" target="_blank" rel="noopener" title="${esc(f.name || "")}"><img src="${esc(blobUrl(f.id))}" alt="${esc(f.name || "Photo")}" loading="lazy"></a>` : `<a class="btn sm" href="${esc(blobUrl(f.id))}" target="_blank" rel="noopener">📄 ${esc(f.name || "Document")}</a>`}${del ? `<button type="button" class="x" ${del} aria-label="Remove attachment">×</button>` : ""}</span>`;
const attCount = x => (x.files || []).length + visitTasks(x).reduce((n, t) => n + (t.files || []).length, 0);
async function uploadFiles(fs) {
  const add = []; if (!fs.length) return add; toast("Envoi du fichier…");
  for (const f of fs) { try { const r = await assets.upload(f, f.type ? undefined : { type: "application/pdf" }); add.push({ id: r.id, name: f.name, mime: f.type || "", at: new Date().toISOString(), by: meName() }); }
    catch (x) { toast(x.code === "too_large" ? "Fichier trop lourd (20 Mo maximum)." : "Envoi impossible pour l'instant."); } }
  return add;
}
/* lignes Station / Other : pas de LogPage ni de WO */
const tlFull = (t, nonac) => t.sp ? !!(String(t.text || "").trim() && t.spDone) : !!(String(t.text || "").trim() && String(t.action || "").trim() && (nonac || (String(t.logPage || "").trim() && String(t.wo || "").trim())) && (t.techs || []).length && (!!jobOf(t) || taskH(t) > 0));
const crsLeadOf = m => { const r = m.querySelector('#vi-crs input[type="radio"]:checked'), crs = picked(m, "vi-crs"), l = r && crs.includes(r.value) ? r.value : "";
  return { crs: crs.sort((a, b) => (b === l) - (a === l)), crsLead: l }; };
const picked = (m, id) => [...m.querySelectorAll(`#${id} input[type="checkbox"]:checked`)].map(i => i.value);
ACTIONS["visit-form"] = el => {
  const v = S.shiftItems.find(i => i.id === el.dataset.id) || Object.assign({ kind: "visit", ho: el.dataset.ho, crs: [], mech: [] }, el.dataset.tgt ? { target: el.dataset.tgt } : {});
  let tgt = NONAC[v.target] ? v.target : "ac";
  const h = hoDoc(v.ho) || {}, [date, sh] = [v.ho.slice(0, 10), v.ho.slice(11)];
  const crew = Array.from(new Set([...onShift(date, sh).map(p => p.id), ...(h.extra || []), ...(v.crs || []), ...(v.mech || [])])).map(staff).filter(Boolean).sort(staffSort);
  const others = staffActive().filter(p => !crew.includes(p)).sort(staffSort);
  const certs = crew.filter(p => (p.licences || []).length || staffTR(p).length);
  const m = modal(`${mHead(v.id ? (NONAC[v.target] ? esc(NONAC[v.target]) : "Avion · " + esc(v.reg)) : "Nouvel avion")}<form><div class="body stack"><div class="seg vi-tgt" role="group" aria-label="Aircraft, Station or Other">${[["ac", "✈ Aircraft"], ["station", "Station"], ["other", "Other"]].map(([k, l]) => `<button type="button" data-tgt="${k}" class="${k === tgt ? "on" : ""}">${l}</button>`).join("")}</div><div class="fields">
    ${field("vi-reg", "Immatriculation", v.reg, { cls: "mono", ph: "9H-ABC", required: true, autofocus: true })}<datalist id="vi-regs">${(S.aircraft || []).filter(a => a.active !== false).map(a => `<option value="${esc(a.reg)}">${esc([a.acType, a.variant].filter(Boolean).join(" "))}</option>`).join("")}</datalist>${field("vi-ac", "Type d'avion", v.acType || "", { type: "select", options: [["", "—"], ...acTypes().map(t => [t, t])] })}
    ${field("vi-arr", "ETA prévue (UTC)", v.arr, { ph: "14:35", cls: "mono" })}${field("vi-arrd", "Date d'arrivée (UTC)", v.arrDate || "", { type: "date" })}${field("vi-dep", "ETD prévue (UTC)", v.dep, { ph: "17:10", cls: "mono" })}${field("vi-depd", "Date de départ (UTC)", v.depDate || "", { type: "date" })}
    ${field("vi-ata", "ATA (UTC)", v.ata || "", { ph: "14:41", cls: "mono" })}${field("vi-atd", "ATD (UTC)", v.atd || "", { ph: "17:22", cls: "mono" })}
    <div class="hint" id="vi-span" style="grid-column:1/-1"></div>
    ${v.fr24 ? `<div style="grid-column:1/-1">${fr24Times(v) || ""}${fr24Line(v)}<div class="muted small">${esc(tr("Rempli par Flightradar24, vos champs ne sont pas modifiés."))}</div></div>` : ""}
    ${field("vi-flt", "Arrival Flight No.", v.flight, { cls: "mono req-f" + (v.flightAuto && v.flight ? " auto-f" : "") })}${field("vi-atl", "Arrival LogBook No.", v.atl, { cls: "mono req-f" })}${field("vi-stand", "Stand", v.stand || "", { cls: "mono", ph: "N29" })}<div class="f cht-f"><label class="chk"><input type="checkbox" id="vi-chton" ${v.chtOff ? "" : "checked"}> CHT covers</label>
      <label class="f cht-by" style="${v.chtOff ? "" : "display:none"}"><span>Covered by *</span><input id="vi-chtby" class="req-f" value="${esc(v.chtBy || "")}" placeholder="Who covers this aircraft?"></label></div></div>
    <div class="muted small" id="vi-client"></div>
    ${staffPick("vi-crs", "CRS (affectés à cet avion)", v.crs || [], certs.length ? certs : crew, v.crsLead || "")}${staffPick("vi-mech", "Mécanos / aides", v.mech || [], crew)}
    ${others.length ? `<label class="f">Ajouter quelqu'un qui n'est pas au roster de ce shift<select id="vi-add"><option value="">—</option>${others.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>` : ""}
    <div class="f wide"><span>Tech Log : défauts / tâches et actions</span><div id="vi-carry"></div><div id="vi-tasks" class="tl-ed"></div></div>
    <div class="f wide"><span>Attachments</span><div id="vi-files" class="row-g wrap pm-files"></div></div>
    ${field("vi-notes", "Notes", v.notes, { type: "textarea" })}<input type="file" id="vi-up" accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.msg,.eml,.txt" multiple hidden>
    ${v.id && !visitNonAc(v) && typeof pmVisitSection === "function" ? pmVisitSection(v) : ""}
    <label class="chk"><input type="checkbox" id="vi-open" ${v.open ? "checked" : ""}> Travail non terminé : à reprendre par le shift suivant</label>
    <div class="err" id="vi-warn"></div>${v.id ? odScansHtml(v) : ""}</div>
    <footer>${v.id ? `<div class="left"><button type="button" class="btn danger" data-a="item-del" data-id="${v.id}">Supprimer</button></div>` : ""}<button type="button" class="btn" data-close>Annuler</button><button class="btn primary" ${dis()}>Enregistrer</button></footer></form>`, "lg");
  const cur = () => tgt === "ac" ? { reg: val("vi-reg").toUpperCase(), acType: val("vi-ac"), crs: picked(m, "vi-crs"), target: "" } : { reg: NONAC[tgt].toUpperCase(), acType: "", crs: picked(m, "vi-crs"), target: tgt };
  /* Station / Other : pas d'immatriculation, de type, de vol, de LogBook ni de CHT ; ETA / ETD deviennent Start / End */
  const AC_ONLY = ["vi-reg", "vi-ac", "vi-ata", "vi-atd", "vi-flt", "vi-atl", "vi-stand"];
  const tgtUi = () => {
    const ac = tgt === "ac"; m.classList.toggle("vi-nonac", !ac); $t.querySelectorAll(".tl-card[data-ti]").forEach(c => { const t = tasks[+c.dataset.ti]; if (t) c.classList.toggle("full", tlFull(t, !ac)); });
    m.querySelectorAll(".vi-tgt button").forEach(b => b.classList.toggle("on", b.dataset.tgt === tgt));
    for (const k of AC_ONLY) { const i = m.querySelector("#" + k); if (!i) continue; i.closest("label").style.display = ac ? "" : "none"; if (k === "vi-reg") i.required = ac; }
    m.querySelector(".cht-f").style.display = ac ? "" : "none"; m.querySelector("#vi-client").style.display = ac ? "" : "none";
    const lb = (k, a, b) => { const l = m.querySelector("#" + k)?.closest("label"), n = l && l.firstChild; if (n && n.nodeType === 3) n.textContent = ac ? a : b; };
    const pk = (k, a, b) => { const sp = m.querySelector("#" + k)?.previousElementSibling; if (sp) sp.textContent = ac ? a : b; };
    pk("vi-crs", tr("CRS (affectés à cet avion)"), "CRS (assigned)"); pk("vi-mech", tr("Mécanos / aides"), "Mechanics / helpers");
    lb("vi-arr", tr("ETA prévue (UTC)"), "Start (UTC)"); lb("vi-dep", tr("ETD prévue (UTC)"), "End (UTC)"); lb("vi-arrd", tr("Date d'arrivée (UTC)"), "Start date (UTC)"); lb("vi-depd", tr("Date de départ (UTC)"), "End date (UTC)");
    if (!v.id && m.querySelector("header h2")) m.querySelector("header h2").textContent = ac ? tr("Nouvel avion") : NONAC[tgt];
  };
  m.querySelectorAll(".vi-tgt button").forEach(b => b.onclick = () => { tgt = b.dataset.tgt; tgtUi(); });
  /* date de départ proposée : première occurrence de l'heure DEP après l'arrivée (23:00 → 05:00 = le lendemain) ; modifiable */
  let depTouched = !!v.depDate, arrTouched = !!v.arrDate;
  const times = () => ({ ho: v.ho, arr: val("vi-arr"), dep: val("vi-dep"), arrDate: val("vi-arrd"), depDate: val("vi-depd"), fr24: v.fr24 });
  const spanUpd = () => {
    /* date d'arrivée proposée : l'heure ETA placée dans le shift (03:35Z sur la nuit du 20 = le 21) ; modifiable */
    if (!arrTouched) { const t = visitTimes(Object.assign(times(), { arrDate: "", depDate: "" })); m.querySelector("#vi-arrd").value = t.arr != null ? new Date(t.arr).toISOString().slice(0, 10) : ""; }
    if (!depTouched) { const t = visitTimes(Object.assign(times(), { depDate: "" })); m.querySelector("#vi-depd").value = t.dep != null ? new Date(t.dep).toISOString().slice(0, 10) : ""; }
    const s = visitShifts(times()); m.querySelector("#vi-span").textContent = s.length > 1 ? tr("L'avion apparaîtra sur") + " " + plural(s.length, "shift") + " : " + s.map(shiftLabel).join(", ") : "";
  };
  m.querySelector("#vi-depd").onchange = () => { depTouched = !!val("vi-depd"); spanUpd(); };
  m.querySelector("#vi-arrd").onchange = () => { arrTouched = !!val("vi-arrd"); spanUpd(); };
  m.querySelector("#vi-arr").oninput = () => { arrTouched = false; spanUpd(); }; m.querySelector("#vi-dep").oninput = spanUpd; spanUpd();
  const upd = () => { const c = clientOfReg(val("vi-reg")); m.querySelector("#vi-client").textContent = c ? tr("Client") + " : " + c.name + (c.code ? " (" + c.code + ")" : "") : "";
    const ck = visitCheck(cur()); m.querySelector("#vi-warn").textContent = ck.ok ? "" : tr(ck.msg);
    const reg = val("vi-reg").toUpperCase(), ty = val("vi-ac");
    m.querySelectorAll(".sp-nm[data-sid]").forEach(n => { const q = qualOn(staff(n.dataset.sid), reg, ty); n.classList.toggle("q-ok", q); n.title = q ? tr("Qualified on this aircraft") : ""; }); };
  if (v.id) odWire(m, v);
  /* Tech Log : lignes ajoutées à volonté (tâches pré-encodées ou libres) */
  const tasks = visitTasks(v).map(t => Object.assign({}, t, { id: t.id === "legacy" ? uid() : t.id, techs: (t.techs || []).map(x => Object.assign({}, x)) }));
  const crewNow = () => Array.from(new Set([...crew.map(p => p.id), ...picked(m, "vi-crs"), ...picked(m, "vi-mech")])).map(staff).filter(Boolean);
  const $t = m.querySelector("#vi-tasks");
  const drawTasks = () => {
    const tot = tasks.reduce((a, t) => a + taskH(t), 0), people = crewNow();
    /* techniciens et heures d'une tâche (maintenance ou spéciale) */
    const attH = (t, i) => `<div class="row-g wrap att-row">${(t.files || []).map((f, j) => fileThumb(f, `data-tfdel="${j}"`)).join("")}${typeof assets !== "undefined" && assets && !readOnly ? `<button type="button" class="btn sm" data-tfadd="${i}" title="Or drag and drop files onto this task">📎 Attach</button>` : ""}</div>`;
    const techsH = (t, noH) => `<div class="f tl-techs"><span>${noH ? "Technicians" : esc(tr("Techniciens et MHRS"))}</span><div class="row-g wrap">${(t.techs || []).map((x, j) => `<span class="tl-tech">${esc(sName(x.id))} ${noH ? "" : `<input class="mono" data-tj="${j}" value="${esc(x.h ?? "")}" placeholder="h" inputmode="decimal">`} <button type="button" class="x" data-tdel="${j}" aria-label="${esc(tr("Retirer"))}">×</button></span>`).join("")}
          <select data-tadd><option value="">+ ${esc(tr("technicien"))}</option>${people.filter(p => !(t.techs || []).some(x => x.id === p.id)).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>
          ${noH ? `<span class="muted small">${esc(jobInfo(jobOf(t)))}</span>` : (t.techs || []).some(x => numH(x.h)) ? "" : `<label class="tl-tot">${esc(tr("ou total"))} <input class="mono" data-k="mhrs" value="${esc(t.mhrs || "")}" placeholder="h" inputmode="decimal"></label>`}</div></div>`;
    $t.innerHTML = tasks.map((t, i) => t.sp ? `<div class="tl-card tl-sp${tlFull(t) ? " full" : ""}" data-ti="${i}" title="Special task (not maintenance): frame turns green when described and ticked Done">
      <div class="row-g wrap"><span class="chip sm sp-chip">SPECIAL TASK · not maintenance</span>${t.ai ? (aiTaskOpen(t) ? `<span class="chip sm warn">✦ Entered by Huginn: ticking Done validates it</span>` : `<span class="ai-ok small">✔ Checked and validated by ${esc((t.ok || t.spDone || {}).by || "")}</span>`) : ""}</div>
      <label class="f"><span>Task</span><textarea data-k="text" rows="2" class="sp-txt" placeholder="e.g. Offload COMAT from bulk and place in stores">${esc(t.text || "")}</textarea></label>
      <div class="row-g wrap tl-meta">${techsH(t)}</div>${attH(t, i)}
      <div class="row-g wrap"><label class="chk sp-done"><input type="checkbox" data-k="spDone" ${t.spDone ? "checked" : ""}> Done${t.spDone ? ` · ${esc(t.spDone.by || "")}` : ""}</label>
        <button type="button" class="btn sm danger tl-del" data-tidel="${i}">${esc(tr("Retirer"))}</button></div></div>` : `<div class="tl-card${jobOf(t) ? " tl-job" : ""}${tlFull(t, tgt !== "ac") ? " full" : ""}" data-ti="${i}" title="${jobOf(t) ? "Standard job: hours and price are set in Standard jobs, no MHRS here" : "Frame turns green when Defect / Task, Action taken, LogPage no., WO no., a technician and the hours are filled"}">
      ${jobOf(t) ? `<div class="row-g wrap"><span class="chip sm job-chip">STANDARD JOB · ${esc(jobOf(t).name)}</span></div>` : ""}
      ${t.ai ? `<div class="${t.ok ? "ai-ok" : "ai-todo"}">${t.ok ? `✔ ${esc(tr("Vérifié et validé par"))} ${esc(t.ok.by || "")}` : `<span class="chip sm warn">✦ ${esc(tr("Encodée par Huginn – à vérifier"))}</span>`} <label class="chk ai-chk"><input type="checkbox" data-k="ok" ${t.ok ? "checked" : ""}> ${esc(tr("J'ai vérifié, c'est validé"))}</label></div>` : ""}
      <div class="tl-2"><label class="f"><span>${esc(tr("Défaut / tâche"))}</span><textarea data-k="text" rows="2">${esc(t.text || "")}</textarea></label>
        <label class="f"><span>${esc(tr("Action / travail fait"))}</span><textarea data-k="action" rows="2" placeholder="${esc(tr("Vide = à faire"))}">${esc(t.action || "")}</textarea></label></div>
      <div class="row-g wrap tl-meta"><label class="f tl-lw"><span>LogPage n°</span><input class="mono" data-k="logPage" value="${esc(t.logPage || "")}"></label><label class="f tl-lw"><span>WO n°</span><input class="mono" data-k="wo" value="${esc(t.wo || "")}"></label>
        ${techsH(t, !!jobOf(t))}
        <label class="chk tl-eq" title="${esc(tr("Crée une ligne à remplir dans la section 3 · Équipement et matériel"))}"><input type="checkbox" data-k="equip" ${t.equip ? "checked" : ""}> ${esc(tr("Équipement utilisé"))}</label>
        ${attH(t, i)}<label class="chk tl-unc ${t.unc ? "on" : ""}" title="${esc(tr("La tâche passe au shift suivant : section 1 et Tech Log de l'avion"))}"><input type="checkbox" data-k="unc" ${t.unc ? "checked" : ""}> ${esc(tr("Uncompleted maintenance task – to hand over"))}</label>
        <button type="button" class="btn sm danger tl-del" data-tidel="${i}">${esc(tr("Retirer"))}</button></div></div>`).join("") +
      `<div class="row-g wrap tl-add"><button type="button" class="btn sm" data-tnew="">+ ${esc(tr("Ligne"))}</button>${jobsFor(val("vi-reg").toUpperCase(), val("vi-ac"), (clientOfReg(val("vi-reg")) || {}).id).map(p => `<button type="button" class="btn sm job-btn" data-tjob="${esc(p.id)}">+ ${esc(p.name)}</button>`).join("")}<button type="button" class="btn sm sp-add" data-tsp="1" title="A task that is not maintenance (e.g. COMAT offload): the aircraft frame turns green only once it is done">+ Special task</button>
        <span class="muted small" style="margin-left:auto">${esc(tr("Total MHRS"))} : <b>${fmtH(tot) || "0"}</b></span></div>`;
  };
  ["vi-reg", "vi-ac"].forEach(k => m.querySelector("#" + k)?.addEventListener("change", () => drawTasks()));
  $t.addEventListener("input", e => { const c = e.target.closest("[data-ti]"); if (!c) return; const t = tasks[+c.dataset.ti];
    if (e.target.dataset.k === "spDone") { if (e.target.checked) { t.spDone = { by: meName(), at: new Date().toISOString() }; if (t.ai && !t.ok) t.ok = Object.assign({}, t.spDone); } else delete t.spDone; drawTasks(); return; }
    if (e.target.dataset.k === "ok") { if (e.target.checked) t.ok = { by: meName(), at: new Date().toISOString() }; else delete t.ok; drawTasks(); return; }
    if (e.target.dataset.k === "equip") t.equip = e.target.checked; else if (e.target.dataset.k === "unc") { t.unc = e.target.checked; e.target.closest(".tl-unc").classList.toggle("on", t.unc); } else if (e.target.dataset.k) t[e.target.dataset.k] = e.target.value; else if (e.target.dataset.tj != null) t.techs[+e.target.dataset.tj].h = e.target.value;
    if (e.target.dataset.tj != null || e.target.dataset.k === "mhrs") { const b = $t.querySelector(".tl-add b"); if (b) b.textContent = fmtH(tasks.reduce((a, x) => a + taskH(x), 0)) || "0"; }
    c.classList.toggle("full", tlFull(t, tgt !== "ac")); });
  $t.addEventListener("change", e => { if (e.target.matches("[data-tadd]") && e.target.value) { const t = tasks[+e.target.closest("[data-ti]").dataset.ti]; t.techs = [...(t.techs || []), { id: e.target.value, h: "" }]; drawTasks(); }
    if (e.target.dataset.tj != null) drawTasks(); });
  $t.addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; const c = b.closest("[data-ti]");
    if (b.dataset.tsp) { tasks.push({ id: uid(), sp: true, text: "", action: "", techs: [] }); drawTasks(); const ta = $t.querySelectorAll(".tl-card textarea"); if (ta.length) ta[ta.length - 1].focus(); }
    else if (b.dataset.tjob) { const j = jobTypes().find(x => x.id === b.dataset.tjob); if (!j) return;
      /* une tâche standard se place en haut, après les autres tâches standard */
      const at = tasks.findIndex(x => !jobOf(x)), pos = at < 0 ? tasks.length : at;
      tasks.splice(pos, 0, { id: uid(), job: j.id, jobName: j.name, text: j.name, action: "", logPage: "", wo: "", techs: [] }); drawTasks();
      const c = $t.querySelector(`.tl-card[data-ti="${pos}"] [data-k="action"]`); if (c) { c.focus(); c.scrollIntoView({ block: "nearest" }); } }
    else if (b.dataset.tnew != null) { tasks.push({ id: uid(), text: b.dataset.tnew, action: "", logPage: "", wo: "", techs: [] }); drawTasks(); const ta = $t.querySelectorAll(".tl-card textarea"); if (ta.length) ta[b.dataset.tnew ? ta.length - 1 : ta.length - 2].focus(); }
    /* garde-fou : retirer une ligne du Tech Log demande une confirmation */
    else if (b.dataset.tidel != null) { const t = tasks[+b.dataset.tidel];
      b.outerHTML = `<span class="tl-sure"><b>${esc(tr("Êtes-vous sûr de vouloir retirer cette ligne ?"))}</b>${t.text ? ` <span class="muted">(${esc(t.text.slice(0, 40))})</span>` : ""} <button type="button" class="btn sm" data-tino>${esc(tr("Non"))}</button> <button type="button" class="btn sm danger" data-tiyes="${b.dataset.tidel}">${esc(tr("Oui, retirer"))}</button></span>`; }
    else if (b.dataset.tiyes != null) { tasks.splice(+b.dataset.tiyes, 1); drawTasks(); }
    else if (b.dataset.tino != null) drawTasks();
    else if (b.dataset.tdel != null && c) { tasks[+c.dataset.ti].techs.splice(+b.dataset.tdel, 1); drawTasks(); }
    else if (b.dataset.tfadd != null) { upTo = +b.dataset.tfadd; m.querySelector("#vi-up").click(); }
    else if (b.dataset.tfdel != null && c) { tasks[+c.dataset.ti].files.splice(+b.dataset.tfdel, 1); drawTasks(); } });
  /* pièces jointes : de la ligne (upTo = -1) ou d'une tâche (index) ; envoyées tout de suite, gardées à l'enregistrement */
  let upTo = -1; const vfiles = (v.files || []).slice();
  const drawFiles = () => { m.querySelector("#vi-files").innerHTML = vfiles.map((f, j) => fileThumb(f, `data-vfdel="${j}"`)).join("") + (typeof assets !== "undefined" && assets && !readOnly ? `<button type="button" class="btn sm" data-vfadd="1">📎 Attach photo / file</button><span class="muted small">or drag and drop here</span>` : (vfiles.length ? "" : `<span class="muted small">None</span>`)); };
  m.querySelector("#vi-files").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.vfadd) { upTo = -1; m.querySelector("#vi-up").click(); } else if (b.dataset.vfdel != null) { vfiles.splice(+b.dataset.vfdel, 1); drawFiles(); } });
  const addFiles = async (to, fs) => { if (!fs.length) return; const add = await uploadFiles(fs); if (!add.length) return;
    if (to >= 0 && tasks[to]) { tasks[to].files = [...(tasks[to].files || []), ...add]; drawTasks(); } else { vfiles.push(...add); drawFiles(); } toast("Fichier ajouté"); };
  m.querySelector("#vi-up").addEventListener("change", e => { const fs = [...e.target.files]; e.target.value = ""; addFiles(upTo, fs); });
  /* glisser-déposer : sur une tâche (defect, Station, Other, Special) → la tâche ; ailleurs dans la fiche → la ligne */
  if (typeof assets !== "undefined" && assets && !readOnly) {
    const zone = e => e.target.closest?.("[data-ti]") || m.querySelector("#vi-files");
    const clear = () => m.querySelectorAll(".drop-on").forEach(x => x.classList.remove("drop-on"));
    m.addEventListener("dragover", e => { if (![...(e.dataTransfer?.types || [])].includes("Files")) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; const z = zone(e); if (!z.classList.contains("drop-on")) { clear(); z.classList.add("drop-on"); } });
    m.addEventListener("dragleave", e => { if (!e.relatedTarget || !m.contains(e.relatedTarget)) clear(); });
    m.addEventListener("drop", e => { const fs = [...(e.dataTransfer?.files || [])]; if (!fs.length) return; e.preventDefault(); const z = zone(e); clear(); addFiles(z.dataset.ti != null ? +z.dataset.ti : -1, fs); });
  }
  drawFiles();
  /* tâches restées sans action sur les shifts précédents de l'escale : à reprendre ici */
  const drawCarry = () => {
    const before = v.id || v.visitId ? visitGroup(v).filter(x => x.id !== v.id && shKey(x.ho) < shKey(v.ho)) : [];
    const later = S.shiftItems.filter(x => x.kind === "visit" && v.id !== x.id && (x.visitId || x.id) === visitGid(v)).flatMap(x => visitTasks(x).map(t => t.from)).filter(Boolean);
    const open = before.flatMap(x => visitTasks(x).filter(t => t.id !== "legacy" && t.text && (t.sp ? !t.spDone : !t.action) && !later.includes(t.id) && !tasks.some(y => y.from === t.id)).map(t => [x, t]));
    m.querySelector("#vi-carry").innerHTML = open.length ? `<div class="banner warn small"><b>${esc(tr("Tâches ouvertes des shifts précédents"))}</b>${open.map(([x, t]) => `<div class="row-g wrap"><span>${esc(t.text)} <span class="muted">· ${esc(shiftLabel(x.ho))}</span></span><button type="button" class="btn sm" data-carry="${t.id}">${esc(tr("Reprendre"))}</button></div>`).join("")}</div>` : "";
    m.querySelectorAll("[data-carry]").forEach(b => b.onclick = () => { const t = open.find(([, y]) => y.id === b.dataset.carry)[1]; tasks.push(Object.assign({ id: uid(), text: t.text, action: "", logPage: t.logPage || "", wo: t.wo || "", techs: [], from: t.id }, t.sp ? { sp: true } : {})); drawTasks(); drawCarry(); });
  };
  drawTasks(); drawCarry();
  m.querySelector("#vi-mech").onchange = drawTasks;
  m.querySelector("#vi-reg").setAttribute("list", "vi-regs");
  m.querySelector("#vi-reg").oninput = () => { const ac = aircraftOf(val("vi-reg")); if (ac && ac.acType && !val("vi-ac")) m.querySelector("#vi-ac").value = ac.acType; upd(); }; m.querySelector("#vi-ac").onchange = upd; m.querySelector("#vi-crs").onchange = e => { crsLeadUi(m, e.target); upd(); drawTasks(); };
  /* Arrival Flight No. et Arrival LogBook No. : rouge tant que vide, vert une fois rempli ; texte bleu = rempli par Flightradar24 */
  m.querySelector("#vi-chton").onchange = e => { m.querySelector(".cht-by").style.display = e.target.checked ? "none" : ""; if (!e.target.checked) m.querySelector("#vi-chtby").focus(); };
  const reqUpd = () => m.querySelectorAll(".req-f").forEach(i => { i.classList.toggle("ok", !!i.value.trim()); i.classList.toggle("ko", !i.value.trim()); });
  m.querySelectorAll(".req-f").forEach(i => i.addEventListener("input", () => { if (i.id === "vi-flt") i.classList.remove("auto-f"); reqUpd(); })); reqUpd(); upd(); tgtUi();
  const add = m.querySelector("#vi-add");
  if (add) add.onchange = () => { const p = staff(add.value); if (!p) return; for (const box of ["vi-crs", "vi-mech"]) m.querySelector("#" + box).insertAdjacentHTML("beforeend", `<label class="chk"><input type="checkbox" value="${p.id}"> <span class="sp-nm" data-sid="${p.id}">${esc(p.name)}</span></label>`); upd(); add.querySelector(`option[value="${p.id}"]`).remove(); add.value = ""; };
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault();
    const c = tgt === "ac" ? clientOfReg(val("vi-reg")) : null, reg = cur().reg;
    const dup = tgt === "ac" && hoItems(v.ho, "visit").find(x => x.id !== v.id && normReg(x.reg) === normReg(reg));
    if (dup && !m.dataset.dupOk) { const w = m.querySelector("#vi-warn");
      w.innerHTML = `<div class="banner warn">${esc(tr("Cet avion est déjà dans ce shift. Est-ce une erreur, ou un autre vol ?"))}<div class="row-g wrap" style="margin-top:6px"><button type="button" class="btn sm" data-dupx>${esc(tr("C'est une erreur"))}</button><button type="button" class="btn sm primary" data-dupok>${esc(tr("Autre vol : enregistrer"))}</button></div></div>`;
      w.querySelector("[data-dupx]").onclick = () => closeModal();
      w.querySelector("[data-dupok]").onclick = () => { m.dataset.dupOk = "1"; m.querySelector("form").requestSubmit(); }; return; }
    if (tgt === "ac" && !m.querySelector("#vi-chton").checked && !val("vi-chtby").trim()) { m.querySelector("#vi-warn").textContent = "CHT does not cover this aircraft: fill in who covers it."; m.querySelector("#vi-chtby").focus(); return; }
    if (["vi-arr", "vi-dep", "vi-ata", "vi-atd"].some(k => val(k) && !hmOk(val(k)))) { m.querySelector("#vi-warn").textContent = tr("Heure invalide : format HH:MM (UTC)."); return; }
    const t = visitTimes(times());
    const arrDate = val("vi-arr") ? (val("vi-arrd") || (t.arr != null ? new Date(t.arr).toISOString().slice(0, 10) : "")) : "";
    const data = Object.assign(strip(v), cur(), { clientId: c ? c.id : "", arr: hmNorm(val("vi-arr")), dep: hmNorm(val("vi-dep")), ata: val("vi-ata") ? hmNorm(val("vi-ata")) : "", atd: val("vi-atd") ? hmNorm(val("vi-atd")) : "", arrDate, depDate: val("vi-dep") ? val("vi-depd") : "", flight: tgt === "ac" ? val("vi-flt") : "", flightAuto: tgt === "ac" && !!(v.flightAuto && val("vi-flt") === v.flight), atl: tgt === "ac" ? val("vi-atl") : "", stand: tgt === "ac" ? val("vi-stand").trim().toUpperCase() : "", chtOff: tgt === "ac" && !document.getElementById("vi-chton").checked, chtBy: tgt === "ac" && !document.getElementById("vi-chton").checked ? val("vi-chtby") : "", ...crsLeadOf(m),
      mech: picked(m, "vi-mech"), notes: val("vi-notes"), open: m.querySelector("#vi-open").checked, order: v.order || Date.now() });
    /* Tech Log : lignes vides retirées ; textes prévu / fait et total MHRS recalculés pour la Charge Sheet, Notion et Huginn */
    const tl = tasks.filter(t => t.text.trim() || t.action.trim()).sort((a, b) => (jobOf(b) ? 1 : 0) - (jobOf(a) ? 1 : 0)).map(t => Object.assign(t, { text: t.text.trim(), action: (t.action || "").trim(), techs: (t.techs || []).filter(x => x.id) }));
    const line = t => t.sp ? "SPECIAL TASK: " + t.text.toUpperCase() : [t.text, t.logPage ? "LP " + t.logPage : "", t.wo ? "WO " + t.wo : ""].filter(Boolean).join(" · ");
    data.files = vfiles;
    Object.assign(data, { tasks: tl, planned: tl.map(t => "- " + line(t)).join("\n"), done: tl.filter(t => t.sp ? t.spDone : t.action).map(t => "- " + (t.sp ? "SPECIAL TASK: " + t.text.toUpperCase() + " : done" : (t.text ? t.text + " : " : "") + t.action)).join("\n"), mhrs: fmtH(tl.reduce((a, t) => a + taskH(t), 0)) });
    const id = await save("shiftItems", v.id, data);
    closeModal();
    await visitSync(Object.assign({}, data, { id }));
    await taskEquipSync(Object.assign({}, data, { id }));
    await taskUncSync(Object.assign({}, data, { id }));
    const n = visitShifts(data).length; toast(visitNonAc(data) ? "Saved" : n > 1 ? tr("Avion enregistré") + " · " + plural(n, "shift") : "Avion enregistré");
  };
};

/* tâche du Tech Log cochée « Équipement utilisé » : une ligne liée (taskId) est créée dans la section 3, à remplir.
   Décochée : la ligne liée est retirée si elle est encore vide. Tant qu'une ligne liée est vide, le shift ne peut pas être remis. */
async function taskEquipSync(v) {
  const want = (v.tasks || []).filter(t => t.equip), have = S.shiftItems.filter(x => x.kind === "equip" && x.visitId === v.id && x.taskId);
  const c = clientOfReg(v.reg);
  for (const t of want) if (!have.some(x => x.taskId === t.id))
    await save("shiftItems", null, { kind: "equip", ho: v.ho, visitId: v.id, taskId: t.id, task: t.text || "", reg: v.reg || "", user: c ? (c.code || c.name).toUpperCase() : "", item: "", qty: "", unit: "", order: Date.now() });
  for (const x of have) { const t = want.find(y => y.id === x.taskId);
    if (!t) { if (!x.item) await remove("shiftItems", x.id); }
    else if ((x.task || "") !== (t.text || "") || (x.reg || "") !== (v.reg || "")) await patch("shiftItems", x.id, { task: t.text || "", reg: v.reg || "" }); }
}
/* tâche cochée « Uncompleted maintenance task – to hand over » : elle passe automatiquement au shift suivant,
   dans la section 1 (ligne todo liée : fromTask) ET dans le Tech Log de l'avion de ce shift (tâche liée : from).
   La ligne d'avion du shift suivant est créée si l'escale n'en a pas encore. Décochée : les copies encore vides sont retirées.
   Quand la tâche reprise reçoit une action, la ligne de la section 1 est cochée faite. */
const uncSrc = tid => S.shiftItems.find(x => x.kind === "visit" && (x.tasks || []).some(t => t.id === tid && t.unc));
async function taskUncSync(v) {
  const nid = hoId(...nextShift(v.ho.slice(0, 10), v.ho.slice(11))), gid = visitGid(v);
  const want = (v.tasks || []).filter(t => t.unc && t.text);
  const todos = S.shiftItems.filter(x => x.kind === "todo" && x.ho === nid && x.fromVisit === v.id);
  let nv = S.shiftItems.find(x => x.kind === "visit" && x.ho === nid && visitGid(x) === gid);
  if (want.length && !nv) {
    const shared = Object.fromEntries(VISIT_SHARED.map(k => [k, v[k] ?? ""]));
    const nidv = await save("shiftItems", null, Object.assign({ kind: "visit", ho: nid, visitId: gid, crs: [], mech: [], tasks: [], order: v.order || Date.now() }, shared));
    if (!v.visitId) await patch("shiftItems", v.id, { visitId: gid });
    nv = await waitFind("shiftItems", nidv) || { id: nidv, ho: nid, tasks: [] };
  }
  if (nv) {
    let nt = visitTasks(nv).filter(t => t.id !== "legacy").map(t => Object.assign({}, t)), ch = false;
    for (const t of want) { const c = nt.find(y => y.from === t.id);
      if (!c) { nt.push({ id: uid(), text: t.text, action: "", logPage: t.logPage || "", wo: t.wo || "", techs: [], from: t.id }); ch = true; }
      else if (!c.action && c.text !== t.text) { c.text = t.text; ch = true; } }
    const drop = nt.filter(y => y.from && !y.action && !(y.techs || []).length && (v.tasks || []).some(t => t.id === y.from && !t.unc));
    if (drop.length) { nt = nt.filter(y => !drop.includes(y)); ch = true; }
    if (ch) { const line = t => [t.text, t.logPage ? "LP " + t.logPage : "", t.wo ? "WO " + t.wo : ""].filter(Boolean).join(" · ");
      await patch("shiftItems", nv.id, { tasks: nt, planned: nt.map(t => "- " + line(t)).join("\n") }); }
  }
  for (const t of want) { const x = todos.find(y => y.fromTask === t.id), note = [t.action ? tr("Fait jusqu'ici") + " : " + t.action : "", t.logPage ? "LP " + t.logPage : "", t.wo ? "WO " + t.wo : ""].filter(Boolean).join(" · ");
    if (!x) await save("shiftItems", null, { kind: "todo", ho: nid, reg: v.reg || "", text: t.text, note, unc: true, fromVisit: v.id, fromTask: t.id, visitRef: nv ? nv.id : "", order: Date.now() });
    else if (x.text !== t.text || (x.note || "") !== note || x.reg !== (v.reg || "")) await patch("shiftItems", x.id, { text: t.text, note, reg: v.reg || "" }); }
  for (const x of todos) if (!want.some(t => t.id === x.fromTask) && !x.done) await remove("shiftItems", x.id);
  /* tâches reprises de ce shift qui ont reçu une action : la ligne de la section 1 du shift est faite */
  for (const t of (v.tasks || []).filter(t => t.from && t.action)) for (const x of S.shiftItems.filter(y => y.kind === "todo" && y.ho === v.ho && y.fromTask === t.from && !y.done)) await patch("shiftItems", x.id, { done: true });
}
const equipTodo = id => hoItems(id, "equip").filter(x => x.taskId && !String(x.item || "").trim());

/* 3. équipement et matériel */
function shiftEquip(id) {
  const rows = hoItems(id, "equip"), ed = hoEd(id);
  return sec(3, "Équipement et matériel", "Équipements et consommables utilisés, par client ou utilisateur.", ed ? `<button class="btn sm" data-a="equip-form" data-ho="${id}">Ajouter</button>` : "",
    (equipTodo(id).length ? `<div class="banner warn">${esc(tr("Équipement à renseigner pour"))} ${equipTodo(id).length} ${esc(tr(equipTodo(id).length > 1 ? "tâches" : "tâche"))} ${esc(tr("du Tech Log : le shift ne peut pas être remis tant que ces lignes sont vides."))}</div>` : "") +
    (rows.length ? `<div class="tablewrap"><table><thead><tr><th>Client / utilisateur</th><th>Avion</th><th>Équipement ou matériel</th><th class="r">Quantité</th><th>Remarque</th></tr></thead><tbody>${rows.map(x => `<tr class="${ed ? "click" : ""}" ${ed ? `data-a="equip-form" data-ho="${id}" data-id="${x.id}"` : ""}>
      <td class="mono"><b>${esc(x.user || "")}</b></td><td class="mono">${esc(x.reg || "")}</td><td>${x.taskId && !String(x.item || "").trim() ? `<span class="chip sm bad">${esc(tr("À remplir"))}</span>` : esc(x.item || "")}${x.task ? `<div class="muted small">${esc(tr("Tâche"))} : ${esc(x.task)}</div>` : ""}</td><td class="r num">${esc(x.qty ?? "")} ${esc(x.unit || "")}</td><td class="small">${esc(x.note || "")}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="pad muted">Rien de noté.</div>`));
}
ACTIONS["equip-form"] = el => {
  const x = S.shiftItems.find(i => i.id === el.dataset.id) || { kind: "equip", ho: el.dataset.ho, qty: 1 };
  const users = Array.from(new Set(["CHALLENGE", ...S.clients.map(c => c.code).filter(Boolean), ...S.shiftItems.filter(i => i.kind === "equip").map(i => i.user).filter(Boolean)]));
  const items = Array.from(new Set([...S.products.filter(p => ["materiel", "autre"].includes(p.kind)).map(p => p.name), ...S.shiftItems.filter(i => i.kind === "equip").map(i => i.item).filter(Boolean)]));
  const m = modal(`${mHead(x.id ? "Équipement et matériel" : "Nouvel équipement ou matériel")}<form><div class="body"><div class="fields">
    <label class="f">Client / utilisateur<input id="eq-user" class="mono" list="eq-users" value="${esc(x.user || "")}" required></label><datalist id="eq-users">${users.map(u => `<option value="${esc(u)}">`).join("")}</datalist>
    ${x.task ? `<div class="hint wide" style="grid-column:1/-1">${esc(tr("Lié à la tâche du Tech Log"))} : <b>${esc(x.task)}</b></div>` : ""}${field("eq-reg", "Avion (si applicable)", x.reg, { cls: "mono" })}
    <label class="f wide">Équipement ou matériel<input id="eq-item" list="eq-items" value="${esc(x.item || "")}" required></label><datalist id="eq-items">${items.map(u => `<option value="${esc(u)}">`).join("")}</datalist>
    ${field("eq-qty", "Quantité", x.qty, { type: "number", step: "0.01" })}${field("eq-unit", "Unité", x.unit, { ph: "EA, HR…" })}${field("eq-note", "Remarque", x.note, { wide: true })}</div></div>
    <footer>${x.id ? `<div class="left"><button type="button" class="btn danger" data-a="item-del" data-id="${x.id}">Supprimer</button></div>` : ""}<button type="button" class="btn" data-close>Annuler</button><button class="btn primary" ${dis()}>Enregistrer</button></footer></form>`);
  m.querySelector("form").onsubmit = async e => { e.preventDefault(); await save("shiftItems", x.id, Object.assign(strip(x), { user: val("eq-user").toUpperCase(), reg: val("eq-reg").toUpperCase(), item: val("eq-item"), qty: +val("eq-qty") || 0, unit: val("eq-unit"), note: val("eq-note"), order: x.order || Date.now() })); closeModal(); };
};

/* 4. Station Control */
function shiftChecks(id, h) {
  const ed = hoEd(id), ck = h.checks || {};
  const miss = stationChecks().filter(c => !ck[c]).length;
  return sec(4, "Station Control", "Contrôles de fin de shift.", "",
    `${miss && !(h.out && h.out.at) ? `<div class="banner warn">${esc(tr("Tous les contrôles doivent être cochés avant de remettre le shift."))} (${miss} ${esc(tr(miss > 1 ? "restants" : "restant"))})</div>` : ""}<div class="pad stack"><div class="ho-checks">${stationChecks().map((c, i) => { const x = ck[c]; return `<label class="chk"><input type="checkbox" data-hock="${esc(c)}" data-ho="${id}" ${x ? "checked" : ""} ${ed ? "" : "disabled"}> ${esc(c)}${x ? ` <span class="muted small">· ${esc(x.by || "")} ${fmtDT(x.at)}</span>` : ""}</label>`; }).join("")}</div>
    ${field("ho-ckn", "Remarque Station Control", h.checkNote, { type: "textarea" })}</div>`);
}
async function hoPatch(id, data) {
  const [date, sh] = [id.slice(0, 10), id.slice(11)], h = hoDoc(id);
  if (h) await patch("handovers", id, data); else await save("handovers", id, Object.assign({ date, shift: sh }, data));
}
const meName = () => (ME && ME.name) || tr("Moi");
document.addEventListener("change", e => {
  const t = e.target; if (!t.dataset) return;
  if (t.dataset.hock != null) { const ck = Object.assign({}, hoDoc(t.dataset.ho)?.checks || {}); if (t.checked) ck[t.dataset.hock] = { by: meName(), at: new Date().toISOString() }; else delete ck[t.dataset.hock]; hoPatch(t.dataset.ho, { checks: ck }); }
  if (["ho-ckn", "ho-fm", "ho-add"].includes(t.id) && UI.shift && !hoEd(hoId(...UI.shift))) { toast(tr("Ce shift a été remis : il est verrouillé.")); render(true); return; }
  if (t.id === "ho-ckn") hoPatch(hoId(...UI.shift), { checkNote: t.value.trim() });
  if (t.id === "ho-fm") hoPatch(hoId(...UI.shift), { foreman: t.value });
  if (t.id === "ho-add" && t.value) { const id = hoId(...UI.shift); hoPatch(id, { extra: Array.from(new Set([...(hoDoc(id)?.extra || []), t.value])) }).then(() => typeof API !== "undefined" && API && API.refresh && API.refresh()); }
  if (t.id === "wall-date" && t.value) { UI.wallShift = [t.value, (UI.wallShift || currentShift())[1]]; render(true); }
  if (t.id === "shift-date" && t.value) { UI.shift = [t.value, UI.shift[1]]; UI.shiftPinned = true; render(true); }
});

/* en tête du shift : tout le personnel disponible, par fonction ; un commentaire possible par personne (nom surligné) */
const shiftCrewList = (date, sh, h) => { const ros = onShift(date, sh), extra = (h.extra || []).map(staff).filter(Boolean); return [...new Set([...ros, ...extra])].sort(staffSort); };
function shiftManpower(id, date, sh, h) {
  const crew = shiftCrewList(date, sh, h), notes = h.crewNotes || {}, ed = hoEd(id) && !readOnly;
  const fm = staff(h.foreman) || crew.find(p => ["lead", "foreman"].includes(p.function));
  const groups = []; crew.forEach(p => { const k = p.function || "other"; let g = groups.find(x => x.k === k); if (!g) groups.push(g = { k, l: STAFF_FN[k] || "Other", list: [] }); g.list.push(p); });
  const chip = p => { const n = (notes[p.id] || "").trim();
    return `<${ed ? "button type=\"button\" data-a=\"crew-note\"" : "span"} data-id="${p.id}" class="mp-chip${n ? " has-note" : ""}" ${ed ? `title="${esc(tr(n ? "Edit the comment" : "Add a comment"))}"` : ""}><b>${esc(p.name)}</b>${n ? `<span class="mp-note">${esc(n)}</span>` : ""}</${ed ? "button" : "span"}>`; };
  return `<section class="panel ho-mp"><div class="pad"><div class="row-sb"><h3>👷 ${esc(tr("Manpower on shift"))} <span class="muted small">(${crew.length})</span></h3>${fm ? `<span class="small">${esc(tr("Shift Foreman / Lead Engineer"))} : <b>${esc(fm.name)}</b></span>` : ""}</div>
    ${crew.length ? `<div class="mp-groups">${groups.map(g => `<div class="mp-g"><div class="mp-gl small muted">${esc(tr(g.l))}</div><div class="mp-list">${g.list.map(chip).join("")}</div></div>`).join("")}</div>
    ${ed ? `<div class="small muted">${esc(tr("Click a name to add a comment (e.g. only night shifts until 04 Dec). Names with a comment are highlighted."))}</div>` : ""}`
    : `<div class="muted small">${esc(tr("Nobody on the roster for this shift."))}</div>`}</div></section>`;
}
ACTIONS["crew-note"] = el => {
  const id = hoId(...UI.shift), h = hoDoc(id) || {}, p = staff(el.dataset.id); if (!p) return;
  if (!hoEd(id)) { toast(tr("Ce shift a été remis : il est verrouillé.")); return; }
  const m = modal(`${mHead(esc(p.name))}<form><div class="body">${field("cn-text", "Comment for this shift", (h.crewNotes || {})[p.id] || "", { type: "textarea", wide: true })}</div>
    <footer><button type="button" class="btn" data-close>${esc(tr("Annuler"))}</button><button class="btn primary">${esc(tr("Enregistrer"))}</button></footer></form>`);
  m.querySelector("#cn-text").focus();
  m.querySelector("form").onsubmit = async e => { e.preventDefault(); const t = val("cn-text").trim().slice(0, 300), cn = Object.assign({}, hoDoc(id)?.crewNotes || {});
    if (t) cn[p.id] = t; else delete cn[p.id]; await hoPatch(id, { crewNotes: cn }); closeModal(); render(true); };
};
/* 5. manpower et signatures */
function shiftCrew(id, date, sh, h) {
  const ed = hoEd(id), extra = (h.extra || []).map(staff).filter(Boolean);
  const crew = shiftCrewList(date, sh, h), fms = crew.filter(p => ["lead", "foreman"].includes(p.function));
  const others = staffActive().filter(p => !crew.includes(p)).sort(staffSort);
  const nxt = nextShift(date, sh);
  return sec(5, "Manpower et signatures", "Personnel du shift d'après le roster. La signature confirme la remise du shift, pas un travail sur avion.", "",
    `<div class="pad stack"><div class="fields">${field("ho-fm", "Shift Foreman", h.foreman || (fms[0] && fms[0].id) || "", { type: "select", options: [["", "—"], ...crew.map(p => [p.id, p.name])] })}
      ${ed && others.length ? `<label class="f">Ajouter au shift<select id="ho-add"><option value="">—</option>${others.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>` : ""}</div>
    <div class="tablewrap"><table><thead><tr><th>Nom</th><th>Fonction</th><th>Qualifications</th><th></th></tr></thead><tbody>${crew.map(p => { const x = rcell(p.id, date); return `<tr><td><b>${esc(p.name)}</b></td><td class="small">${esc(STAFF_FN[p.function] || "")}</td><td>${ratingChips(p)}</td>
      <td class="small">${extra.includes(p) ? `<span class="chip sm" title="${esc(tr("Added to this shift: the roster was updated automatically"))}">${esc(tr("Added · roster updated"))}</span>${ed ? ` <button class="x" data-a="ho-rm" data-id="${p.id}" aria-label="Retirer">×</button>` : ""}` : x && rcode(x.c).k === "custom" ? esc(cellTxt(x)) : ""}</td></tr>`; }).join("") || `<tr><td colspan="4" class="muted">Personne au roster pour ce shift.</td></tr>`}</tbody></table></div>
    <div class="ho-sum"><div class="row-sb"><b>${esc(tr("Résumé du shift"))}</b>${ed && !readOnly ? `<span class="row-g">${typeof AI !== "undefined" || SERVER ? `<button class="btn sm" data-a="ho-sum" data-ai="1">✦ ${esc(tr(h.summary?.text ? "Refaire avec Huginn" : "Rédiger avec Huginn"))}</button>` : ""}<button class="btn sm" data-a="ho-sum">${esc(tr(h.summary?.text ? "Modifier" : "Écrire"))}</button></span>` : ""}</div>
      ${h.summary?.text ? `<div class="pre">${esc(h.summary.text)}</div><div class="small muted">${h.summary.ai ? `✦ ${esc(tr("Brouillon de Huginn, relu et validé par"))}` : esc(tr("Écrit par"))} ${esc(h.summary.by || "")} · ${fmtDT(h.summary.at)} · ${esc(tr("envoyé avec la page Notion"))}</div>`
        : `<div class="small muted">${esc(tr("Quelques lignes pour le shift suivant : Huginn peut proposer un brouillon à partir du shift, vous le relisez avant de l'enregistrer."))}</div>`}</div>
    <div class="row-g wrap ho-sign"><div class="panel pad"><b>Remis par</b><div>${h.out?.at ? `${esc(h.out.by)} · ${fmtDT(h.out.at)}` : `<span class="muted">Pas encore</span>`}</div>${ed && !h.out?.at ? `<button class="btn sm" data-a="ho-sign" data-k="out" ${prevBlock(id) ? `disabled title="${esc(tr("Le shift précédent n'est pas encore remis et repris."))}"` : ""}>Je remets le shift</button>` : ""}</div>
      <div class="panel pad"><b>Repris par</b> <span class="muted small">(${esc(shiftName(...nxt))})</span><div>${h.in?.at ? `${esc(h.in.by)} · ${fmtDT(h.in.at)}` : `<span class="muted">Pas encore</span>`}</div>${!readOnly && h.out?.at && !h.in?.at ? `<button class="btn sm primary" data-a="ho-sign" data-k="in" ${prevBlock(id) ? `disabled title="${esc(tr("Le shift précédent n'est pas encore remis et repris."))}"` : ""}>Je reprends le shift</button>` : ""}</div>
      ${canReopenShift() && (h.out?.at || h.in?.at) && !readOnly ? `<button class="linkbtn small" data-a="ho-unsign">Annuler les signatures</button>` : ""}</div></div>`);
}
/* résumé du shift : brouillon de Huginn (facultatif), toujours relu et enregistré par une personne */
ACTIONS["ho-sum"] = async el => {
  const id = hoId(...UI.shift), h = hoDoc(id) || {};
  const m = modal(`${mHead(esc(tr("Résumé du shift")) + " · " + esc(shiftName(...UI.shift)))}<form><div class="body">
    <div id="hs-msg"></div>${field("hs-text", "Résumé (relisez et corrigez avant d'enregistrer)", h.summary?.text || "", { type: "textarea", wide: true })}
    <div class="hint">${esc(tr("La CRS reste dans AMOS : le résumé ne dit jamais qu'un avion est remis en service."))}</div></div>
    <footer><button type="button" class="btn" data-a="hs-ai">✦ ${esc(tr("Proposer avec Huginn"))}</button><button type="button" class="btn" data-close>Annuler</button><button class="btn primary">${esc(tr("J'ai relu : enregistrer"))}</button></footer></form>`, "lg");
  m.querySelector("#hs-text").rows = 9;
  let fromAi = !!h.summary?.ai;
  const draft = async () => {
    const box = m.querySelector("#hs-msg"); box.innerHTML = `<div class="banner info small">✦ ${esc(tr("Huginn rédige le brouillon…"))}</div>`;
    try { const r = await API.call("POST", "assistant/shift-summary", { ho: id, lang: UI_LANG === "fr" ? "fr" : "en" }); m.querySelector("#hs-text").value = r.text || ""; fromAi = true;
      box.innerHTML = `<div class="banner warn small">${esc(tr("Brouillon de Huginn : vérifiez chaque ligne avant d'enregistrer."))}</div>`; }
    catch (e) { box.innerHTML = `<div class="banner bad small">${esc(tr(e.message || "Huginn n'a pas pu répondre."))}</div>`; }
  };
  m.querySelector("[data-a=hs-ai]").onclick = e => { e.stopPropagation(); draft(); };
  m.querySelector("form").onsubmit = async e => { e.preventDefault(); const t = val("hs-text").trim();
    await hoPatch(id, { summary: t ? { text: t, by: meName(), at: new Date().toISOString(), ai: fromAi } : null }); closeModal(); render(true); toast(t ? "Résumé enregistré" : "Résumé retiré"); };
  if (el.dataset.ai && SERVER && API) draft();
};
ACTIONS["hs-ai"] = () => { };
ACTIONS["ho-rm"] = el => { const id = hoId(...UI.shift); hoPatch(id, { extra: (hoDoc(id)?.extra || []).filter(x => x !== el.dataset.id) }).then(() => typeof API !== "undefined" && API && API.refresh && API.refresh()); };
ACTIONS["ho-sign"] = el => {
  const id = hoId(...UI.shift), k = el.dataset.k, open = hoItems(id, "visit").filter(v => !visitOff(v) && !visitCheck(v).ok).length;
  /* garde-fou : un équipement coché dans le Tech Log doit être renseigné avant de remettre le shift */
  const pb = prevBlock(id);
  if (pb) { modal(`${mHead(tr("Shift pas encore remis"))}<div class="body">${esc(tr("Le shift précédent"))} <b>${esc(shiftLabel(pb))}</b> ${esc(tr("doit d'abord être remis et repris."))}</div><footer><button class="btn primary" data-close>OK</button></footer>`, "sm"); return; }
  /* et tous les contrôles Station Control (section 4) doivent être cochés */
  const eq = equipTodo(id), ck = (hoDoc(id) || {}).checks || {}, miss = stationChecks().filter(c => !ck[c]), aiN = aiTaskPending(id);
  /* chaque avion : Arrival Flight No., Arrival LogBook No. et toutes les tâches du Tech Log complètes (cadres verts) */
  const inc = hoItems(id, "visit").filter(v => !visitOff(v)).map(v => ({ v, why: [!visitNonAc(v) && !String(v.flight || "").trim() && "Arrival Flight No.", !visitNonAc(v) && !String(v.atl || "").trim() && "Arrival LogBook No.",
    visitTasks(v).filter(t => !t.sp && !t.unc && !tlFull(t, visitNonAc(v))).length && `${visitTasks(v).filter(t => !t.sp && !t.unc && !tlFull(t, visitNonAc(v))).length} Tech Log task(s) not complete`,
    visitTasks(v).filter(t => t.sp && !tlFull(t)).length && `${visitTasks(v).filter(t => t.sp && !tlFull(t)).length} special task(s) not done`].filter(Boolean) })).filter(x => x.why.length);
  const noLead = hoItems(id, "visit").filter(v => !visitOff(v) && !visitNonAc(v) && !(v.crsLead && (v.crs || []).includes(v.crsLead)));
  if (k === "out" && (eq.length || miss.length || aiN || inc.length)) { modal(`${mHead(tr("Shift pas encore remis"))}<div class="body stack">
    ${inc.length ? `<div>Aircraft not complete (section 2, frames must be green):</div><ul>${inc.map(x => `<li><b class="mono">${esc(x.v.reg || "")}</b> · ${esc(x.why.join(", "))}</li>`).join("")}</ul>` : ""}
    ${aiN ? `<div>✦ ${plural(aiN, "tâche")} ${esc(tr("du Tech Log encodée(s) par Huginn à vérifier et valider (section 2) :"))}</div><ul>${hoItems(id, "visit").flatMap(v => visitTasks(v).filter(aiTaskOpen).map(t => `<li><b class="mono">${esc(v.reg || "")}</b> · ${esc(t.text || "")}</li>`)).join("")}</ul>` : ""}
    ${eq.length ? `<div>${esc(tr("Équipement à renseigner (section 3) pour :"))}</div><ul>${eq.map(x => `<li><b class="mono">${esc(x.reg || "")}</b> · ${esc(x.task || "")}</li>`).join("")}</ul>` : ""}
    ${miss.length ? `<div>${esc(tr("Station Control à cocher (section 4) :"))}</div><ul>${miss.map(c => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}</div><footer><button class="btn primary" data-close>OK</button></footer>`, "sm"); return; }
  confirmBox(`${k === "out" ? "Remettre" : "Reprendre"} le shift ${esc(shiftName(...UI.shift))} au nom de ${esc(meName())} ?${open && k === "out" ? `<div class="banner warn small" style="margin-top:8px">${plural(open, "avion")} sans CRS qualifié affecté.</div>` : ""}${noLead.length && k === "out" ? `<div class="banner warn small" style="margin-top:8px">No CRS in charge: ${noLead.map(v => esc(v.reg || "")).join(", ")}</div>` : ""}`,
    async () => { await hoPatch(id, Object.assign({ [k]: { by: meName(), at: new Date().toISOString() } }, k === "out" ? { shDef: shDefOf(id) } : {})); render(true); }, k === "out" ? "Remettre" : "Reprendre");
};
ACTIONS["ho-unsign"] = () => confirmBox("Annuler les signatures de ce shift ?", async () => { await hoPatch(hoId(...UI.shift), { out: null, in: null }); render(true); }, "Annuler les signatures");
ACTIONS["shift-go"] = el => { UI.shiftPinned = true; UI.shiftMonth = null; UI.shift = (+el.dataset.n < 0 ? prevShift : nextShift)(...(UI.shift || currentShift())); render(true); };
ACTIONS["shift-sh"] = el => { UI.shiftPinned = true; UI.shift = [(UI.shift || currentShift())[0], el.dataset.sh]; render(true); };
ACTIONS["shift-now"] = () => { UI.shiftPinned = false; UI.shiftMonth = null; UI.shift = currentShift(); render(true); };
/* page ouverte au changement de shift (08:00 / 20:00 heure de la station) : on passe au nouveau shift en cours,
   sauf si l'utilisateur regarde volontairement un autre shift */
setInterval(() => { try { if (!UI.shift || UI.shiftPinned || document.getElementById("modal-root")?.innerHTML) return; const c = currentShift();
  if (c[0] !== UI.shift[0] || c[1] !== UI.shift[1]) { UI.shift = c; if (/^#shift/.test(location.hash)) render(true); } } catch { } }, 60000);

/* ---- tableau de bord ---- */
WIDGETS.shift_now = { h: 8, t: "Shift en cours", ic: "✈", c: "blue", m: "shift", size: "m", d: "Avions du shift en cours, travail non terminé, CRS manquants.",
  r() { const [d, sh] = currentShift(), id = hoId(d, sh), vs = hoItems(id, "visit"), todo = hoItems(id, "todo").filter(x => !x.done), bad = vs.filter(v => !visitCheck(v).ok);
    return `<div class="w-stats">${wStat(vs.length, "avions")}${wStat(todo.length, "non terminés", todo.length ? "warn" : "")}${wStat(bad.length, "sans CRS qualifié", bad.length ? "bad" : "")}</div>
      <div class="w-list">${vs.slice(0, 5).map(v => `<div class="list-row"><span><b class="mono">${esc(v.reg)}</b> <span class="muted small">${esc(v.acType || "")} · ${esc(zHM(v.arr))}/${esc(zHM(v.dep))} UTC</span></span><span class="small">${(v.crs || []).map(s => esc(sName(s))).join(", ")}</span></div>`).join("") || wEmpty("Aucun avion pour ce shift.")}</div>${wLink("shift", "Ouvrir le shift")}`; },
  go() { UI.shiftPinned = false; UI.shift = currentShift(); } };

/* ---- Flightradar24 (facultatif : clé de l'offre API FR24 ; sans clé, les heures se saisissent à la main) ---- */
let FR24 = null;
async function fr24Status() { if (!SERVER || !API || !ME) return null; if (FR24) return FR24; try { FR24 = await API.call("GET", "fr24/status"); } catch { FR24 = { configured: false }; } return FR24; }
const utcHM = iso => { if (!iso) return ""; const d = new Date(iso); return isNaN(d) ? "" : `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const zHM = t => t ? t + "Z" : "—";   /* heure saisie en UTC, affichée avec son repère */
function fr24Line(v) {
  const f = v.fr24; if (!f) return "";
  const st = stationIata(), L = f.live, P = f.last;
  let t = "";
  if (L && L.src === "ADSBx") {   // position en direct ADS-B Exchange (sans origine / destination)
    const d = L.dist != null ? ` · ${L.dist} km from ${st}` : "";
    return `<div class="small muted" title="ADS-B Exchange · ${esc(fmtDT(L.at || f.at))}">ADSBx · ${L.ground ? `On the ground${L.dist != null && L.dist < 5 ? " at " + st : d}` : `Airborne${L.flight ? " " + esc(L.flight) : ""} · FL${Math.round((L.alt || 0) / 100)} · ${L.gspeed || 0} kt${d}`}</div>`;
  }
  if (L) t = `Airborne ${L.from || "?"} → ${L.to || "?"}${L.eta ? " · ETA " + utcHM(L.eta) + "Z" : ""}`;
  else if (P && P.landed) t = `Landed ${utcHM(P.landed)}Z${P.to ? " at " + P.to : ""}${P.from ? " (from " + P.from + ")" : ""}`;
  else if (P && P.takeoff) t = `Departed ${utcHM(P.takeoff)}Z${P.from ? " from " + P.from : ""}${P.to ? " to " + P.to : ""}`;
  else t = "No flight in the last 72 h (FR24 does not give scheduled flights)";
  return `<div class="small ${L && st && L.to && L.to !== st ? "txt-warn" : "muted"}" title="Flightradar24 · ${esc(fmtDT(f.at))}">FR24 · ${esc(tr(t))}</div>`;
}
/* heure locale de la station → instant UTC (ms) ; stationUtcM en minutes depuis minuit (au-delà de 24 h = jours suivants) */
function stationUtcM(date, min) {
  const d = addDays(date, Math.floor(min / 1440)), m = ((min % 1440) + 1440) % 1440, hm = `${pad(Math.floor(m / 60))}:${pad(m % 60)}`, tz = stationTz(), guess = Date.parse(`${d}T${hm}:00Z`);
  if (!tz) return new Date(`${d}T${hm}:00`).getTime();
  try { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(guess)).map(x => [x.type, x.value]));
    const asLocal = Date.parse(`${p.year}-${p.month}-${p.day}T${pad(+p.hour % 24)}:${p.minute}:00Z`); return guess - (asLocal - guess); } catch { return guess; }
}
const stationUtc = (date, hour) => stationUtcM(date, Math.round(hour * 60));
/* fenêtre UTC d'un shift (horaire figé du shift remis, sinon le découpage) */
const shiftWindow = id => { const d = id.slice(0, 10), x = shDefOf(id); return [stationUtcM(d, x.a), stationUtcM(d, x.b)]; };
/* clic sur Flightradar24 : les avions du shift, plus ceux de la section Avions ; un avion suivi qui vole vers la station
   et n'est pas encore dans le shift y est ajouté (ligne créée automatiquement). La mise à jour automatique ne crée rien. */
async function fr24Run(id, quiet, create = !quiet) {
  let vs = hoItems(id, "visit").filter(v => v.reg && !visitNonAc(v));
  const isCur = id === hoId(...currentShift());   // les avions ne sont ajoutés que dans le shift en cours
  const fleet = !create || !isCur ? [] : (S.aircraft || []).filter(a => a.active !== false && a.reg && !vs.some(v => normReg(v.reg) === normReg(a.reg)));
  if (!vs.length && !fleet.length) { if (!quiet) toast("Aucune immatriculation dans ce shift."); return; }
  const r = await API.call("POST", "fr24/track", { regs: [...vs.map(v => v.reg), ...fleet.map(a => a.reg)], station: stationIata() });
  const key = s => String(s || "").toUpperCase().replace(/[^A-Z0-9-]/g, "");
  const added = [];
  /* avion suivi à ajouter : en vol vers la station, ou posé à la station pendant ce shift et pas encore reparti */
  for (const a of fleet) { const x = r.items[key(a.reg)]; if (!x) continue;
    const rot = fr24Rot({ ho: id, fr24: x }), inbound = x.live && x.live.to === stationIata(), here = !x.live && rot && rot.arr && !rot.dep;
    if (!inbound && !here) continue;
    const c = acClient(a), nid = await save("shiftItems", null, { kind: "visit", ho: id, reg: normReg(a.reg), acType: a.acType || "", clientId: c ? c.id : "", crs: [], mech: [], auto: "fr24", order: Date.now() });
    added.push(a.reg); vs = [...vs, { id: nid, reg: a.reg }]; }
  let found = 0, filled = 0;
  for (const v of vs) { const x = r.items[key(v.reg)]; if (!x) continue; if (x.live || x.last) found++;
    if (x.arr || x.dep) filled++;
    const fr24 = Object.assign({ at: r.at }, x.live ? { live: x.live } : {}, x.last ? { last: x.last } : {}, x.arr ? { arr: x.arr } : {}, x.dep ? { dep: x.dep } : {});
    /* ATA / ATD : heures réelles de l'historique Flightradar24 (atterrissage / décollage), seulement si rien n'est saisi à la main */
    const cur = S.shiftItems.find(y => y.id === v.id) || v, rot = fr24Rot({ ho: id, fr24 }), act = {};
    if (rot && rot.arr && !rot.arr.eta && rot.arr.ms != null && !cur.ata) act.ata = utcHM(new Date(rot.arr.ms).toISOString());
    if (rot && rot.dep && rot.dep.ms != null && !cur.atd) act.atd = utcHM(new Date(rot.dep.ms).toISOString());
    /* Arrival Flight No. : rempli par Flightradar24 s'il est vide (affiché en bleu tant qu'on ne le modifie pas) */
    if (rot && rot.arr && rot.arr.fl && !cur.flight) { act.flight = rot.arr.fl; act.flightAuto = true; }
    await patch("shiftItems", v.id, Object.assign({ fr24 }, act)); }
  FR24ERR = (r.errors || []).join(" · ");
  try { await schedRun(id, vs); } catch (e) { }   // schedules never block Flightradar24
  let fidsN = "";
  try { fidsN = await fidsRun(id, vs); } catch (e) { fidsN = e.message; }   // le FIDS ne bloque jamais Flightradar24
  if (!quiet) toast(FR24ERR ? tr(FR24ERR) : `Flightradar24: ${found} of ${vs.length} aircraft with a recent flight${filled ? `, times known for ${filled}` : ""}.` + (added.length ? " Added to the shift, flying to the station: " + added.join(", ") + "." : fleet.length ? ` Tracked aircraft checked: ${fleet.length}, none inbound or on the ground at the station.` : "") + (typeof fidsN === "number" ? ` FIDS ${stationIata() || "TLV"}: ${fidsN} ${fidsN === 1 ? "flight" : "flights"} found.` : fidsN ? ` FIDS ${stationIata() || "TLV"}: ${tr(fidsN)}.` : ""));
  if (quiet && FR24ERR) render(true);
}
let FR24ERR = "";
ACTIONS["fr24-track"] = async el => { el.disabled = true; try { await fr24Run(el.dataset.ho); } catch (e) { toast(tr(e.message)); } el.disabled = false; };
/* shift en cours : le bouton Flightradar24 se lance tout seul toutes les heures (avions du shift + avions suivis en vol vers
   la station ajoutés), tant que l'application est ouverte quelque part. L'heure du dernier passage est partagée (fiche du shift),
   donc deux navigateurs ouverts ne doublent pas les appels (chaque appel consomme des crédits FR24). */
const FR24_EVERY = 60 * 60000;
let fr24Auto = {};
function fr24AutoRun() {
  if (!FR24 || !FR24.configured || readOnly) return;
  const [d, sh] = currentShift(), id = hoId(d, sh), vs = hoItems(id, "visit").filter(v => v.reg && !visitNonAc(v));
  if (!vs.length && !(S.aircraft || []).some(a => a.active !== false)) return;
  const last = Math.max(fr24Auto[id] || 0, Date.parse((hoDoc(id) || {}).fr24At) || 0);
  if (Date.now() - last < FR24_EVERY) return;
  fr24Auto[id] = Date.now();
  fr24Run(id, true, true).then(() => hoPatch(id, { fr24At: new Date().toISOString() })).then(() => render(true)).catch(e => { FR24ERR = e.message; render(true); });
}
setInterval(() => { try { if (SERVER && FR24) fr24AutoRun(); } catch { } }, 5 * 60000);
function fr24CardShell() {
  if (!SERVER || !isAdmin()) return "";
  return `<div class="panel" style="max-width:820px;margin-bottom:16px"><div class="pad stack"><h3 class="np">Flightradar24</h3><div id="fr24-box"><div class="muted">Chargement…</div></div></div></div>`;
}
async function loadFr24() {
  const box = document.getElementById("fr24-box"); if (!box) return;
  FR24 = null; const s = await fr24Status();
  box.innerHTML = `<div class="small">Suivi des avions du shift par immatriculation (en vol, ETA, atterrissage). Il faut une clé de l'<b>offre API</b> de Flightradar24 (fr24api.flightradar24.com), différente de l'abonnement Premium de l'application. Sans clé, les heures ARR / DEP se saisissent à la main.</div>
    <div class="row-g wrap">${s && s.fr24 ? `<span class="chip good">Clé enregistrée ${esc(s.hint || "")}</span><button class="btn sm" data-a="fr24-test">Tester</button><button class="btn sm" data-a="fr24-off">Retirer la clé</button>` : `<span class="chip">Non configuré</span>`}
    <input type="password" id="fr24-key" placeholder="${esc(tr("Clé API Flightradar24"))}" autocomplete="off" style="min-width:260px"><button class="btn sm primary" data-a="fr24-save">Enregistrer la clé</button></div>
    ${s && s.fr24 ? `<div class="row-g wrap"><span class="small">Diagnostic : ce que Flightradar24 répond pour une immatriculation</span><input id="fr24-dreg" class="mono" placeholder="9H-CAC" style="width:120px"><button class="btn sm" data-a="fr24-diag">Diagnostiquer</button></div><pre class="small" id="fr24-dout" style="white-space:pre-wrap;max-height:320px;overflow:auto" hidden></pre>` : ""}
    <h4 class="np" style="margin-top:10px">ADS-B Exchange (RapidAPI)</h4>
    <div class="small">Live position of the shift aircraft (airborne or on the ground, altitude, speed, distance from the station), used when Flightradar24 does not see the aircraft live, or alone without FR24. No flight history: arrival and departure times still come from FR24 or are typed in. Key: on <b>rapidapi.com</b>, subscribe to <b>ADSBexchange</b> (adsbexchange-com1), then copy your <span class="mono">X-RapidAPI-Key</span>.</div>
    <div class="row-g wrap">${s && s.adsbx ? `<span class="chip good">Key saved</span><button class="btn sm" data-a="adsbx-test">Test</button><button class="btn sm" data-a="adsbx-off">Remove the key</button>` : `<span class="chip">Not configured</span>`}
    <input type="password" id="adsbx-key" placeholder="X-RapidAPI-Key" autocomplete="off" style="min-width:260px"><button class="btn sm primary" data-a="adsbx-save">Save the key</button></div>
    <h4 class="np" style="margin-top:10px">Flight schedules (AeroDataBox, RapidAPI)</h4>
    <div class="small">Scheduled, estimated and actual times, terminal, gate and status by flight number, for Huginn's flight checks (FR24 has no schedules). It uses the same RapidAPI key as ADS-B Exchange: on <b>rapidapi.com</b>, also subscribe to <b>AeroDataBox</b> (the free Basic plan is enough to start).</div>
    ${s && s.adsbx ? `<div class="row-g wrap"><button class="btn sm" data-a="adb-test">Test schedules</button></div>` : ""}`;
}
ACTIONS["adb-test"] = async () => { try { const r = await API.call("POST", "fr24/schedule-test", { flight: "LH2283" }); toast(r.found ? "AeroDataBox OK: schedules available" : "AeroDataBox answers, but no LH2283 today"); } catch (e) { toast(tr(e.message)); } };
ACTIONS["adsbx-save"] = async () => { const k = val("adsbx-key"); if (!k) return; try { await API.call("POST", "adsbx/config", { key: k }); toast("ADS-B Exchange key saved"); } catch (e) { toast(tr(e.message)); } loadFr24(); };
ACTIONS["adsbx-off"] = () => confirmBox("Remove the ADS-B Exchange key?", async () => { await API.call("POST", "adsbx/config", { key: "" }); loadFr24(); }, "Remove");
ACTIONS["adsbx-test"] = async () => { try { const r = await API.call("POST", "adsbx/test", {}); toast("ADS-B Exchange connection OK"); } catch (e) { toast(tr(e.message)); } };
ACTIONS["fr24-diag"] = async el => {
  const reg = val("fr24-dreg"), out = document.getElementById("fr24-dout"); if (!reg) return;
  el.disabled = true; out.hidden = false; out.textContent = tr("Interrogation de Flightradar24…");
  try { const r = await API.call("POST", "fr24/diag", { reg });
    out.textContent = r.results.map(x => `${x.endpoint}  ${JSON.stringify(x.params)}\n` + (x.ok ? `→ ${x.count} ${tr("résultat(s)")}; ${tr("champs")} : ${x.keys.join(", ")}\n${x.sample.map(s => "  " + JSON.stringify(s)).join("\n")}` : `→ ${tr("erreur")} : ${x.error}`)).join("\n\n"); }
  catch (e) { out.textContent = tr(e.message); }
  el.disabled = false;
};
ACTIONS["fr24-save"] = async () => { const k = val("fr24-key"); if (!k) return; try { await API.call("POST", "fr24/config", { key: k }); toast("Clé Flightradar24 enregistrée"); } catch (e) { toast(tr(e.message)); } loadFr24(); };
ACTIONS["fr24-off"] = () => confirmBox("Retirer la clé Flightradar24 ?", async () => { await API.call("POST", "fr24/config", { key: "" }); loadFr24(); }, "Retirer");
ACTIONS["fr24-test"] = async () => { try { await API.call("POST", "fr24/test", {}); toast("Connexion Flightradar24 OK"); } catch (e) { toast(tr(e.message)); } };

/* ---- Notion : page du handover (sous la page parente choisie dans Paramètres ; jeton gardé sur le serveur) ---- */
let NOTION = null;
async function notionStatus() { if (!SERVER || !API || !ME) return null; if (NOTION) return NOTION; try { NOTION = await API.call("GET", "notion/status"); } catch { NOTION = { configured: false }; } return NOTION; }
ACTIONS["ho-notion"] = el => {
  const id = el.dataset.ho, h = hoDoc(id) || {}, [date, sh] = [id.slice(0, 10), id.slice(11)];
  const crew = shiftCrewList(date, sh, h).map(p => p.id);
  confirmBox(`${h.notion?.url ? "Renvoyer" : "Envoyer"} le handover ${esc(shiftName(date, sh))} vers Notion ?<div class="muted small" style="margin-top:6px">${esc(tr(h.notion?.url ? "La page déjà envoyée pour ce shift sera remplacée (l'ancienne va dans la corbeille de Notion)." : "Une page est créée sous la page Notion choisie dans Paramètres, avec les 5 sections."))}</div>`, async () => {
    el.disabled = true;
    try { const r = await API.call("POST", "notion/push", { ho: id, crew, checks: stationChecks() }); toast(r.replaced ? "Page Notion remplacée" : "Handover envoyé vers Notion"); }
    catch (e) { toast(tr(e.message)); }
    el.disabled = false;
  }, h.notion?.url ? "Renvoyer" : "Envoyer");
};
function notionCardShell() { return isAdmin() ? `<section class="panel"><div class="pad"><h3>Notion (handover)</h3><div class="muted small">Le handover de chaque shift est écrit sous une seule page Notion, choisie ici. L'outil ne modifie jamais une autre page. Dans Notion : créez une intégration interne, copiez son jeton, puis ajoutez l'intégration à cette page (••• › Connexions).</div></div><div class="pad" id="notion-card"><span class="muted">…</span></div></section>` : ""; }
async function loadNotion() {
  const el = document.getElementById("notion-card"); if (!el) return;
  NOTION = null; const s = await notionStatus();
  el.innerHTML = `<div class="stack"><div class="row-g wrap">${s && s.token ? `<span class="chip good">Jeton enregistré ${esc(s.hint || "")}</span><button class="btn sm" data-a="notion-off">Retirer le jeton</button>` : `<span class="chip">Pas de jeton</span>`}
    <input type="password" id="notion-token" placeholder="${esc(tr("Jeton d'intégration Notion"))}" autocomplete="off" style="min-width:260px"><button class="btn sm primary" data-a="notion-save">Enregistrer le jeton</button></div>
    <div class="row-g wrap"><input id="notion-parent" placeholder="${esc(tr("Lien de la page Notion du handover"))}" value="${esc(s && s.parent ? s.parent : "")}" class="mono" style="min-width:320px"><button class="btn sm" data-a="notion-parent">Enregistrer la page</button>${s && s.configured ? `<button class="btn sm" data-a="notion-test">Tester</button>` : ""}</div></div>`;
}
ACTIONS["notion-save"] = async () => { const k = val("notion-token"); if (!k) return; try { await API.call("POST", "notion/config", { token: k }); toast("Jeton Notion enregistré"); } catch (e) { toast(tr(e.message)); } loadNotion(); };
ACTIONS["notion-parent"] = async () => { try { await API.call("POST", "notion/config", { parent: val("notion-parent") }); toast("Page Notion enregistrée"); } catch (e) { toast(tr(e.message)); } loadNotion(); };
ACTIONS["notion-off"] = () => confirmBox("Retirer le jeton Notion ?", async () => { await API.call("POST", "notion/config", { token: "" }); loadNotion(); }, "Retirer");
ACTIONS["notion-test"] = async () => { try { const r = await API.call("POST", "notion/test", {}); toast(tr("Connexion Notion OK") + " · " + (r.title || "")); } catch (e) { toast(tr(e.message)); } };

/* ---- OneDrive : scans par avion du shift (rangés dans <racine>/<mois>/<date> Day|Night/<immat>) ---- */
let OD = null;
async function odStatus() { if (!SERVER || !API || !ME) return null; if (OD) return OD; try { OD = await API.call("GET", "onedrive/status"); } catch { OD = { configured: false }; } return OD; }
function odScansHtml(v) {
  const list = (v.scans || []).slice().reverse();
  if (!(OD && OD.configured) && !list.length) return "";
  return `<div class="stack od-scans"><b>Scans (OneDrive)</b><div class="row-g wrap">${list.map(f => `<a class="btn sm" href="${esc(f.url)}" target="_blank" rel="noopener" title="${esc((f.by || "") + " · " + fmtDT(f.at))}">${esc(f.name)} ↗</a>`).join("") || `<span class="muted small">Aucun scan.</span>`}
    ${OD && OD.configured && !readOnly ? `<label class="btn sm primary">+ Scanner / joindre<input type="file" id="od-file" accept="application/pdf,image/*" capture="environment" multiple hidden></label>` : ""}</div></div>`;
}
function odWire(m, v) {
  m.querySelector("#od-file")?.addEventListener("change", async e => {
    const files = [...e.target.files]; e.target.value = ""; if (!files.length) return;
    for (const f of files) { toast(tr("Envoi vers OneDrive…") + " " + f.name);
      try { await API.postFile("onedrive/upload", f, { item: v.id }); } catch (x) { toast(tr(x.message)); return; } }
    toast(files.length > 1 ? "Scans rangés dans OneDrive" : "Scan rangé dans OneDrive");
    if (API.refresh) await API.refresh();
    setTimeout(() => { const nv = S.shiftItems.find(i => i.id === v.id); const box = document.querySelector(".od-scans"); if (nv && box) { box.outerHTML = odScansHtml(nv); odWire(document.querySelector(".modal"), nv); } }, 400);
  });
}
function odCardShell() { return isAdmin() ? `<section class="panel"><div class="pad"><h3>OneDrive (scans)</h3><div class="muted small">Les scans du shift sont rangés dans le OneDrive Microsoft 365 de la station, sous un seul dossier racine. Dans Entra ID : inscription d'application, permission Files.ReadWrite.All (application) avec consentement administrateur, puis un secret client.</div></div><div class="pad" id="od-card"><span class="muted">…</span></div></section>` : ""; }
async function loadOd() {
  const el = document.getElementById("od-card"); if (!el) return;
  OD = null; const s = await odStatus() || {};
  el.innerHTML = `<div class="stack"><div class="row-g wrap">${s.configured ? `<span class="chip good">Relié</span><button class="btn sm" data-a="od-test">Tester</button>` : `<span class="chip">Non configuré</span>`}${s.secret ? `<span class="chip sm">Secret enregistré</span>` : ""}</div>
    <div class="fields">${field("od-tenant", "Locataire (tenant ID ou domaine)", s.tenant || "", { cls: "mono" })}${field("od-client", "ID d'application (client)", s.clientId || "", { cls: "mono" })}
    <label class="f">Secret client<input type="password" id="od-secret" autocomplete="off" placeholder="${esc(tr(s.secret ? "Laisser vide pour garder le secret actuel" : "Secret client"))}"></label>
    ${field("od-user", "Compte OneDrive (adresse)", s.user || "", { cls: "mono", ph: "station@challenge-technic.com" })}${field("od-root", "Dossier racine des scans", s.root || "", { ph: "Station TLV/Scans" })}</div>
    <div><button class="btn sm primary" data-a="od-save">Enregistrer</button></div></div>`;
}
ACTIONS["od-save"] = async () => {
  const b = { tenant: val("od-tenant"), clientId: val("od-client"), user: val("od-user"), root: val("od-root") }; if (val("od-secret")) b.secret = val("od-secret");
  try { await API.call("POST", "onedrive/config", b); toast("Réglages OneDrive enregistrés"); } catch (e) { toast(tr(e.message)); } loadOd();
};
ACTIONS["od-test"] = async () => { try { const r = await API.call("POST", "onedrive/test", {}); toast(tr("Connexion OneDrive OK") + " · " + (r.drive || "")); } catch (e) { toast(tr(e.message)); } };

/* ======================= découpage des shifts (Paramètres) =======================
   Changer le découpage : les shifts remis gardent leur horaire (shDef figé sur la fiche) ; les avions des autres shifts sont
   répartis à nouveau sur les nouveaux shifts d'après leurs heures (lignes vides retirées, lignes avec du travail déplacées vers
   le shift qui recouvre le plus l'ancien) ; tâches, matériel et équipe d'un shift qui disparaît passent au shift qui le recouvre le plus. */
const shSlug = (n, i) => String(n || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16) || `s${i + 1}`;
function shplanDraft() {
  if (!UI.shplan) { const p = settings().shiftPlan || {}; UI.shplan = { preset: p.preset || "2x12", shifts: shiftPlan().map(x => ({ name: x.name, code: x.code, start: x.start, end: x.end })) }; }
  return UI.shplan;
}
function shiftPlanCard() {
  if (!isAdmin()) return "";
  const d = shplanDraft(), custom = d.preset === "custom", rows = custom ? d.shifts : SHIFT_PRESETS[d.preset];
  const cur = (settings().shiftPlan || {}).preset || "2x12";
  const inp = (i, f, v, ph) => `<input data-shp="${i}|${f}" value="${esc(v || "")}" placeholder="${ph}" ${custom ? "" : "disabled"} ${f === "code" ? `maxlength="3" class="mono" style="width:60px"` : f === "name" ? "" : `class="mono" style="width:80px"`}>`;
  return `<div class="panel" style="max-width:820px;margin-top:16px"><div class="pad stack"><h3>Shift split</h3>
    <div class="small muted">How the station day is cut into shifts. Current split: <b>${esc({ "2x12": "2 × 12 h", "3x8": "3 × 8 h", custom: "Custom" }[cur])}</b> (${shiftPlan().map(x => `${esc(x.name)} ${x.start}-${x.end}`).join(" · ")}).</div>
    <div class="seg">${[["2x12", "2 × 12 h"], ["3x8", "3 × 8 h"], ["custom", "Custom"]].map(([k, l]) => `<button type="button" data-a="shplan-preset" data-p="${k}" class="${d.preset === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="tablewrap"><table class="tbl small"><thead><tr><th>Shift</th><th>Roster code</th><th>Start (LT)</th><th>End (LT)</th>${custom ? "<th></th>" : ""}</tr></thead><tbody>
      ${rows.map((x, i) => `<tr><td>${inp(i, "name", x.name, "Day")}</td><td>${inp(i, "code", x.code, "D")}</td><td>${inp(i, "start", x.start, "08:00")}</td><td>${inp(i, "end", x.end, "20:00")}</td>${custom ? `<td>${rows.length > 1 ? `<button type="button" class="btn sm" data-a="shplan-del" data-i="${i}" aria-label="Remove">✕</button>` : ""}</td>` : ""}</tr>`).join("")}
    </tbody></table></div>
    ${custom && rows.length < 4 ? `<div><button type="button" class="btn sm" data-a="shplan-add">+ Add a shift</button></div>` : ""}
    <div class="hint">Shifts in time order, the first one starts the station day. Shifts may overlap (handover time). Shifts already handed over keep their hours. Aircraft are not lost: they are spread again over the new shifts from their arrival and departure times.</div>
    <div><button type="button" class="btn primary" data-a="shplan-apply" ${dis()}>Apply this split</button></div></div></div>`;
}
ACTIONS["shplan-preset"] = el => { const d = shplanDraft(), p = el.dataset.p;
  if (p === "custom" && d.preset !== "custom") d.shifts = (SHIFT_PRESETS[d.preset] || shiftPlan()).map(x => ({ name: x.name, code: x.code, start: x.start, end: x.end }));
  d.preset = p; render(true); };
ACTIONS["shplan-add"] = () => { const d = shplanDraft(); d.shifts.push({ name: "", code: "", start: "", end: "" }); render(true); };
ACTIONS["shplan-del"] = el => { const d = shplanDraft(); d.shifts.splice(+el.dataset.i, 1); render(true); };
document.addEventListener("input", e => { const t = e.target; if (!t.dataset || !t.dataset.shp) return; const [i, f] = t.dataset.shp.split("|"), d = shplanDraft();
  if (d.shifts[+i]) d.shifts[+i][f] = f === "code" ? t.value.toUpperCase() : t.value; });
ACTIONS["shplan-apply"] = () => {
  const d = shplanDraft(); let next;
  if (d.preset === "custom") {
    const used = new Set(), list = [];
    for (const [i, x] of d.shifts.entries()) {
      if (!String(x.name || "").trim() || !hmOk(x.start) || !hmOk(x.end)) { toast("Each shift needs a name, a start and an end (HH:MM)."); return; }
      let k = shSlug(x.name, i); while (used.has(k)) k += "x"; used.add(k);
      list.push({ k, name: x.name.trim(), code: String(x.code || x.name[0]).trim().toUpperCase().slice(0, 3), start: hmNorm(x.start), end: hmNorm(x.end) });
    }
    next = { preset: "custom", shifts: list };
  } else next = { preset: d.preset };
  const defs = (next.preset === "custom" && planDefs(next.shifts)) || planDefs(SHIFT_PRESETS[next.preset]);
  if (defs[defs.length - 1].b - defs[0].a < 1440) { toast("The shifts leave a gap: together they must cover 24 hours."); return; }
  for (let i = 1; i < defs.length; i++) if (defs[i].a > defs[i - 1].b) { toast(`Gap between ${defs[i - 1].name} and ${defs[i].name}.`); return; }
  confirmBox(`Apply the split ${defs.map(x => `${esc(x.name)} ${x.start}-${x.end}`).join(" · ")}?<div class="muted small" style="margin-top:6px">Handed-over shifts keep their hours. Aircraft, tasks and crew of the other shifts are spread over the new shifts.</div>`,
    async () => { const n = await applyShiftPlan(next); UI.shplan = null; UI.shift = null; toast(`Shift split applied${n ? ` · ${n} shift lines updated` : ""}`); render(true); }, "Apply");
};
async function applyShiftPlan(next) {
  const old = shiftPlan(), oldBy = Object.fromEntries(old.map(x => [x.k, x]));
  /* 1. shifts remis : leur horaire actuel est figé sur la fiche. Un shift remis est verrouillé, même pour un administrateur :
     c'est le serveur qui l'écrit, en enregistrant le découpage (shift_plan_freeze, api/perm.php) ; ici, la copie de cet écran */
  const stamp = S.handovers.filter(h => h.out && h.out.at && !(h.shDef && h.shDef.a != null)).map(h => [h, shDefOf(h.id)]);
  /* 2. nouveau découpage */
  await saveSettings({ shiftPlan: next });
  for (const [h, x] of stamp) { h.shDef = x; const c = hoDoc(h.id); if (c && !c.shDef) c.shDef = x; }
  S.settings = Object.assign({}, S.settings || {}, { shiftPlan: next });
  return await replanShifts(oldBy);
}
/* fenêtre d'un shift avec l'ancien découpage (pour un shift qui n'existe plus) */
function oldWindow(ho, oldBy) { const x = (hoDoc(ho) && hoDoc(ho).shDef) || oldBy[ho.slice(11)] || SHIFT_LEGACY[ho.slice(11)]; return x ? [stationUtcM(ho.slice(0, 10), x.a), stationUtcM(ho.slice(0, 10), x.b)] : shiftWindow(ho); }
const hoFrozen = ho => !!(hoDoc(ho) && hoDoc(ho).out && hoDoc(ho).out.at);
/* shift du nouveau découpage qui recouvre le plus une fenêtre */
function bestShift([a, b]) {
  let id = shiftOfUtc(a), best = id, ov = -1;
  for (let i = 0; i < 6; i++) { const [x, y] = shiftWindow(id); if (x >= b) break; const o = Math.min(b, y) - Math.max(a, x); if (o > ov) { ov = o; best = id; } const [d, sh] = nextShift(id.slice(0, 10), id.slice(11)); id = hoId(d, sh); }
  return best;
}
/* rien ne se déplace vers un shift remis (verrouillé) : le premier shift suivant encore ouvert */
function openShift(id) { for (let i = 0; i < 60 && hoFrozen(id); i++) { const [d, sh] = nextShift(id.slice(0, 10), id.slice(11)); id = hoId(d, sh); } return id; }
async function replanShifts(oldBy) {
  const keys = shiftKeys(), valid = ho => keys.includes(ho.slice(11)); let n = 0;
  const target = ho => valid(ho) ? ho : bestShift(oldWindow(ho, oldBy));
  /* avions */
  const groups = new Map();
  for (const x of S.shiftItems) if (x.kind === "visit" && x.ho) { const g = visitGid(x); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(x); }
  for (const [g, rows0] of groups) {
    const rows = rows0.slice().sort((a, b) => shKey(a.ho).localeCompare(shKey(b.ho))), live = rows.filter(r => !hoFrozen(r.ho));
    if (!live.length) continue;
    const isT = r => hmOk(r.arr) || hmOk(r.dep), src = rows.find(r => r.id === g && isT(r)) || rows.find(isT) || rows[0], shared = Object.fromEntries(VISIT_SHARED.map(k => [k, src[k] ?? ""]));
    const timed = isT(src);
    /* shifts couverts : de l'arrivée (ou du shift de la ligne, sans heure d'arrivée) au départ, avec le nouveau découpage */
    const t0 = timed ? visitTimes(src, target(src.ho)) : {}, base = t0.arr != null ? shiftOfUtc(t0.arr) : target(rows[0].ho);
    let want = timed ? visitShifts(Object.assign({}, src, { ho: base })) : [];
    if (!timed && !live.some(r => !valid(r.ho))) continue;              // sans heure et déjà dans le découpage : rien à faire
    want = want.filter(ho => !hoFrozen(ho));
    const taken = new Set(rows.filter(r => hoFrozen(r.ho)).map(r => r.ho));
    const keep = [], gone = new Set();
    for (const r of live) if (valid(r.ho) && (want.includes(r.ho) || !timed) && !taken.has(r.ho)) { keep.push(r); taken.add(r.ho); }
    /* les autres lignes : celles avec du travail d'abord, vers le shift voulu libre qui recouvre le plus leur ancien shift */
    const rest = live.filter(r => !keep.includes(r)).sort((p, q) => (hasWork(q) ? 1 : 0) - (hasWork(p) ? 1 : 0));
    for (const r of rest) {
      const w = oldWindow(r.ho, oldBy), free = want.filter(h => !taken.has(h));
      const ov = h => { const [x, y] = shiftWindow(h); return Math.min(w[1], y) - Math.max(w[0], x); };
      let t = free.sort((p, q) => ov(q) - ov(p))[0];
      if (!t && (hasWork(r) || !timed)) t = valid(r.ho) ? r.ho : openShift(bestShift(w));
      if (!t) { await remove("shiftItems", r.id); gone.add(r.id); n++; continue; }
      if (!hasWork(r) && timed && taken.has(t)) { await remove("shiftItems", r.id); gone.add(r.id); n++; continue; }
      if (t !== r.ho) { await patch("shiftItems", r.id, { ho: t, visitId: g }); r.ho = t; n++; }
      taken.add(t); keep.push(r);
    }
    for (const ho of want) if (!taken.has(ho)) {
      await save("shiftItems", `${g}_${ho}`, Object.assign({ kind: "visit", ho, visitId: g, crs: [], mech: [], order: src.order || Date.now() }, shared)); taken.add(ho); n++; }
    if (taken.size > 1 && !src.visitId && !gone.has(src.id) && !hoFrozen(src.ho)) { await patch("shiftItems", src.id, { visitId: g }); }
  }
  /* tâches reprises, matériel… d'un shift qui n'existe plus */
  for (const x of S.shiftItems.filter(x => x.kind !== "visit" && x.ho && !valid(x.ho) && !hoFrozen(x.ho))) { await patch("shiftItems", x.id, { ho: openShift(target(x.ho)) }); n++; }
  /* fiche (foreman, équipe ajoutée) d'un shift qui n'existe plus : fusionnée dans le shift qui le recouvre le plus */
  for (const h of S.handovers.filter(h => !valid(h.id) && !hoFrozen(h.id))) {
    const t = openShift(target(h.id)), T = hoDoc(t) || {}, extra = Array.from(new Set([...(T.extra || []), ...(h.extra || [])]));
    const data = { extra }; if (!T.foreman && h.foreman) data.foreman = h.foreman; if (h.crewNotes || T.crewNotes) data.crewNotes = Object.assign({}, h.crewNotes || {}, T.crewNotes || {});
    await hoPatch(t, data);
    await remove("handovers", h.id); n++;
  }
  return n;
}


/* ======================= Export Handover =======================
   Un ZIP : handover.html (les 5 sections, imprimable en PDF depuis le navigateur) + toutes les pièces jointes du shift,
   rangées par ligne (avion, Station, Other) : fichiers de la ligne, des tâches du Tech Log et des transferts de pièces liés. */
ACTIONS["ho-export"] = async el => {
  const [date, sh] = UI.shift || currentShift(), id = hoId(date, sh), h = hoDoc(id) || {};
  const label = el.textContent; el.disabled = true;
  try {
    if (!window.JSZip) await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js");
    const zip = new JSZip(), st = stationIata(), sd = shDefOf(id), base = `${st}-handover-${date}-${sd.name.toLowerCase()}`;
    const safe = x => String(x || "").replace(/[\\/:*?"<>|#%]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "file";
    const jobs = []; let nf = 0;
    const want = (folder, f, prefix = "") => { const path = `files/${folder.split("/").map(safe).join("/")}/${prefix}${safe(f.name || f.id)}`; jobs.push([path, f]); nf++; return path; };
    const visits = hoItems(id, "visit"), todo = hoItems(id, "todo"), equip = hoItems(id, "equip");
    const crew = shiftCrewList(date, sh, h), fm = staff(h.foreman) || crew.find(p => ["lead", "foreman"].includes(p.function));
    const e = x => esc(x == null ? "" : String(x)), lnk = (path, f) => isImgF(f) ? `<a href="${e(path)}"><img src="${e(path)}" alt="${e(f.name)}"></a>` : `<a href="${e(path)}">📄 ${e(f.name || "file")}</a>`;
    const lines = visits.map((v, i) => {
      const nm = visitNonAc(v) ? NONAC[v.target] : (v.reg || "aircraft"), folder = `${String(i + 1).padStart(2, "0")} ${nm}`;
      const vf = (v.files || []).map(f => lnk(want(folder, f), f)).join("");
      const tasks = visitTasks(v).map((t, j) => {
        const tf = (t.files || []).map(f => lnk(want(folder, f, `task${j + 1}-`), f)).join("");
        const who = (t.techs || []).map(x => sName(x.id) + (numH(x.h) ? ` ${fmtH(numH(x.h))}h` : "")).join(", ");
        return `<tr class="${t.sp ? "sp" : ""}"><td>${t.sp ? "<b>SPECIAL TASK</b> " : ""}${e(t.text)}${t.unc ? ' <span class="tag bad">Uncompleted · handed over</span>' : ""}</td><td>${t.sp ? (t.spDone ? `Done · ${e(t.spDone.by)}` : "To do") : e(t.action || "To do")}</td>
          <td>${visitNonAc(v) || t.sp ? "" : e([t.logPage && "LP " + t.logPage, t.wo && "WO " + t.wo].filter(Boolean).join(" · "))}</td><td>${e(who)}${taskH(t) ? ` · <b>${fmtH(taskH(t))} h</b>` : ""}</td><td class="att">${tf}</td></tr>`; }).join("");
      const pms = typeof pmForVisit === "function" ? pmForVisit(v) : [];
      const pmH = pms.map(pm => `<li>📦 ${e(pm.dir === "in" ? "IN" : "OUT")} ${e(pm.pn)} ${e(pm.desc)} · ${e((PM_STATUS[pm.status] || PM_STATUS.prep)[0])}${pm.flight ? " · flight " + e(pm.flight) : ""} ${(pm.files || []).map(f => lnk(want(folder + "/parts " + (pm.pn || pm.id), f), f)).join("")}</li>`).join("");
      const scans = (v.scans || []).map(x => `<a href="${e(x.url)}">${e(x.name)}</a>`).join(" · ");
      const times = visitNonAc(v) ? `START ${e(zHM(v.arr))} · END ${e(zHM(v.dep))}` : `ETA ${e(zHM(v.arr))} · ETD ${e(zHM(v.dep))} · ATA ${e(zHM(v.ata))} · ATD ${e(zHM(v.atd))}`;
      return `<section class="line"><h3>${visitNonAc(v) ? e(nm.toUpperCase()) : `${e(v.reg)} <small>${e(v.acType || "")}</small>`}</h3>
        <div class="meta">${times}${!visitNonAc(v) ? ` · Arrival flight ${e(v.flight || "—")} · LogBook ${e(v.atl || "—")}` : ""}${visitOff(v) ? ` · Not covered by CHT (${e(v.chtBy)})` : ""}</div>
        <div class="meta">CRS: ${e((v.crs || []).map(sName).join(", ") || "—")} · Mechanics: ${e((v.mech || []).map(sName).join(", ") || "—")}${v.mhrs ? ` · MHRS ${e(v.mhrs)}` : ""}</div>
        ${tasks ? `<table><thead><tr><th>Defect / task</th><th>Action taken</th><th>LP / WO</th><th>Technicians / MHRS</th><th>Attachments</th></tr></thead><tbody>${tasks}</tbody></table>` : ""}
        ${v.notes ? `<p class="notes">${e(v.notes)}</p>` : ""}${vf ? `<div class="att">${vf}</div>` : ""}${pmH ? `<ul class="pm">${pmH}</ul>` : ""}${scans ? `<div class="meta">OneDrive scans: ${scans}</div>` : ""}</section>`; }).join("");
    const ck = h.checks || {};
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(st)} handover ${e(fmtDate(date))} ${e(sd.name)}</title>
<style>body{font:14px/1.45 system-ui,Segoe UI,sans-serif;color:#111;max-width:1000px;margin:24px auto;padding:0 16px}h1{font-size:22px;margin:0}h2{font-size:17px;border-bottom:2px solid #222;padding-bottom:4px;margin-top:28px}h3{font-size:18px;margin:0 0 4px;font-family:ui-monospace,Menlo,monospace}h3 small{font-size:13px;color:#555}
.meta{color:#333;font-size:13px}.line{border:1px solid #ccc;border-radius:8px;padding:10px 12px;margin:10px 0;break-inside:avoid}table{width:100%;border-collapse:collapse;margin-top:8px;font-size:13px}th,td{border:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:top}th{background:#f1f1f1}
tr.sp td{color:#0b6b50}.att img{width:90px;height:90px;object-fit:cover;border:1px solid #ccc;border-radius:6px;margin:2px}.att a{margin-right:6px}.tag.bad{color:#b00020;font-weight:600}.notes{white-space:pre-wrap;background:#fafafa;border-left:3px solid #999;padding:4px 8px}ul.pm img{width:60px;height:60px;object-fit:cover;vertical-align:middle}
@media print{body{margin:0}a{color:inherit}}</style></head><body>
<h1>${e(st)} ${e(fmtDate(date))} · ${e(sd.name)} shift handover (${e(sd.start || minHm(sd.a))}-${e(sd.end || minHm(sd.b))} LT)</h1>
<div class="meta">${e(settings().name || "")}${settings().approval ? " · " + e(settings().approval) : ""} · Exported ${e(fmtDT(new Date().toISOString()))} by ${e(meName())}${h.notion?.url ? ` · <a href="${e(h.notion.url)}">Notion page</a>` : ""}</div>
${h.summary ? `<h2>Shift summary</h2><p class="notes">${e(h.summary.text || h.summary)}</p>` : ""}
<h2>1. Uncompleted work</h2>${todo.length ? `<ul>${todo.map(x => `<li>${x.done ? "✔ " : ""}<b>${e(x.reg || "")}</b> ${e(x.text)}${x.note ? " · " + e(x.note) : ""}</li>`).join("")}</ul>` : "<p>Nothing pending.</p>"}
<h2>2. Work planned / done</h2>${lines || "<p>No activity input for this shift.</p>"}
<h2>3. Equipment and material</h2>${equip.length ? `<table><thead><tr><th>Customer</th><th>Aircraft</th><th>Item</th><th>Qty</th></tr></thead><tbody>${equip.map(x => `<tr><td>${e(x.user)}</td><td>${e(x.reg)}</td><td>${e(x.item)}</td><td>${e(x.qty)} ${e(x.unit)}</td></tr>`).join("")}</tbody></table>` : "<p>None.</p>"}
<h2>4. Station Control</h2><ul>${stationChecks().map(c => `<li>${ck[c] ? "☑" : "☐"} ${e(c)}${ck[c] ? ` · ${e(ck[c].by || "")}` : ""}</li>`).join("")}</ul>
<h2>5. Manpower and sign-off</h2><p>Shift Foreman: <b>${e(fm ? fm.name : "—")}</b></p><p>Manpower on shift: ${e(crew.map(p => p.name + ((h.crewNotes || {})[p.id] ? ` (${h.crewNotes[p.id]})` : "")).join(", ") || "—")}</p>
<p>Handed over by: <b>${e(h.out?.by || "—")}</b>${h.out?.at ? " · " + e(fmtDT(h.out.at)) : ""}<br>Taken over by: <b>${e(h.in?.by || "—")}</b>${h.in?.at ? " · " + e(fmtDT(h.in.at)) : ""}${h.override?.at ? `<br>Override by ${e(h.override.by)} · ${e(fmtDT(h.override.at))}${h.override.reason ? " · " + e(h.override.reason) : ""}` : ""}</p>
<p class="meta">CRS is signed in AMOS. ${nf} attachment${nf === 1 ? "" : "s"} in the files folder.</p></body></html>`;
    let ok = 0, ko = 0;
    for (let i = 0; i < jobs.length; i++) { const [path, f] = jobs[i]; el.textContent = `Files ${i + 1} / ${jobs.length}…`;
      try { const r = await fetch(blobUrl(f.id)); if (!r.ok) throw 0; zip.file(path, await r.blob()); ok++; } catch (x) { ko++; } }
    zip.file("handover.html", html);
    const blob = await zip.generateAsync({ type: "blob" });
    await offerFile(`${safe(base)}.zip`, blob, "application/zip");
    toast(`Handover exported${ok ? ` · ${ok} attachment${ok > 1 ? "s" : ""}` : ""}${ko ? ` · ${ko} not found` : ""}`);
  } catch (x) { toast("Export impossible for now."); }
  finally { el.disabled = false; el.textContent = label; }
};
