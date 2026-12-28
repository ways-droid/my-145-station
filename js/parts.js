"use strict";
/* ======================= PIÈCES : ENVOIS ET RÉCEPTIONS =======================
   Le stock est dans Parts Stock (js/stock.js), les commandes restent dans AMOS. Ici on suit seulement les mouvements physiques de pièces de la station :
   transferts vers / depuis une autre station, réceptions fournisseur, pièces envoyées en réparation, prêts, AOG.
   partMoves/<id> = { dir: out|in, kind, status: prep|sent|received|cancel, aog, date, pn, desc, serial, qty, unit, cond: S|U|core,
                      cert, certNo, amosRef, from, to, reg, carrier, awb, sentAt, eta, receivedAt, receivedBy, certOk, files[], notes } */
const PM_KIND = { station: "Transfert entre stations", supplier: "Fournisseur", repair: "Réparation", loan: "Prêt / emprunt", customer: "Client", other: "Autre" };
/* statut : In preparation → On board (dans l'avion) → Offloaded (déchargée à l'arrivée) → Received (le magasinier l'a reçue) ; Expédié = envoyé par transporteur */
const PM_STATUS = { prep: ["In preparation", "warn"], onboard: ["On board", "info"], offloaded: ["Offloaded", "violet"], sent: ["Expédié", "info"], received: ["Received", "good"], cancel: ["Annulé", ""] };
const PM_COND = { S: "Serviceable", U: "Unserviceable", core: "Core / pour réparation" };
const PM_CERT = ["EASA Form 1", "FAA 8130-3", "CAAI Form 1", "CoC", "Autre"];
const pmOpen = m => m.status !== "received" && m.status !== "cancel";
const pmLate = m => pmOpen(m) && m.eta && m.eta < today();
const pmChip = m => (([l, c]) => `<span class="chip ${c}">${l}</span>`)(PM_STATUS[m.status] || PM_STATUS.prep);
const pmHere = () => settings().stationCode || "TLV";
const pmTrack = m => m.awb && typeof CARRIERS !== "undefined" && CARRIERS[m.carrier]?.[1] ? CARRIERS[m.carrier][1](encodeURIComponent(m.awb)) : "";
const pmPlaces = () => Array.from(new Set([pmHere(), ...S.partMoves.flatMap(m => [m.from, m.to]).filter(Boolean)])).sort();
/* vol de la pièce (n° + date) : reconnu sur la ligne de l'avion du shift qui a ce vol (arrivée, ou départ noté « DEP … »), ou par l'immat à cette date */
const normFlt = f => { const x = String(f || "").toUpperCase().replace(/[\s-]+/g, ""), m = /^([A-Z0-9]{2})([A-Z]?)0*(\d{1,4}[A-Z]?)$/.exec(x); return m ? m[1] + m[2] + m[3] : x; };
const visitFlts = v => [v.flight, ...String(v.notes || "").toUpperCase().match(/\bDEP\s+([A-Z0-9]{2}[A-Z]?\s?\d{1,4}[A-Z]?)/g)?.map(x => x.replace(/^DEP\s+/, "")) || []].map(normFlt).filter(Boolean);
const visitDays = v => { const d = (v.ho || "").slice(0, 10), a = v.arrDate || d, b = v.depDate || a; return [a < d ? a : d, b > addDays(d, 1) ? b : addDays(d, 1)]; };
function pmForVisit(v) {
  if (!v || v.target || !S.partMoves) return [];
  /* la même escale peut avoir une ligne dans plusieurs shifts : vols et dates de toutes ses lignes */
  const gid = v.visitId || v.id, grp = S.shiftItems.filter(x => x.kind === "visit" && (x.visitId || x.id) === gid);
  const fl = [...new Set((grp.length ? grp : [v]).flatMap(visitFlts))], ds = (grp.length ? grp : [v]).map(visitDays), a = ds.map(x => x[0]).sort()[0], b = ds.map(x => x[1]).sort().pop(), reg = normReg(v.reg || "");
  return S.partMoves.filter(m => m.status !== "cancel" && m.fltDate && m.fltDate >= a && m.fltDate <= b && (m.flight ? fl.includes(normFlt(m.flight)) : m.reg && normReg(m.reg) === reg));
}
/* pièces sur un vol de ce jour qu'aucune ligne d'avion du shift ne reconnaît */
const pmUnmatched = (date, visits) => (S.partMoves || []).filter(m => m.status !== "cancel" && m.fltDate === date && (m.flight || m.reg) && !visits.some(v => pmForVisit(v).includes(m)));
const pmFltTxt = m => [m.reg, m.flight, m.fltDate ? fmtDate(m.fltDate) : ""].filter(Boolean).join(" · ");
/* pastille d'un transfert (ligne d'avion du shift, fiche avion) : couleur du statut, AOG en rouge à part */
const pmBadge = pm => { const st = PM_STATUS[pm.status] || PM_STATUS.prep;
  return `<button type="button" class="chip pm-chip pm-${esc(pm.status || "prep")} ${st[1]}" data-a="pm-open" data-id="${pm.id}" title="Parts transfer${pm.flight ? " on flight " + esc(pm.flight) : ""}: ${esc([pm.pn, pm.desc].filter(Boolean).join(" "))}">${pm.aog ? `<b class="pm-aog">AOG</b>` : ""}📦 ${esc(pm.dir === "in" ? "IN" : "OUT")} <span class="mono">${esc(pm.pn || "part")}</span>${(pm.files || []).length ? " 📎" : ""} · <b>${esc(st[0])}</b></button>`; };
/* section « Parts transfers » d'une fiche : transferts liés + bouton pour en créer un, prérempli */
function pmSection(list, pre) {
  const add = readOnly ? "" : `<button type="button" class="btn sm" data-a="pm-form" data-dir="out" data-reg="${esc(pre.reg || "")}" data-flt="${esc(pre.flt || "")}" data-fltd="${esc(pre.fltd || "")}">+ New transfer for this aircraft</button>`;
  return `<div class="f wide pm-sec"><span>Parts transfers</span><div class="row-g wrap">${list.map(pmBadge).join("") || `<span class="muted small">No parts transfer linked.</span>`}</div>
    <div class="row-g wrap">${add}<a class="small" href="#pieces">All parts transfers</a></div>${list.length ? `<div class="hint">Opening a transfer closes this form: save your changes first.</div>` : ""}</div>`;
}
const pmVisitSection = v => pmSection(pmForVisit(v), { reg: v.reg, flt: v.flight, fltd: v.arrDate || (v.ho || "").slice(0, 10) });
const pmForReg = reg => { const r = normReg(reg || ""); return r ? S.partMoves.filter(m => m.status !== "cancel" && normReg(m.reg || "") === r).sort((a, b) => (pmOpen(b) ? 1 : 0) - (pmOpen(a) ? 1 : 0) || String(b.fltDate || b.date || "").localeCompare(String(a.fltDate || a.date || ""))).slice(0, 8) : []; };
const pmSort = (a, b) => (b.aog ? 1 : 0) - (a.aog ? 1 : 0) || String(a.eta || a.date || "").localeCompare(String(b.eta || b.date || ""));

VIEWS.pieces = {
  render() {
    const tab = curTab("pieces", "cours"), open = S.partMoves.filter(pmOpen), aog = open.filter(m => m.aog);
    return head("Parts Transfers", "Station parts shipments and receipts. Orders stay in AMOS.",
      readOnly ? "" : `<button class="btn" data-a="pm-form" data-dir="in">Réception attendue</button><button class="btn primary" data-a="pm-form" data-dir="out">Nouvel envoi</button>`) +
      `<div class="pipeline"><div class="panel tile c-yellow"><div class="lbl">À envoyer</div><div class="val">${open.filter(m => m.status === "prep").length}</div></div>
        <div class="panel tile c-blue"><div class="lbl">On board / shipped</div><div class="val">${open.filter(m => m.status === "sent" || m.status === "onboard").length}</div><div class="note">${open.filter(pmLate).length} en retard</div></div>
        <div class="panel tile c-red ${aog.length ? "alert" : ""}"><div class="lbl">AOG</div><div class="val">${aog.length}</div></div></div>` +
      tabs("pieces", [["cours", "En cours", open.length, aog.length > 0], ["fini", "Reçus et annulés"]]) + pmList(tab === "cours");
  }
};
function pmList(open) {
  const q = UI.q.toLowerCase(), f = UI.filter;
  const rows = S.partMoves.filter(m => pmOpen(m) === open && (f === "tous" || (f === "aog" ? m.aog : m.dir === f))
    && (!q || [m.pn, m.desc, m.serial, m.amosRef, m.awb, m.from, m.to, m.reg, m.certNo].join(" ").toLowerCase().includes(q)))
    .sort(open ? pmSort : (a, b) => String(b.receivedAt || b.date || "").localeCompare(String(a.receivedAt || a.date || "")));
  return `<div class="panel">${searchBar("P/N, désignation, S/N, réf. AMOS, AWB, station…", [["tous", "Tous"], ["out", "Envois"], ["in", "Réceptions"], ["aog", "AOG", S.partMoves.some(m => pmOpen(m) && m.aog)]])}
    <div class="tablewrap"><table><thead><tr><th>Date</th><th>Pièce</th><th class="r">Qté</th><th>De → vers</th><th>Réf. AMOS</th><th>Transport</th><th>Statut</th></tr></thead><tbody>${rows.map(m => `<tr class="click" data-a="pm-open" data-id="${m.id}">
      <td class="num">${fmtDate(m.date)}<div class="small muted">${esc(tr(m.dir === "in" ? "Réception" : "Envoi"))}</div></td>
      <td>${m.aog ? `<span class="chip bad sm">AOG</span> ` : ""}<b class="mono">${esc(m.pn || "")}</b>${demoTag(m)}<div class="small">${esc(m.desc || "")}</div>${m.serial ? `<div class="small muted mono">S/N ${esc(m.serial)}</div>` : ""}</td>
      <td class="r num">${esc(m.qty ?? "")} ${esc(m.unit || "")}</td><td class="mono small">${esc(m.from || "?")} → ${esc(m.to || "?")}${m.reg || m.flight ? `<div class="muted">${esc(pmFltTxt(m))}</div>` : ""}</td>
      <td class="mono small">${esc(m.amosRef || "—")}</td>
      <td class="small">${m.awb ? (pmTrack(m) ? `<a href="${esc(pmTrack(m))}" target="_blank" rel="noopener" data-stop class="mono">${esc(CARRIERS[m.carrier]?.[0] || "")} ${esc(m.awb)} ↗</a>` : `<span class="mono">${esc(m.awb)}</span>`) : "—"}${m.eta && pmOpen(m) ? `<div class="${pmLate(m) ? "txt-warn" : "muted"}">ETA ${fmtDate(m.eta)}</div>` : ""}</td>
      <td>${pmChip(m)}${m.status === "received" && m.certOk === false ? `<div class="small txt-warn">${esc(tr("Certificat à vérifier"))}</div>` : ""}</td></tr>`).join("")}</tbody></table>
      ${rows.length ? "" : `<div class="empty">${open ? "Aucun envoi ni réception en cours." : "Rien ici pour l'instant."}</div>`}</div></div>`;
}
ACTIONS["pm-open"] = el => openPm(el.dataset.id);
async function openPm(id) {
  const m = await waitFind("partMoves", id); if (!m) return;
  const act = readOnly ? "" : [
    m.status === "prep" && (m.flight || m.reg) ? `<button class="btn primary" data-a="pm-st" data-st="onboard">✈ On board</button>` : "",
    ["prep", "onboard", "sent"].includes(m.status) && (m.flight || m.reg) ? `<button class="btn ${m.status === "onboard" ? "primary" : ""}" data-a="pm-st" data-st="offloaded">Offloaded</button>` : "",
    m.status === "prep" && m.dir === "out" && !m.flight ? `<button class="btn primary" data-a="pm-sent">Marquer envoyé</button>` : "",
    pmOpen(m) ? `<button class="btn ${m.dir === "in" || m.status === "sent" ? "primary" : ""}" data-a="pm-recv">${m.flight || m.reg ? "Received (store keeper)" : m.dir === "in" ? "Réceptionné" : "Reçu à destination"}</button>` : "",
    pmOpen(m) ? `<button class="btn" data-a="pm-cancel">Annuler</button>` : ""].join("");
  const mo = modal(`${mHead(`${m.aog ? `<span class="chip bad">AOG</span> ` : ""}<span class="mono">${esc(m.pn || "")}</span> ${esc(m.desc || "")} ${pmChip(m)}`)}<div class="body">
    <dl class="kv"><dt>Mouvement</dt><dd>${esc(tr(m.dir === "in" ? "Réception" : "Envoi"))} · ${esc(tr(PM_KIND[m.kind] || "—"))}</dd><dt>De → vers</dt><dd class="mono">${esc(m.from || "?")} → ${esc(m.to || "?")}</dd>
    ${m.serial ? `<dt>N° de série (S/N)</dt><dd class="mono">${esc(m.serial)}</dd>` : ""}<dt>Quantité</dt><dd>${esc(m.qty ?? "")} ${esc(m.unit || "")}</dd><dt>État de la pièce</dt><dd>${esc(tr(PM_COND[m.cond] || "—"))}</dd>
    <dt>Certificat</dt><dd>${esc([m.cert, m.certNo].filter(Boolean).join(" · ") || "—")}</dd><dt>Réf. AMOS</dt><dd class="mono">${esc(m.amosRef || "—")}</dd>${m.reg || m.flight ? `<dt>Aircraft / flight</dt><dd class="mono">${esc(pmFltTxt(m))}</dd>` : ""}
    <dt>Transport</dt><dd>${m.awb ? `${esc(CARRIERS[m.carrier]?.[0] || "")} ${pmTrack(m) ? `<a href="${esc(pmTrack(m))}" target="_blank" rel="noopener" class="mono">${esc(m.awb)} ↗</a>` : `<span class="mono">${esc(m.awb)}</span>`}` : "—"}</dd>
    ${m.sentAt ? `<dt>Envoyé le</dt><dd>${fmtDate(m.sentAt)}</dd>` : ""}${m.onboardAt ? `<dt>On board</dt><dd>${fmtDT(m.onboardAt)}${m.onboardBy ? " · " + esc(m.onboardBy) : ""}</dd>` : ""}${m.offloadedAt ? `<dt>Offloaded</dt><dd>${fmtDT(m.offloadedAt)}${m.offloadedBy ? " · " + esc(m.offloadedBy) : ""}</dd>` : ""}${m.eta ? `<dt>Arrivée prévue</dt><dd class="${pmLate(m) ? "txt-warn" : ""}">${fmtDate(m.eta)}</dd>` : ""}
    ${m.receivedAt ? `<dt>Reçu le</dt><dd>${fmtDate(m.receivedAt)}${m.receivedBy ? " · " + esc(m.receivedBy) : ""}${m.certOk ? ` <span class="chip good sm">${esc(tr("Certificat vérifié"))}</span>` : m.certOk === false ? ` <span class="chip warn sm">${esc(tr("Certificat à vérifier"))}</span>` : ""}</dd>` : ""}</dl>
    ${m.notes ? `<div class="quote">${esc(m.notes)}</div>` : ""}
    ${m.stockNo ? `<h3>Parts stock</h3><div class="row-g wrap"><button class="btn sm" data-a="st-open" data-pn="${esc(m.pn)}">Issued from lot ${esc(m.stockNo)}</button>${m.status === "cancel" ? `<span class="txt-warn small">Transfer cancelled: open the part and use Return to put it back in stock.</span>` : ""}</div>` : ""}
    ${typeof riForMove === "function" ? riForMove(m) : ""}
    <h3>Photos and attachments</h3><div class="row-g wrap pm-files">${(m.files || []).map(f => /^image\//.test(f.mime || "") || /\.(jpe?g|png|gif|webp|heic)$/i.test(f.name || "") ? `<a class="pm-thumb" href="${esc(blobUrl(f.id))}" target="_blank" rel="noopener" title="${esc(f.name || "")}"><img src="${esc(blobUrl(f.id))}" alt="${esc(f.name || "Photo")}" loading="lazy"></a>` : `<a class="btn sm" href="${esc(blobUrl(f.id))}" target="_blank" rel="noopener">${esc(f.name || "Document")}</a>`).join("") || `<span class="muted small">No photo or document yet (Form 1, delivery note, photos of the part…).</span>`}
      ${assets && !readOnly ? `<label class="btn sm">+ Photo / file<input type="file" id="pm-file" accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.msg,.eml,.txt" multiple hidden></label>` : ""}</div></div>
    <footer><div class="left">${readOnly ? "" : `<button class="btn" data-a="pm-form" data-id="${m.id}">Modifier</button>`}</div>${act}</footer>`, "lg");
  mo.dataset.pm = m.id;
  mo.querySelector("#pm-file")?.addEventListener("change", async e => {
    const fs = [...e.target.files]; e.target.value = ""; if (!fs.length) return; toast("Envoi du fichier…");
    const add = [];
    for (const f of fs) { try { const r = await assets.upload(f, f.type ? undefined : { type: "application/pdf" }); add.push({ id: r.id, name: f.name, mime: f.type || "" }); }
      catch (x) { toast(x.code === "too_large" ? "Fichier trop lourd (20 Mo maximum)." : "Envoi impossible pour l'instant."); } }
    if (add.length) { const cur = S.partMoves.find(x => x.id === m.id) || m; await patch("partMoves", m.id, { files: [...(cur.files || []), ...add] }); toast("Fichier ajouté"); openPm(m.id); }
  });
}
const curPm = () => S.partMoves.find(x => x.id === document.querySelector(".modal")?.dataset.pm);
ACTIONS["pm-st"] = async el => { const m = curPm(); if (!m) return; const st = el.dataset.st, at = new Date().toISOString(), by = (ME && ME.name) || "";
  await patch("partMoves", m.id, Object.assign({ status: st }, st === "onboard" ? { onboardAt: at, onboardBy: by } : { offloadedAt: at, offloadedBy: by })); toast(PM_STATUS[st][0]); openPm(m.id); };
ACTIONS["pm-sent"] = async () => { const m = curPm(); if (!m) return; await patch("partMoves", m.id, { status: "sent", sentAt: m.sentAt || today() }); toast("Marqué envoyé"); openPm(m.id); };
ACTIONS["pm-cancel"] = () => { const m = curPm(); if (!m) return; confirmBox("Annuler ce mouvement de pièce ?", async () => { await patch("partMoves", m.id, { status: "cancel" }); closeModal(); }, "Annuler le mouvement"); };
ACTIONS["pm-recv"] = () => {
  const m = curPm(); if (!m) return;
  const mo = modal(`${mHead("Réception · " + esc(m.pn || ""))}<form><div class="body"><div class="fields">${field("pr-date", "Date de réception", today(), { type: "date" })}${field("pr-by", "Reçu par", (ME && ME.name) || "")}</div>
    <label class="chk"><input type="checkbox" id="pr-ok" checked> Pièce et certificat vérifiés (P/N, S/N, état, ${esc(m.cert || "Form 1")})</label>
    <div class="hint">To put the part in stock, do its receiving inspection.</div></div>
    <footer><button type="button" class="btn" data-close>Annuler</button><button class="btn primary">Confirmer la réception</button></footer></form>`);
  mo.querySelector("form").onsubmit = async e => { e.preventDefault(); await patch("partMoves", m.id, { status: "received", receivedAt: val("pr-date") || today(), receivedBy: val("pr-by"), certOk: mo.querySelector("#pr-ok").checked }); toast("Réception enregistrée"); openPm(m.id); };
};
ACTIONS["pm-form"] = el => {
  const here = pmHere(), dir = el.dataset.dir || "out";
  const m = S.partMoves.find(x => x.id === el.dataset.id) || { dir, kind: "station", status: dir === "out" ? "prep" : "sent", date: today(), qty: 1, unit: "EA", cond: "S", cert: "EASA Form 1", from: dir === "in" ? "" : here, to: dir === "in" ? here : "" , reg: el.dataset.reg || "", flight: el.dataset.flt || "", fltDate: el.dataset.fltd || "" };
  const places = pmPlaces();
  const mo = modal(`${mHead(m.id ? "Modifier le mouvement" : m.dir === "in" ? "Réception attendue" : "Nouvel envoi")}<form><div class="body"><div class="fields">
    ${field("pf-kind", "Type", m.kind, { type: "select", options: Object.entries(PM_KIND) })}${field("pf-st", "Status", m.status || "prep", { type: "select", options: Object.entries(PM_STATUS).map(([k, v]) => [k, v[0]]) })}${field("pf-date", "Date", m.date, { type: "date" })}
    ${field("pf-pn", "Part number (P/N)", m.pn, { cls: "mono", required: true, autofocus: true })}${field("pf-desc", "Désignation", m.desc)}${field("pf-sn", "N° de série / lot", m.serial, { cls: "mono" })}
    ${field("pf-qty", "Quantité", m.qty, { type: "number", step: "0.01", min: 0 })}${field("pf-unit", "Unité", m.unit, { ph: "EA" })}${field("pf-cond", "État de la pièce", m.cond, { type: "select", options: Object.entries(PM_COND) })}
    ${field("pf-cert", "Certificat", m.cert, { type: "select", options: [["", "—"], ...PM_CERT.map(c => [c, c])] })}${field("pf-certno", "N° de certificat", m.certNo, { cls: "mono" })}${field("pf-amos", "Réf. AMOS (commande, transfert…)", m.amosRef, { cls: "mono" })}
    <label class="f">De<input id="pf-from" class="mono" list="pf-pl" value="${esc(m.from || "")}"></label><label class="f">Vers<input id="pf-to" class="mono" list="pf-pl" value="${esc(m.to || "")}"></label><datalist id="pf-pl">${places.map(p => `<option value="${esc(p)}">`).join("")}</datalist>
    ${field("pf-reg", "Avion (si la pièce est pour un avion)", m.reg, { cls: "mono" })}${field("pf-flt", "Flight No. (carrying the part)", m.flight || "", { cls: "mono", ph: "5C981" })}${field("pf-fltd", "Flight date", m.fltDate || "", { type: "date" })}
    <div class="hint" id="pf-match" style="grid-column:1/-1"></div>
    ${field("pf-car", "Transporteur", m.carrier || "", { type: "select", options: [["", "—"], ...(typeof CARRIERS !== "undefined" ? Object.entries(CARRIERS).map(([k, v]) => [k, v[0]]) : [])] })}${field("pf-awb", "AWB / n° de suivi", m.awb, { cls: "mono" })}${field("pf-eta", "Arrivée prévue", m.eta, { type: "date" })}</div>
    <label class="chk"><input type="checkbox" id="pf-aog" ${m.aog ? "checked" : ""}> AOG : avion bloqué au sol en attente de cette pièce</label>
    ${field("pf-notes", "Notes", m.notes, { type: "textarea", wide: true })}</div>
    <footer>${m.id && isOffice() && !readOnly ? `<div class="left"><button type="button" class="btn danger" data-a="pm-del" data-id="${m.id}">Supprimer</button></div>` : ""}<button type="button" class="btn" data-close>Annuler</button><button class="btn primary" ${dis()}>Enregistrer</button></footer></form>`, "lg");
  /* le vol est-il reconnu dans un shift ? */
  const mt = () => { const fake = { flight: normFlt(val("pf-flt")), fltDate: val("pf-fltd"), reg: val("pf-reg").trim().toUpperCase(), status: "prep" };
    const v = fake.fltDate && (fake.flight || fake.reg) ? S.shiftItems.find(x => x.kind === "visit" && !x.target && (() => { const fl = visitFlts(x), [a, b] = visitDays(x); return fake.fltDate >= a && fake.fltDate <= b && (fake.flight ? fl.includes(fake.flight) : normReg(x.reg || "") === normReg(fake.reg)); })()) : null;
    mo.querySelector("#pf-match").textContent = !fake.fltDate ? "" : v ? `✓ Found in the shift: ${v.reg} · ${shiftLabel(v.ho)}` : "Not found in a shift yet: it will show as soon as the aircraft or flight is entered in the shift."; };
  ["pf-flt", "pf-fltd", "pf-reg"].forEach(k => mo.querySelector("#" + k).addEventListener("input", mt)); mt();
  mo.querySelector("form").onsubmit = async e => {
    e.preventDefault();
    const awb = val("pf-awb").trim(), data = Object.assign({ files: [] }, strip(m), { kind: val("pf-kind"), status: val("pf-st") || m.status, date: val("pf-date") || today(), pn: val("pf-pn").trim().toUpperCase(), desc: val("pf-desc"), serial: val("pf-sn").trim().toUpperCase(),
      qty: +val("pf-qty") || 0, unit: val("pf-unit"), cond: val("pf-cond"), cert: val("pf-cert"), certNo: val("pf-certno").trim(), amosRef: val("pf-amos").trim(), from: val("pf-from").trim().toUpperCase(), to: val("pf-to").trim().toUpperCase(),
      reg: val("pf-reg").trim().toUpperCase(), flight: normFlt(val("pf-flt")), fltDate: val("pf-fltd"), carrier: val("pf-car"), awb, eta: val("pf-eta"), aog: mo.querySelector("#pf-aog").checked, notes: val("pf-notes") });
    if (!m.id && m.dir === "out" && awb) { data.status = "sent"; data.sentAt = data.date; }
    /* vol reconnu dans un shift et pas d'immat : l'avion est repris de la ligne du shift */
    if (!data.reg && data.flight && data.fltDate) { const v = S.shiftItems.find(x => x.kind === "visit" && !x.target && x.reg && (() => { const [a, b] = visitDays(x); return data.fltDate >= a && data.fltDate <= b && visitFlts(x).includes(data.flight); })()); if (v) data.reg = normReg(v.reg); }
    const id = await save("partMoves", m.id, data); toast("Mouvement enregistré"); openPm(id);
  };
};
ACTIONS["pm-del"] = el => confirmBox("Supprimer ce mouvement de pièce ?", () => remove("partMoves", el.dataset.id));

WIDGETS.parts_open = { h: 7, t: "Pièces en cours", ic: "📦", c: "yellow", m: "pieces", size: "m", d: "Envois et réceptions de pièces en cours, AOG, retards.",
  r() { const open = S.partMoves.filter(pmOpen).sort(pmSort);
    return `<div class="w-stats">${wStat(open.length, "en cours")}${wStat(open.filter(m => m.aog).length, "AOG", open.some(m => m.aog) ? "bad" : "")}${wStat(open.filter(pmLate).length, "en retard", open.some(pmLate) ? "warn" : "")}</div>
      <div class="w-list">${open.slice(0, 4).map(m => `<div class="list-row click" data-a="pm-open" data-id="${m.id}"><span>${m.aog ? `<span class="chip bad sm">AOG</span> ` : ""}<b class="mono">${esc(m.pn)}</b> <span class="muted small">${esc(m.from || "?")} → ${esc(m.to || "?")}</span></span>${pmChip(m)}</div>`).join("") || wEmpty("Aucun mouvement en cours.")}</div>${wLink("pieces")}`; } };
