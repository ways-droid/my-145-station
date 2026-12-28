"use strict";
/* ======================= PART RECEIVING INSPECTION =======================
   Incoming inspection of components, standard parts and materials before they go to stock or on an aircraft (EASA 145.A.42).
   Pre-filled from a parts transfer, checked by a person, signed digitally (js/sign.js), then locked. A signed part then goes to the Parts Stock (js/stock.js).
   Data, rules for signing and check keys: api/sign.php (INSP_CHECKS must have the same keys as RI_CLS here). */
const RI_CLS = {
  component: ["Component", ["pack", "type", "caps", "ident", "qty", "shelf", "cert", "remarks", "adllp", "elig", "supplier", "sup", "tag"]],
  standard: ["Standard part", ["pack", "type", "ident", "qty", "shelf", "coc", "source", "elig", "supplier", "sup", "tag"]],
  material: ["Raw or consumable material", ["pack", "type", "ident", "qty", "shelf", "store", "coc", "source", "elig", "supplier", "sup", "tag"]],
  tool: ["Tool back from calibration", ["pack", "acc", "tident", "calcert", "calstd", "calres", "found", "label", "func", "ttag"]]
};
const RI_CHECK = {
  pack: ["Physical", "Item and packaging in good condition, no damage"],
  type: ["Physical", "Packaging suited to the part (ATA 300, ESD protection)"],
  caps: ["Physical", "Plugs and caps fitted, openings and connectors protected"],
  ident: ["Physical", "The part matches its documents: same P/N, same S/N or batch"],
  qty: ["Physical", "Quantity matches the order and the delivery note"],
  shelf: ["Physical", "Shelf life checked and not expired"],
  store: ["Physical", "Storage conditions and life limits known and recorded"],
  cert: ["Documents", "Release certificate present, complete and acceptable (EASA Form 1 or equivalent)"],
  remarks: ["Documents", "Certificate status and remarks reviewed (work done, limitations)"],
  adllp: ["Documents", "AD status and life-limited part records received"],
  coc: ["Documents", "Conformity statement to the specification or standard"],
  source: ["Documents", "Manufacturer and supplier are both traceable"],
  elig: ["Documents", "P/N as ordered, or approved alternate per maintenance data"],
  supplier: ["Documents", "Supplier accepted under company procedures"],
  sup: ["Documents", "No sign of a suspected unapproved part"],
  acc: ["Physical", "Accessories and case complete"],
  tident: ["Physical", "The tool matches its certificate: same tool number, same S/N"],
  calcert: ["Calibration", "Calibration certificate present, complete and legible"],
  calstd: ["Calibration", "Laboratory accepted, results traceable to a recognised standard (145.A.40(b))"],
  calres: ["Calibration", "Results within tolerance over the range we use"],
  found: ["Calibration", "As-found results reviewed; if out of tolerance, earlier use of the tool assessed"],
  label: ["Calibration", "Label on the tool shows the right next due date"],
  func: ["Calibration", "Quick function check done"],
  ttag: ["Segregation", "Tool put back in its place, or tagged unserviceable and set apart"],
  tag: ["Segregation", "Part tagged and placed in the right area (serviceable or quarantine)"]
};
const RI_NA = ["type", "caps", "shelf", "adllp", "store", "acc", "found", "func"];
const RI_CERT = ["EASA Form 1", "FAA 8130-3", "TCCA Form One", "CAAI Form 1", "CoC", "Other"];
const RI_CSTAT = ["New", "Overhauled", "Repaired", "Inspected/Tested", "Modified", "Other"];
const RI_STATUS = { draft: ["Draft", "warn"], accepted: ["Accepted", "good"], quarantine: ["Quarantine", "bad"], rejected: ["Rejected", "bad"] };
const RI_DEC = { accept: "Accepted: serviceable, may go to stock", quarantine: "Quarantine: waiting for a document or an answer", reject: "Rejected: returned to supplier or unsalvageable" };
const RI_ANS = { ok: "OK", nok: "Not OK", na: "N/A" };
const riGet = id => S.inspections.find(x => x.id === id);
const riChip = d => (([l, c]) => `<span class="chip ${c}">${l}</span>`)(RI_STATUS[d.status] || RI_STATUS.draft);
const riNext = id => S.inspections.find(x => x.prevId === id);   // follow-up of a signed inspection
/* still to deal with: drafts, and quarantined parts with no signed follow-up yet */
const riOpen = d => d.status === "draft" || (d.status === "quarantine" && !["accepted", "rejected", "quarantine"].includes(riNext(d.id)?.status));
const RI_DEC_TOOL = { accept: "Accepted: back in service", quarantine: "Quarantine: out of service, waiting for the laboratory", reject: "Rejected: out of service" };
const riDec = d => (d.cls === "tool" ? RI_DEC_TOOL : RI_DEC)[d.decision];
const riClsName = d => (RI_CLS[d.cls] || ["—"])[0];

VIEWS.reception = {
  render() {
    const tab = curTab("reception", "todo"), open = S.inspections.filter(riOpen), q = UI.q.toLowerCase(), can = meStaff()?.recvAuth;
    const rows = S.inspections.filter(d => riOpen(d) === (tab === "todo") && (!q || [d.no, d.pn, d.desc, d.serial, d.batch, d.certNo, d.supplier, d.amosRef, d.reg].join(" ").toLowerCase().includes(q)))
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || String(b.no || "").localeCompare(String(a.no || "")));
    return head("Receiving Inspection", "Incoming inspection of parts and materials (EASA 145.A.42) and of tools back from calibration (145.A.40). Orders stay in AMOS.", readOnly ? "" : `<button class="btn primary" data-a="ri-form">New inspection</button>`) +
      (can ? "" : `<div class="banner info">You can prepare inspections. Signing needs the receiving inspection authorisation on your Staff record.</div>`) +
      tabs("reception", [["todo", "To do", open.length, open.some(d => d.status === "quarantine")], ["done", "Closed"]]) +
      `<div class="panel">${searchBar("P/N, S/N, certificate, supplier, AMOS ref…")}<div class="tablewrap"><table><thead><tr><th>No.</th><th>Part</th><th class="r">Qty</th><th>Certificate</th><th>Supplier</th><th>Status</th></tr></thead><tbody>
      ${rows.map(d => `<tr class="click" data-a="ri-open" data-id="${d.id}"><td class="mono">${esc(d.no || "…")}<div class="small muted">${fmtDate(d.date)}</div></td>
        <td><b class="mono">${esc(d.pn || "")}</b><div class="small">${esc(d.desc || "")}</div><div class="small muted mono">${esc([d.serial && "S/N " + d.serial, d.batch && "Batch " + d.batch].filter(Boolean).join(" · "))}</div></td>
        <td class="r num">${esc(d.qty ?? "")} ${esc(d.unit || "")}</td><td class="small">${esc(d.cert || "—")}<div class="mono">${esc(d.certNo || "")}</div></td><td class="small">${esc(d.supplier || "—")}</td>
        <td>${riChip(d)}${d.signs?.inspector ? `<div class="small muted">${esc(d.signs.inspector.name)}</div>` : ""}</td></tr>`).join("")}</tbody></table>
      ${rows.length ? "" : `<div class="empty">${tab === "todo" ? "No inspection to do." : "No signed inspection yet."}</div>`}</div></div>`;
  }
};
/* on a parts transfer: linked inspections, or a button to start one (parts coming to the station) */
function riForMove(m) {
  const l = S.inspections.filter(d => d.moveId === m.id);
  if (!l.length && (m.dir !== "in" || m.status === "cancel")) return "";
  return `<h3>Receiving inspection</h3><div class="row-g wrap">${l.map(d => `<button class="btn sm" data-a="ri-open" data-id="${d.id}"><span class="mono">${esc(d.no || "…")}</span> ${riChip(d)}</button>`).join("")
    || (readOnly ? `<span class="muted small">Not inspected yet.</span>` : `<button class="btn primary" data-a="ri-form" data-move="${m.id}">Start receiving inspection</button><span class="muted small">The form is pre-filled from this transfer.</span>`)}</div>`;
}
/* pre-filled from a parts transfer */
const riFromMove = m => ({ moveId: m.id, pn: m.pn || "", desc: m.desc || "", serial: m.serial || "", qty: m.qty ?? 1, unit: m.unit || "EA", cert: m.cert === "Autre" ? "Other" : m.cert || "", certNo: m.certNo || "",
  amosRef: m.amosRef || "", supplier: m.from || "", reg: m.reg || "", dn: m.awb || "", files: [...(m.files || [])], cls: m.cert === "CoC" ? "standard" : "component" });
/* pre-filled from the tooling register: tool back from the laboratory */
const riFromTool = t => ({ cls: "tool", toolId: t.id, pn: t.toolNo || "", desc: t.name || "", serial: t.serial || "", supplier: labName(t.job?.labId || t.defaultLabId), dn: t.job?.ref || "", location: t.location || "", calDate: "", calDue: "", calResult: "conforme" });
/* new inspection after a signed one: same part, checks to be done again */
const riFromPrev = d => { const c = strip(d); for (const k of ["signs", "ai", "no", "status", "decision", "reason", "checks", "by", "byUid", "at", "date"]) delete c[k]; return Object.assign(c, { prevId: d.id }); };

const riFiles = l => l.map(f => `<a class="btn sm" href="${esc(blobUrl(f.id))}" target="_blank" rel="noopener">${/^image\//.test(f.mime || "") ? "🖼" : "📄"} ${esc(f.name || "Document")}</a>`).join("");
ACTIONS["ri-open"] = async el => { const d = await waitFind("inspections", el.dataset.id); if (!d) return; if (d.status === "draft" && !readOnly) riForm(d); else riView(d); };
function riView(d) {
  const s = d.signs?.inspector, prev = d.prevId && riGet(d.prevId), nx = riNext(d.id), ck = d.checks || {};
  modal(`${mHead(`<span class="mono">${esc(d.no || "")}</span> ${riChip(d)}`)}<div class="body">
    ${s?.test ? `<div class="banner bad">Signed in the test environment: no legal value.</div>` : ""}
    ${riSummary(d)}
    ${d.reason ? `<div class="quote">${esc(d.reason)}</div>` : ""}
    <h3>Checks</h3><table class="small"><tbody>${(RI_CLS[d.cls] || ["", []])[1].map(k => `<tr><td>${esc(RI_CHECK[k][1])}${ck[k]?.note ? `<div class="muted">${esc(ck[k].note)}</div>` : ""}</td><td class="r"><span class="chip sm ${({ ok: "good", nok: "bad" })[ck[k]?.r] || ""}">${RI_ANS[ck[k]?.r] || "—"}</span></td></tr>`).join("")}</tbody></table>
    ${d.notes ? `<h3>Notes</h3><div class="pre">${esc(d.notes)}</div>` : ""}
    <h3>Documents</h3><div class="row-g wrap">${riFiles(d.files || []) || `<span class="muted small">No document.</span>`}</div>
    ${s ? `<h3>Signature</h3><div>✍ ${signLine(s)}</div><div class="small muted mono ri-hash">SHA-256 ${esc(s.hash)}</div><div class="row-g wrap"><button class="btn sm" data-a="sign-check" data-coll="inspections" data-id="${d.id}">Verify signature</button><span class="sign-res small"></span></div>` : ""}
    ${typeof stForInsp === "function" ? stForInsp(d) : ""}
    ${prev || nx ? `<div class="row-g wrap ri-links">${prev ? `<button class="btn sm" data-a="ri-open" data-id="${prev.id}">Follows ${esc(prev.no)}</button>` : ""}${nx ? `<button class="btn sm" data-a="ri-open" data-id="${nx.id}">Follow-up: ${esc(nx.no || "…")}</button>` : ""}</div>` : ""}</div>
    <footer><div class="left">${s && !nx && !readOnly ? `<button class="btn" data-a="ri-form" data-prev="${d.id}">Follow-up inspection</button>` : ""}</div><button class="btn" data-close>Close</button><button class="btn primary" data-a="ri-pdf" data-id="${d.id}">PDF form</button></footer>`, "lg");
}
const riSummary = d => `<dl class="kv sm">${[["Item", [d.pn, d.desc].filter(Boolean).join(" · ")], ["Class", riClsName(d)], ["S/N", d.serial], ["Calibration date", d.calDate && fmtDate(d.calDate)], ["Next due", d.calDue && fmtDate(d.calDue)], ["Result", d.cls === "tool" && T_RESULT[d.calResult] && tr(T_RESULT[d.calResult][0])], ["Batch", d.batch], ["Quantity", d.cls !== "tool" && `${d.qty ?? ""} ${d.unit || ""}`], ["Certificate", [d.cert, d.certNo, d.certStatus].filter(Boolean).join(" · ")],
  ["Issued by", [d.certOrg, d.certDate && fmtDate(d.certDate)].filter(Boolean).join(" · ")], ["Certificate remarks", d.certRemarks], ["Specification", d.spec], ["Expiry date", d.expires && fmtDate(d.expires)], [d.cls === "tool" ? "Laboratory" : "Supplier", d.supplier], ["AMOS ref.", d.amosRef], ["Delivery note / AWB", d.dn], ["Aircraft", d.reg], ["Location", d.location],
  ["Decision", riDec(d)]].filter(([, v]) => v && String(v).trim()).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;

ACTIONS["ri-form"] = el => {
  const mv = el.dataset.move && S.partMoves.find(x => x.id === el.dataset.move), pv = el.dataset.prev && riGet(el.dataset.prev);
  riForm(mv ? riFromMove(mv) : pv ? riFromPrev(pv) : {});
};
function riForm(d0) {
  const d = Object.assign({ cls: "component", unit: "EA", qty: 1, date: today(), cert: "EASA Form 1" }, d0), files = [...(d.files || [])], ck = Object.assign({}, d.checks);
  const sel = (o, empty) => [["", empty || "—"], ...o.map(x => [x, x])];
  const m = modal(`${mHead(d.id ? `<span class="mono">${esc(d.no || "")}</span> ${riChip(d)}` : "New receiving inspection")}<form class="ri-form"><div class="body">
    ${d.ai ? `<div class="banner info">Huginn read the documents and filled in this draft. Compare every field with the original document before you sign.</div>` : ""}
    <h3>1. Item</h3><div class="fields">
    ${field("ri-cls", "Class (145.A.42)", d.cls, { type: "select", options: Object.entries(RI_CLS).map(([k, v]) => [k, v[0]]) })}${field("ri-date", "Inspection date", d.date, { type: "date", required: true })}
    <label class="f" data-for="tool">Tool *<select id="ri-tool"><option value="">Choose…</option>${S.tools.filter(t => t.id === d.toolId || (!t.out && t.calRequired !== false && ["lab", "us", "service"].includes(tStatus(t)))).sort((a, b) => (tStatus(b) === "lab") - (tStatus(a) === "lab") || String(tLabel(a)).localeCompare(String(tLabel(b)))).map(t => `<option value="${t.id}" ${t.id === d.toolId ? "selected" : ""}>${esc(tLabel(t))} · ${esc(t.name || "")}${tStatus(t) === "lab" ? " (at the lab)" : ""}</option>`).join("")}</select></label>
    ${field("ri-pn", "Part number (P/N)", d.pn, { cls: "mono", required: true })}${field("ri-desc", "Description", d.desc)}${field("ri-sn", "Serial number (S/N)", d.serial, { cls: "mono" })}${field("ri-batch", "Batch / lot", d.batch, { cls: "mono" })}
    ${field("ri-qty", "Quantity received", d.qty, { type: "number", step: "0.01", min: 0 })}${field("ri-unit", "Unit", d.unit)}${field("ri-exp", "Expiry date (shelf life)", d.expires, { type: "date" })}${field("ri-reg", "Aircraft (if any)", d.reg, { cls: "mono" })}</div>
    <h3>2. Documents</h3><div class="fields" data-for="part">
    ${field("ri-cert", "Certificate", d.cert, { type: "select", options: sel(RI_CERT) })}${field("ri-certno", "Certificate No.", d.certNo, { cls: "mono" })}${field("ri-certdate", "Certificate date", d.certDate, { type: "date" })}
    ${field("ri-certorg", "Issued by (organisation, approval No.)", d.certOrg)}${field("ri-cstat", "Status on the certificate", d.certStatus, { type: "select", options: sel(RI_CSTAT) })}${field("ri-spec", "Specification / standard", d.spec, { ph: "NAS, MS, AMS…" })}
    ${field("ri-sup", "Supplier", d.supplier)}${field("ri-amos", "AMOS ref. (order)", d.amosRef, { cls: "mono" })}${field("ri-dn", "Delivery note / AWB", d.dn, { cls: "mono" })}
    ${field("ri-crem", "Certificate remarks (limitations, AD, work order)", d.certRemarks, { type: "textarea", wide: true })}</div>
    <div class="fields" data-for="tool">${field("ri-calno", "Certificate No.", d.certNo, { cls: "mono" })}${field("ri-caldate", "Calibration date", d.calDate, { type: "date" })}${field("ri-caldue", "Next calibration due", d.calDue, { type: "date" })}
    ${field("ri-calres", "Result on the certificate", d.calResult ?? "conforme", { type: "select", options: [["", "—"], ...Object.entries(T_RESULT).map(([k, v]) => [k, tr(v[0])])] })}${field("ri-lab", "Laboratory", d.supplier)}</div>
    <div class="row-g wrap ri-files"></div>
    <h3>3. Checks</h3><div class="ri-checks"></div>
    <h3>4. Decision</h3><div class="stack-s">${Object.keys(RI_DEC).map(k => `<label class="chk line"><input type="radio" name="ri-dec" value="${k}" ${d.decision === k ? "checked" : ""}> <span data-dec="${k}"></span></label>`).join("")}</div>
    <div class="fields">${field("ri-loc", "Storage location", d.location, { ph: "Bonded store, quarantine cage…" })}${field("ri-reason", "Reason (quarantine or rejection)", d.reason, { type: "textarea", wide: true })}${field("ri-notes", "Notes", d.notes, { type: "textarea", wide: true })}</div></div>
    <footer>${d.id ? `<div class="left"><button type="button" class="btn danger" data-a="ri-del" data-id="${d.id}">Delete draft</button><button type="button" class="btn" id="ri-pdf">PDF form</button></div>` : ""}<button type="button" class="btn" data-close>Cancel</button><button class="btn">Save draft</button><button type="button" class="btn primary" id="ri-sign">Save and sign…</button></footer></form>`, "lg");
  const drawFiles = () => { m.querySelector(".ri-files").innerHTML = files.map((f, i) => `<span class="att-it">${riFiles([f])}<button type="button" class="x" data-rm="${i}" aria-label="Remove ${esc(f.name || "file")}">×</button></span>`).join("") +
    (assets ? `<label class="btn sm">+ Certificate / photo<input type="file" id="ri-file" accept="image/*,application/pdf" multiple hidden></label>` : "") + (files.length ? "" : `<span class="muted small">The certificate is needed for acceptance.</span>`); };
  const drawChecks = () => { let g = ""; m.querySelector(".ri-checks").innerHTML = RI_CLS[val("ri-cls")][1].map(k => { const [grp, l] = RI_CHECK[k], c = ck[k] || {}, h = grp !== g ? `<div class="ri-grp">${g = grp}</div>` : "";
    return `${h}<div class="ri-ck ${c.r === "nok" ? "bad" : ""}"><span>${esc(l)}</span><span class="seg yn" role="radiogroup" aria-label="${esc(l)}">${Object.entries(RI_ANS).filter(([r]) => r !== "na" || RI_NA.includes(k)).map(([r, t]) => `<label><input type="radio" name="ck-${k}" value="${r}" ${c.r === r ? "checked" : ""}><span>${t}</span></label>`).join("")}</span>
      ${c.r === "nok" ? `<input data-note="${k}" placeholder="Describe the discrepancy" aria-label="Discrepancy" value="${esc(c.note || "")}">` : ""}</div>`; }).join(""); };
  /* tool or part: only the fields of that class are shown */
  const showCls = () => { const t = val("ri-cls") === "tool"; m.querySelectorAll("[data-for]").forEach(x => { x.hidden = (x.dataset.for === "tool") !== t; });
    for (const k of ["ri-pn", "ri-desc", "ri-sn", "ri-batch", "ri-qty", "ri-unit", "ri-exp", "ri-reg"]) m.querySelector("#" + k).closest(".f").hidden = t;
    m.querySelector("#ri-pn").required = !t; m.querySelector("#ri-tool").required = t;
    m.querySelectorAll("[data-dec]").forEach(x => { x.textContent = (t ? RI_DEC_TOOL : RI_DEC)[x.dataset.dec]; }); };
  drawFiles(); drawChecks(); showCls();
  m.addEventListener("click", e => { const r = e.target.closest("[data-rm]"); if (r) { files.splice(+r.dataset.rm, 1); drawFiles(); } });
  m.addEventListener("input", e => { const k = e.target.dataset?.note; if (k) ck[k] = { r: "nok", note: e.target.value }; });
  m.addEventListener("change", async e => {
    const t = e.target;
    if (t.id === "ri-cls") { drawChecks(); showCls(); }
    if (t.id === "ri-tool") { const x = S.tools.find(y => y.id === t.value); if (x) { const p = riFromTool(x); if (p.supplier) m.querySelector("#ri-lab").value = p.supplier; m.querySelector("#ri-loc").value = p.location; } }
    if (t.id === "ri-caldate" && t.value) m.querySelector("#ri-caldue").value = addMonths(t.value, +S.tools.find(y => y.id === val("ri-tool"))?.intervalMonths || 12);
    if (/^ck-/.test(t.name || "")) { const k = t.name.slice(3); ck[k] = { r: t.value, note: t.value === "nok" ? ck[k]?.note || "" : "" }; drawChecks(); m.querySelector(t.value === "nok" ? `[data-note="${k}"]` : `[name="ck-${k}"]:checked`)?.focus(); }
    if (t.id === "ri-file") { const fs = [...t.files]; t.value = ""; if (fs.length) toast("Uploading…");
      for (const f of fs) { try { const r = await assets.upload(f, f.type ? undefined : { type: "application/pdf" }); files.push({ id: r.id, name: f.name, mime: f.type || "" }); } catch (x) { toast(x.code === "too_large" ? "File too large." : "Upload impossible for now."); } }
      drawFiles(); }
  });
  const collect = () => { const cls = val("ri-cls"), checks = {}; for (const k of RI_CLS[cls][1]) if (ck[k]?.r) checks[k] = ck[k];
    const common = { cls, checks, files, date: val("ri-date"), location: val("ri-loc"), decision: m.querySelector('[name="ri-dec"]:checked')?.value || "", reason: val("ri-reason"), notes: val("ri-notes") };
    if (cls === "tool") { const t = S.tools.find(x => x.id === val("ri-tool")) || {}, k = strip(d); for (const x of ["batch", "expires", "reg", "certDate", "certOrg", "certStatus", "certRemarks", "spec", "amosRef", "moveId"]) delete k[x];
      return Object.assign(k, common, { toolId: t.id || "", pn: t.toolNo || "", desc: t.name || "", serial: t.serial || "", qty: 1, unit: "EA", cert: "Calibration certificate", certNo: val("ri-calno"), supplier: val("ri-lab"), calDate: val("ri-caldate"), calDue: val("ri-caldue"), calResult: val("ri-calres") }); }
    return Object.assign(strip(d), common, { toolId: "", calDate: "", calDue: "", calResult: "", pn: val("ri-pn").toUpperCase(), desc: val("ri-desc"), serial: val("ri-sn").toUpperCase(), batch: val("ri-batch").toUpperCase(), qty: +val("ri-qty") || 0, unit: val("ri-unit"), expires: val("ri-exp"),
      reg: val("ri-reg").toUpperCase(), cert: val("ri-cert"), certNo: val("ri-certno"), certDate: val("ri-certdate"), certOrg: val("ri-certorg"), certStatus: val("ri-cstat"), certRemarks: val("ri-crem"), spec: val("ri-spec"), supplier: val("ri-sup"),
      amosRef: val("ri-amos"), dn: val("ri-dn") }); };
  const store = async () => { const id = await save("inspections", d.id, collect()); if (API) { try { await API.refresh(); } catch { } } return id; };
  const f = m.querySelector("form");
  f.onsubmit = async e => { e.preventDefault(); await store(); closeModal(); toast("Draft saved"); };
  m.querySelector("#ri-sign").onclick = async () => { if (!f.reportValidity()) return; const id = await store(); riSign(id); };
  const p = m.querySelector("#ri-pdf"); if (p) p.onclick = async () => riPdf(Object.assign({ id: d.id }, collect()));
}
function riSign(id) {
  signBox({ coll: "inspections", id, slot: "inspector", title: "Sign the receiving inspection", summary: riSummary,
    statement: "I inspected this item and its documents as recorded in this form, and I confirm the decision above.",
    onDone: async i => { const d = await waitFind("inspections", i); if (d) riView(d); } });
}
ACTIONS["ri-del"] = el => confirmBox("Delete this draft inspection?", () => remove("inspections", el.dataset.id), "Delete draft");

/* ---- PDF form: pre-filled; without a digital signature, empty lines are left to sign on paper ---- */
ACTIONS["ri-pdf"] = el => { const d = riGet(el.dataset.id); if (d) riPdf(d); };
async function riPdf(d) {
  let doc; try { doc = await newPdf(); } catch { toast("PDF impossible for now."); return; }
  const tool = d.cls === "tool", s = d.signs?.inspector, st = settings(), ck = d.checks || {}, utc = x => x ? String(x).replace("T", " ").replace(/:\d\dZ$/, " UTC") : "";
  pdfHeader(doc, tool ? "TOOL RECEIVING INSPECTION" : "PART RECEIVING INSPECTION", d.no || "Draft", [st.approval ? "Approval " + st.approval : "", [st.stationCode, st.stationName].filter(Boolean).join(" "), tool ? "EASA 145.A.40" : "EASA 145.A.42"].filter(Boolean));
  const two = [{ t: "", w: 34 }, { t: "", w: 56 }, { t: "", w: 34 }, { t: "", w: 56 }], date = x => x ? fmtDate(x) : "";
  let y = pdfTable(doc, 15, 46, [{ t: tool ? "1. Tool" : "1. Part", w: 34 }, ...two.slice(1)], tool ? [
    ["Class", riClsName(d), "Inspection date", date(d.date)], ["Tool No.", d.pn, "Description", d.desc], ["S/N", d.serial, "Laboratory", d.supplier], ["Certificate No.", d.certNo, "Result", T_RESULT[d.calResult] ? tr(T_RESULT[d.calResult][0]) : ""],
    ["Calibration date", date(d.calDate), "Next due", date(d.calDue)], ["Lab reference", d.dn, "Location", d.location]] : [
    ["Class", riClsName(d), "Inspection date", date(d.date)], ["P/N", d.pn, "Description", d.desc], ["S/N", d.serial, "Batch / lot", d.batch], ["Quantity", `${d.qty ?? ""} ${d.unit || ""}`, "Expiry date", date(d.expires)],
    ["Certificate", d.cert, "Certificate No.", d.certNo], ["Issued by", d.certOrg, "Certificate date", date(d.certDate)], ["Status", d.certStatus, "Specification", d.spec],
    ["Supplier", d.supplier, "AMOS ref.", d.amosRef], ["Delivery note", d.dn, "Aircraft", d.reg], ["Remarks", d.certRemarks, "Location", d.location]]);
  y = pdfTable(doc, 15, y + 4, [{ t: "2. Checks", w: 98 }, { t: "Result", w: 40 }, { t: "Discrepancy", w: 42 }], RI_CLS[d.cls][1].map(k => [RI_CHECK[k][1], RI_ANS[ck[k]?.r] || `[  ] OK  [  ] Not OK${RI_NA.includes(k) ? "  [  ] N/A" : ""}`, ck[k]?.note || ""]));
  y = pdfTable(doc, 15, y + 4, [{ t: "3. Decision", w: 34 }, { t: "", w: 146 }], [["Decision", riDec(d) || "[  ] Accepted     [  ] Quarantine     [  ] Rejected"], ...(d.reason || !s ? [["Reason", d.reason || ""]] : []), ...(d.notes ? [["Notes", d.notes]] : []), ...((d.files || []).length ? [["Attached", d.files.map(f => f.name).join(", ")]] : [])]);
  if (y > 246) { doc.addPage(); y = 16; }
  y = pdfTable(doc, 15, y + 4, [{ t: "4. Signature of the inspector", w: 60 }, { t: "", w: 120 }], s
    ? [["Signed digitally by", `${s.name}${s.fn ? " · " + tr(STAFF_FN[s.fn] || s.fn) : ""} · ${utc(s.at)} (${fmtDT(s.at)})`], ["Signature ID", s.id], ["Record SHA-256", s.hash]]
    : [["Name", ""], ["Authorisation No.", ""], ["Date and signature", ""]]);
  if (s?.test) { doc.setTextColor(180, 0, 30); doc.setFontSize(11); doc.text("TEST ENVIRONMENT - NO LEGAL VALUE", 15, y + 8); doc.setTextColor(0); }
  else if (!s) { doc.setFontSize(8.5); doc.setTextColor(110); doc.text("Not signed digitally.", 15, y + 7); doc.setTextColor(0); }
  const n = doc.getNumberOfPages(); for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFontSize(8); doc.setTextColor(120); doc.text(`${d.no || "Draft"}   Page ${i} / ${n}`, 195, 290, { align: "right" }); doc.setTextColor(0); }
  await offerFile(`${d.no || "receiving-inspection"}${d.pn ? "-" + d.pn.replace(/[^A-Za-z0-9.-]+/g, "_") : ""}.pdf`, doc.output("blob"), "application/pdf");
  if (API && d.id && s) API.call("POST", "log/event", { action: "pdf", coll: "inspections", id: d.id }).catch(() => { });
}

WIDGETS.receiving = { h: 6, t: "Receiving inspection", ic: "🔎", c: "green", m: "reception", size: "m", d: "Parts and tools to inspect or in quarantine.",
  r() { const l = S.inspections.filter(riOpen), qn = l.filter(d => d.status === "quarantine");
    return `<div class="w-stats">${wStat(l.length - qn.length, "to finish")}${wStat(qn.length, "in quarantine", qn.length ? "bad" : "")}</div>
      <div class="w-list">${l.slice(0, 4).map(d => `<div class="list-row click" data-a="ri-open" data-id="${d.id}"><span><b class="mono">${esc(d.pn)}</b> <span class="muted small">${esc(d.desc || "")}</span></span>${riChip(d)}</div>`).join("") || wEmpty("No inspection to do.")}</div>${wLink("reception")}`; } };
