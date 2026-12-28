"use strict";
/* ======================= INVOICES (facturation · étape 1 : factures de vente) =======================
   L'organisation qui utilise l'outil encode SA société de facturation (pays, n° d'entreprise, TVA, banque, numérotation) :
   rien n'est propre à un pays dans le code. Les factures se préparent depuis la Charge Sheet (un client, un mois),
   détaillées par rotation comme la Charge Sheet.
   settings/company.billing = { name, address, city, country, regNo, vatNo, email, phone, bank, iban, swift, currency, vatRate, vatNote, terms, prefix, next, footer }
   invoices/<id> = { kind: "invoice" | "credit", status: "draft" | "issued" | "paid" | "credited", number, date, due, month, clientId,
                     client: {…} (copie à l'émission), issuer: {…} (copie à l'émission), currency, vatRate, vatNote, notes,
                     lines: [{ chargeLineId, rotation, reg, date, type, workType, description, qty, unit, price, amount }],
                     net, vat, total, issued: {by, at}, paid: {by, at, amount, ref}, creditOf, creditedBy }
   Une facture émise ne se modifie plus (contrôlé par le serveur) : on l'annule par un avoir. */
const canBill = () => !readOnly && isOffice();
const billCfg = () => Object.assign({ currency: "EUR", vatRate: 0, terms: 30, prefix: "INV-", next: 1 }, settings().billing || {});
const INV_ST = { draft: ["Draft", ""], issued: ["Issued", "warn"], paid: ["Paid", "good"], credited: ["Credited", "muted"] };
const invMoney = (v, cur) => { try { return new Intl.NumberFormat(LOCALES[LANG], { style: "currency", currency: cur || "EUR" }).format(+v || 0); } catch { return fmtN.format(+v || 0) + " " + (cur || ""); } };
const invTotals = (lines, rate) => { const net = r2(lines.reduce((a, l) => a + (+l.amount || 0), 0)), vat = r2(net * (+rate || 0) / 100); return { net, vat, total: r2(net + vat) }; };
const invNo = n => { const b = billCfg(); return `${b.prefix || ""}${String(n).padStart(5, "0")}`; };
/* prochain numéro : jamais en dessous du compteur ni d'un numéro déjà émis (suite sans trou) */
function invNextSeq() {
  const b = billCfg(), used = S.invoices.filter(i => i.number).map(i => { const m = /(\d+)$/.exec(i.number); return m ? +m[1] : 0; });
  return Math.max(+b.next || 1, ...used.map(x => x + 1));
}
const invOverdue = i => i.status === "issued" && i.due && i.due < today();
const clientAddr = c => [c.address, c.city, c.country].filter(Boolean).join(", ");
/* lignes de Charge Sheet d'un client et d'un mois, pas encore facturées ni reprises dans un brouillon */
function invFreeLines(clientId, ym) {
  const taken = new Set(S.invoices.filter(i => i.status !== "credited").flatMap(i => (i.lines || []).map(l => l.chargeLineId)).filter(Boolean));
  return S.chargeLines.filter(l => l.clientId === clientId && (l.date || "").startsWith(ym) && !l.invoiced && !taken.has(l.id))
    .sort((a, b) => (a.date + a.rotation + CH_TYPES.indexOf(a.type)).localeCompare(b.date + b.rotation + CH_TYPES.indexOf(b.type)));
}

VIEWS.invoices = {
  render() {
    const q = UI.q.toLowerCase(), f = UI.filter, b = billCfg(), ok = !!(b.name && b.regNo);
    const all = S.invoices.slice().sort((a, b) => String(b.number || "~" + b.date).localeCompare(String(a.number || "~" + a.date)));
    const rows = all.filter(i => (f === "tous" || (f === "overdue" ? invOverdue(i) : i.status === f)) && (!q || [i.number, i.client?.name, client(i.clientId)?.name, i.month].join(" ").toLowerCase().includes(q)));
    const open = all.filter(i => i.status === "issued"), due = {};
    for (const i of open) due[i.currency] = (due[i.currency] || 0) + (+i.total || 0);
    return head("Invoices", "Sales invoices prepared from the Charge Sheet, one per customer and month, detailed per rotation",
      `${canBill() ? `<button class="btn" data-a="bill-cfg">Billing company</button><button class="btn primary" data-a="inv-new" ${ok ? "" : "disabled title=\"Fill in the billing company first\""}>New invoice</button>` : ""}`) +
      (ok ? "" : `<div class="banner warn">Before the first invoice, enter <b>your billing company</b>: legal name, country, company and VAT numbers, bank details and numbering. <button class="btn sm" data-a="bill-cfg">Billing company</button></div>`) +
      `<div class="row-g wrap mb">${Object.entries(due).map(([c, v]) => `<div class="panel tile"><div class="lbl">Unpaid ${esc(c)}</div><div class="val num">${esc(invMoney(v, c))}</div></div>`).join("")}
        <div class="panel tile ${all.some(invOverdue) ? "c-red" : ""}"><div class="lbl">Overdue</div><div class="val">${all.filter(invOverdue).length}</div></div>
        <div class="panel tile"><div class="lbl">Drafts</div><div class="val">${all.filter(i => i.status === "draft").length}</div></div></div>` +
      `<div class="panel">${searchBar("Number, customer, month…", [["tous", "All"], ["draft", "Drafts"], ["issued", "Unpaid"], ["overdue", "Overdue", all.some(invOverdue)], ["paid", "Paid"]])}
      <div class="tablewrap"><table><thead><tr><th>Number</th><th>Date</th><th>Customer</th><th>Period</th><th class="r">Net</th><th class="r">VAT</th><th class="r">Total</th><th>Due</th><th>Status</th></tr></thead><tbody>
      ${rows.map(i => `<tr class="click" data-a="inv-open" data-id="${i.id}"><td class="mono"><b>${esc(i.number || "—")}</b>${i.kind === "credit" ? ` <span class="chip sm bad">Credit note</span>` : ""}</td><td class="small">${esc(fmtDate(i.date))}</td>
        <td><b>${esc(i.client?.code || client(i.clientId)?.code || "")}</b> ${esc(i.client?.name || client(i.clientId)?.name || "")}</td><td class="small">${esc(i.month || "")}</td>
        <td class="r num">${esc(invMoney(i.net, i.currency))}</td><td class="r num">${esc(invMoney(i.vat, i.currency))}</td><td class="r num"><b>${esc(invMoney(i.total, i.currency))}</b></td>
        <td class="small ${invOverdue(i) ? "txt-bad" : ""}">${i.due ? esc(fmtDate(i.due)) : ""}</td><td><span class="chip sm ${invOverdue(i) ? "bad" : INV_ST[i.status]?.[1] || ""}">${invOverdue(i) ? "Overdue" : INV_ST[i.status]?.[0] || i.status}</span></td></tr>`).join("")}
      </tbody></table>${rows.length ? "" : `<div class="empty">${all.length ? "Nothing matches." : "No invoice yet."}</div>`}</div></div>`;
  }
};

/* ---- société qui facture (propre à chaque organisation) ---- */
ACTIONS["bill-cfg"] = () => {
  if (!canBill()) return;
  const b = billCfg(), s = settings();
  const m = modal(`${mHead("Billing company")}<form><div class="body"><div class="hint">The company that issues the invoices. Each organisation enters its own: country, legal mentions and VAT rules are yours to set.</div><div class="fields">
    ${field("b-name", "Legal name", b.name || s.name || "", { autofocus: true })}${field("b-country", "Country", b.country || "", { ph: "e.g. Iceland" })}
    ${field("b-address", "Address", b.address || s.address || "", { wide: true })}${field("b-city", "Postcode and city", b.city || "")}
    ${field("b-regno", "Company registration no.", b.regNo || "", { cls: "mono", ph: "e.g. kennitala, KBO, Companies House…" })}${field("b-vatno", "VAT no.", b.vatNo || s.vat || "", { cls: "mono" })}
    ${field("b-email", "Billing e-mail", b.email || s.email || "", { type: "email" })}${field("b-phone", "Phone", b.phone || s.phone || "")}
    ${field("b-bank", "Bank", b.bank || "")}${field("b-iban", "IBAN / account no.", b.iban || "", { cls: "mono" })}${field("b-swift", "BIC / SWIFT", b.swift || "", { cls: "mono" })}
    ${field("b-cur", "Default currency", b.currency || "EUR", { type: "currency" })}${field("b-vat", "Default VAT rate (%)", b.vatRate ?? 0, { cls: "mono" })}
    ${field("b-vatnote", "VAT mention when 0% (e.g. reverse charge, export of services)", b.vatNote || "", { wide: true })}
    ${field("b-terms", "Payment terms (days)", b.terms ?? 30, { type: "number", min: 0 })}${field("b-prefix", "Number prefix", b.prefix ?? "INV-", { cls: "mono" })}
    ${field("b-next", "Next number", invNextSeq(), { type: "number", min: 1 })}
    ${field("b-footer", "Footer (legal mentions, late payment terms…)", b.footer || "", { type: "textarea", wide: true })}</div><div class="err" id="b-err"></div></div>
    <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></footer></form>`);
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault();
    const rate = +String(val("b-vat") || 0).replace(",", "."), cur = val("b-cur").trim().toUpperCase() || "EUR";
    if (isNaN(rate) || rate < 0 || rate > 100) { m.querySelector("#b-err").textContent = "The VAT rate must be between 0 and 100."; return; }
    if (!/^[A-Z]{3}$/.test(cur)) { m.querySelector("#b-err").textContent = "Currency: a 3-letter code such as EUR, USD or ISK."; return; }
    if (+val("b-next") < invNextSeq() && S.invoices.some(i => i.number)) { m.querySelector("#b-err").textContent = `The next number cannot go below ${invNextSeq()} (already issued).`; return; }
    await saveSettings({ billing: { name: val("b-name").trim(), country: val("b-country").trim(), address: val("b-address").trim(), city: val("b-city").trim(), regNo: val("b-regno").trim(), vatNo: val("b-vatno").trim(),
      email: val("b-email").trim(), phone: val("b-phone").trim(), bank: val("b-bank").trim(), iban: val("b-iban").trim(), swift: val("b-swift").trim(), currency: cur, vatRate: rate, vatNote: val("b-vatnote").trim(),
      terms: Math.max(0, +val("b-terms") || 0), prefix: val("b-prefix"), next: Math.max(1, +val("b-next") || 1), footer: val("b-footer").trim() } });
    closeModal(); render(true); toast("Billing company saved");
  };
};

/* ---- nouvelle facture : un client, un mois → brouillon avec les lignes libres de la Charge Sheet ---- */
ACTIONS["inv-new"] = () => {
  if (!canBill()) return;
  const ym = UI.chMonth || today().slice(0, 7), months = Array.from({ length: 6 }, (_, i) => ymAdd(ym, -i));
  const opts = () => { const mo = val("in-month") || ym; return S.clients.slice().sort(byName).map(c => [c, invFreeLines(c.id, mo)]).filter(([, l]) => l.length); };
  const m = modal(`${mHead("New invoice")}<form><div class="body"><div class="fields">
    ${field("in-month", "Month of the work", ym, { type: "select", options: months.map(x => [x, `${MONTHS_L.en[+x.slice(5) - 1]} ${x.slice(0, 4)}`]) })}
    <div class="f wide"><span>Customer (Charge Sheet lines not invoiced yet)</span><div id="in-clients" class="stack"></div></div></div><div class="err" id="in-err"></div></div>
    <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Create the draft</button></footer></form>`);
  const draw = () => { const o = opts(); m.querySelector("#in-clients").innerHTML = o.length ? o.map(([c, l], i) => { const un = l.filter(x => !x.reviewed).length, t = l.reduce((a, x) => a + chAmount(x), 0);
    return `<label class="chk line"><input type="radio" name="in-c" value="${c.id}" ${i ? "" : "checked"}> <b>${esc(chCode(c))}</b> ${esc(c.name)} · ${plural(l.length, "line")} · ${esc(invMoney(t, l[0].currency))}${un ? ` <span class="chip sm warn">${un} not reviewed</span>` : ""}</label>`; }).join("")
    : `<div class="muted">Nothing left to invoice for this month.</div>`; };
  draw(); m.querySelector("#in-month").onchange = draw;
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault();
    const cid = (m.querySelector("[name=in-c]:checked") || {}).value, mo = val("in-month"); if (!cid) { m.querySelector("#in-err").textContent = "Choose a customer."; return; }
    const b = billCfg(), ls = invFreeLines(cid, mo), d = today(), due = iso(new Date(Date.now() + (+b.terms || 0) * 864e5));
    const lines = ls.map(l => ({ chargeLineId: l.id, rotation: l.rotation || "", reg: l.reg || "", date: l.date, type: l.type, workType: l.workType || "", description: l.description || "", qty: +l.qty || 0, unit: l.unit || "", price: +l.price || 0, amount: chAmount(l), hDone: l.hDone, hIncl: l.hIncl, files: (l.files || []).slice() }));
    const cur = (ls.find(l => l.currency) || {}).currency || b.currency, rate = +b.vatRate || 0;
    const id = await save("invoices", null, Object.assign({ kind: "invoice", station: stnCode(), status: "draft", date: d, due, month: mo, clientId: cid, currency: cur, vatRate: rate, vatNote: rate ? "" : b.vatNote || "", notes: "", lines }, invTotals(lines, rate)));
    closeModal(); toast("Draft created"); ACTIONS["inv-open"]({ dataset: { id } });
  };
};

/* ---- fiche d'une facture ---- */
function invBlocksHtml(i, edit) {
  const keys = [...new Set((i.lines || []).map(l => l.rotation || "~" + l.date + l.reg))];
  return `<div class="tablewrap"><table class="chs"><thead><tr><th>Type</th><th>Work type</th><th>Description</th><th class="r">Qty</th><th>Unit</th><th class="r">Price</th><th class="r">Amount</th>${edit ? "<th></th>" : ""}</tr></thead><tbody>
    ${keys.map(k => { const b = i.lines.filter(l => (l.rotation || "~" + l.date + l.reg) === k), l0 = b[0], ta = b.find(x => x.hIncl), sub = b.reduce((a, x) => a + (+x.amount || 0), 0);
      return `<tr class="ch-blk"><td colspan="${edit ? 8 : 7}"><div class="row-sb wrap"><div><b class="mono">${esc(l0.reg || "—")}</b> · ${esc(fmtDate(l0.date))}${l0.rotation ? ` · <span class="mono small">${esc(l0.rotation)}</span>` : ""}${ta ? ` <span class="small muted">Defects ${fmtN.format(ta.hDone)} h − ${fmtN.format(ta.hIncl)} h included = <b>${fmtN.format(ta.qty)} Mhrs</b></span>` : ""}</div><b class="num">${esc(invMoney(sub, i.currency))}</b></div></td></tr>` +
        b.map(l => `<tr class="ch-in"><td class="small">${esc(l.type || "")}</td><td class="small">${esc(l.workType)}</td><td class="small pre chdesc">${esc(l.description)}${(l.files || []).length ? `<div class="row-g wrap">${l.files.map(x => fileThumb(x, "")).join("")}</div>` : ""}</td><td class="r num">${fmtN.format(l.qty)}</td><td class="small">${esc(l.unit)}</td><td class="r num">${fmtN.format(l.price)}</td><td class="r num"><b>${fmtN.format(l.amount)}</b></td>
          ${edit ? `<td><button type="button" class="x" data-inrm="${esc(l.chargeLineId || "")}" title="Remove from this invoice (stays in the Charge Sheet)">×</button></td>` : ""}</tr>`).join(""); }).join("")}
    </tbody></table></div>`;
}
/* les factures sont communes, mais leurs lignes viennent du Charge Sheet d'une station */
const invSt = i => i.station || stnMainCode();
ACTIONS["inv-open"] = el => {
  const i = S.invoices.find(x => x.id === el.dataset.id); if (!i) return;
  const c = i.client || client(i.clientId) || {}, draft = i.status === "draft", ed = canBill() && draft;
  const m = modal(`${mHead(`${i.kind === "credit" ? "Credit note" : "Invoice"} ${esc(i.number || "(draft)")}`)}<div class="body stack">
    <div class="row-sb wrap"><div><b>${esc(chCode(client(i.clientId)) || "")}</b> ${esc(c.name || "")}${stnMulti() ? ` <span class="chip sm">${esc(invSt(i))}</span>` : ""}<div class="small muted">${esc(clientAddr(c))}${c.vat ? " · VAT " + esc(c.vat) : ""}</div></div>
      <div><span class="chip ${invOverdue(i) ? "bad" : INV_ST[i.status]?.[1] || ""}">${invOverdue(i) ? "Overdue" : INV_ST[i.status]?.[0]}</span>${i.issued ? `<div class="small muted">Issued by ${esc(i.issued.by)} · ${esc(fmtDT(i.issued.at))}</div>` : ""}${i.paid ? `<div class="small muted">Paid ${esc(fmtDate(i.paid.date || i.paid.at.slice(0, 10)))}${i.paid.ref ? " · " + esc(i.paid.ref) : ""}</div>` : ""}${i.creditOf ? `<div class="small">Cancels ${esc(S.invoices.find(x => x.id === i.creditOf)?.number || "")}</div>` : ""}${i.creditedBy ? `<div class="small">Cancelled by credit note ${esc(S.invoices.find(x => x.id === i.creditedBy)?.number || "")}</div>` : ""}</div></div>
    ${ed ? `<div class="fields">${field("iv-date", "Invoice date", i.date, { type: "date" })}${field("iv-due", "Due date", i.due, { type: "date" })}${field("iv-cur", "Currency", i.currency, { type: "currency" })}${field("iv-rate", "VAT rate (%)", i.vatRate, { cls: "mono" })}
      ${field("iv-vatnote", "VAT mention (when 0%)", i.vatNote || "", { wide: true })}${field("iv-notes", "Note on the invoice (PO number, contract…)", i.notes || "", { wide: true })}</div>`
      : `<div class="small">Date <b>${esc(fmtDate(i.date))}</b> · due <b>${esc(fmtDate(i.due))}</b> · period ${esc(i.month || "")}${i.notes ? ` · ${esc(i.notes)}` : ""}</div>`}
    <div id="iv-lines">${invBlocksHtml(i, ed)}</div>
    <div class="row-g wrap" style="justify-content:flex-end;gap:24px"><span>Net <b class="num">${esc(invMoney(i.net, i.currency))}</b></span><span>VAT ${fmtN.format(i.vatRate || 0)}% <b class="num">${esc(invMoney(i.vat, i.currency))}</b></span><span>Total <b class="num">${esc(invMoney(i.total, i.currency))}</b></span></div>
    <div class="err" id="iv-err"></div></div>
    <footer>${ed ? `<div class="left"><button type="button" class="btn danger" data-ivdel>Delete draft</button></div>` : ""}
      <button type="button" class="btn" data-ivprint>Print / PDF</button>
      ${ed ? `<button type="button" class="btn" data-ivsave>Save draft</button><button type="button" class="btn primary" data-ivissue>Issue invoice</button>` : ""}
      ${canBill() && i.status === "issued" ? `<button type="button" class="btn" data-ivcredit>Credit note</button><button type="button" class="btn primary" data-ivpaid>Mark as paid</button>` : ""}
      ${canBill() && i.status === "paid" ? `<button type="button" class="btn" data-ivunpaid>Not paid after all</button>` : ""}</footer>`, "lg");
  const lines = (i.lines || []).slice();
  const form = () => { const rate = +String(val("iv-rate") || 0).replace(",", "."); return Object.assign({ date: val("iv-date"), due: val("iv-due"), currency: val("iv-cur").trim().toUpperCase() || i.currency, vatRate: isNaN(rate) ? 0 : rate, vatNote: val("iv-vatnote").trim(), notes: val("iv-notes").trim(), lines }, invTotals(lines, rate)); };
  const err = t => { m.querySelector("#iv-err").textContent = t; };
  m.addEventListener("click", async e => { const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.inrm != null) { const k = lines.findIndex(l => (l.chargeLineId || "") === b.dataset.inrm); if (k >= 0) lines.splice(k, 1); m.querySelector("#iv-lines").innerHTML = invBlocksHtml(Object.assign({}, i, { lines }), true); }
    else if (b.hasAttribute("data-ivprint")) invPrint(Object.assign({}, i, draft && ed ? form() : {}));
    else if (b.hasAttribute("data-ivsave")) { await patch("invoices", i.id, form()); closeModal(); toast("Draft saved"); }
    else if (b.hasAttribute("data-ivdel")) confirmBox("Delete this draft? The Charge Sheet lines become free to invoice again.", async () => { await remove("invoices", i.id); closeModal(); });
    else if (b.hasAttribute("data-ivissue")) {
      if (invSt(i) !== stnCode()) return err(`This invoice bills work done at ${stnName(invSt(i))}: open that station to issue it (its Charge Sheet lines are marked at the same time).`);
      const f = form(), bc = billCfg();
      if (!lines.length) return err("An invoice needs at least one line.");
      if (!f.date || !f.due) return err("Fill in the invoice and due dates.");
      if (!f.vatRate && !f.vatNote) return err("With 0% VAT, give the VAT mention (e.g. reverse charge, export of services).");
      if (!bc.name || !bc.regNo) return err("Fill in the billing company first.");
      confirmBox(`Issue this invoice for <b>${esc(invMoney(f.total, f.currency))}</b>? It gets the next number and can no longer be changed (only cancelled by a credit note).`, async () => {
        const seq = invNextSeq(), number = invNo(seq), cl = client(i.clientId) || {};
        await patch("invoices", i.id, Object.assign(f, { status: "issued", number, issued: { by: meName(), at: new Date().toISOString() },
          client: { name: cl.name || "", code: chCode(cl), address: cl.address || "", city: cl.city || "", country: cl.country || "", vat: cl.vat || "" },
          issuer: { name: bc.name, address: bc.address, city: bc.city, country: bc.country, regNo: bc.regNo, vatNo: bc.vatNo, email: bc.email, phone: bc.phone, bank: bc.bank, iban: bc.iban, swift: bc.swift, footer: bc.footer } }));
        await saveSettings({ billing: Object.assign({}, settings().billing || {}, { next: seq + 1 }) });
        if (i.kind === "credit") await invIssueHook(Object.assign({}, i, f));
        else for (const l of lines) if (l.chargeLineId && S.chargeLines.some(x => x.id === l.chargeLineId)) await patch("chargeLines", l.chargeLineId, { invoiced: true, invoiceId: i.id, invoiceNo: number });
        closeModal(); toast(`${i.kind === "credit" ? "Credit note" : "Invoice"} ${number} issued`);
      }, "Issue");
    }
    else if (b.hasAttribute("data-ivpaid")) {
      const pm = modal(`${mHead("Payment received")}<form><div class="body"><div class="fields">${field("pd-date", "Payment date", today(), { type: "date" })}${field("pd-amt", "Amount", i.total, { cls: "mono" })}${field("pd-ref", "Reference (bank, transfer…)", "", { wide: true })}</div></div>
        <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Mark as paid</button></footer></form>`, "sm");
      pm.querySelector("form").onsubmit = async ev => { ev.preventDefault(); await patch("invoices", i.id, { status: "paid", paid: { by: meName(), at: new Date().toISOString(), date: val("pd-date"), amount: +String(val("pd-amt")).replace(",", ".") || i.total, ref: val("pd-ref").trim() } }); closeModal(); toast("Marked as paid"); };
    }
    else if (b.hasAttribute("data-ivunpaid")) { await patch("invoices", i.id, { status: "issued", paid: null }); closeModal(); }
    else if (b.hasAttribute("data-ivcredit")) confirmBox(`Create a credit note cancelling <b>${esc(i.number)}</b>? It is created as a draft; when you issue it, the Charge Sheet lines become free to invoice again.`, async () => {
      const neg = (i.lines || []).map(l => Object.assign({}, l, { qty: -l.qty, amount: -l.amount }));
      const id = await save("invoices", null, Object.assign({ kind: "credit", station: i.station || stnMainCode(), status: "draft", date: today(), due: today(), month: i.month, clientId: i.clientId, currency: i.currency, vatRate: i.vatRate, vatNote: i.vatNote, notes: `Credit note for invoice ${i.number}`, creditOf: i.id, lines: neg }, invTotals(neg, i.vatRate)));
      closeModal(); ACTIONS["inv-open"]({ dataset: { id } }); }, "Create");
  });
};
/* émission d'un avoir : la facture d'origine passe « Credited », ses lignes de Charge Sheet redeviennent libres */
const invIssueHook = async inv => {
  if (inv.kind !== "credit" || !inv.creditOf) return;
  const o = S.invoices.find(x => x.id === inv.creditOf); if (!o) return;
  await patch("invoices", o.id, { status: "credited", creditedBy: inv.id });
  for (const l of o.lines || []) if (l.chargeLineId && S.chargeLines.some(x => x.id === l.chargeLineId)) await patch("chargeLines", l.chargeLineId, { invoiced: false, invoiceId: null, invoiceNo: null });
};

/* ---- impression / PDF (navigateur) ---- */
function invPrint(i) {
  const is = i.issuer || billCfg(), c = i.client || (() => { const x = client(i.clientId) || {}; return { name: x.name, address: x.address, city: x.city, country: x.country, vat: x.vat }; })(), e = x => esc(x == null ? "" : String(x));
  const keys = [...new Set((i.lines || []).map(l => l.rotation || "~" + l.date + l.reg))], cur = i.currency;
  const body = keys.map(k => { const b = i.lines.filter(l => (l.rotation || "~" + l.date + l.reg) === k), l0 = b[0], ta = b.find(x => x.hIncl), sub = b.reduce((a, x) => a + (+x.amount || 0), 0);
    return `<tr class="blk"><td colspan="5"><b>${e(l0.reg)}</b> · ${e(fmtDate(l0.date))}${l0.rotation ? ` · ${e(l0.rotation)}` : ""}${ta ? ` · Defects ${ta.hDone} h − ${ta.hIncl} h included = ${ta.qty} Mhrs` : ""}</td><td class="r"><b>${e(invMoney(sub, cur))}</b></td></tr>` +
      b.map(l => `<tr><td>${e(l.workType || l.type)}</td><td class="d">${e(l.description)}${(l.files || []).length ? `<div class="muted">Attached: ${e(l.files.map(x => x.name).join(", "))}</div>` : ""}</td><td class="r">${e(fmtN.format(l.qty))} ${e(l.unit)}</td><td class="r">${e(fmtN.format(l.price))}</td><td></td><td class="r">${e(invMoney(l.amount, cur))}</td></tr>`).join(""); }).join("");
  const title = `${i.kind === "credit" ? "CREDIT NOTE" : "INVOICE"} ${i.number || "DRAFT"}`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${e(title)}</title><style>
body{font:13px/1.45 system-ui,Segoe UI,sans-serif;color:#111;max-width:900px;margin:24px auto;padding:0 20px}h1{font-size:22px;margin:0 0 4px}.top{display:flex;justify-content:space-between;gap:24px;margin-bottom:24px}.muted{color:#555}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{padding:5px 6px;border-bottom:1px solid #ddd;text-align:left;vertical-align:top}th{background:#f2f2f2;font-size:12px}.r{text-align:right;white-space:nowrap}.d{white-space:pre-wrap;font-size:12px;max-width:380px}
tr.blk td{background:#eef4ff;border-top:2px solid #2563eb}.tot{margin-top:14px;margin-left:auto;width:320px}.tot td{border:none}.tot tr:last-child td{font-size:16px;font-weight:700;border-top:2px solid #111}.draft{color:#b00020;font-weight:700}
.foot{margin-top:28px;font-size:11px;color:#444;white-space:pre-wrap;border-top:1px solid #ddd;padding-top:8px}@media print{body{margin:0}}</style></head><body>
<div class="top"><div><h1>${e(is.name || "")}</h1><div>${e(is.address || "")}<br>${e([is.city, is.country].filter(Boolean).join(", "))}</div><div class="muted">${is.regNo ? "Reg. no. " + e(is.regNo) : ""}${is.vatNo ? " · VAT " + e(is.vatNo) : ""}<br>${e([is.email, is.phone].filter(Boolean).join(" · "))}</div></div>
<div style="text-align:right"><h1>${e(title)}</h1>${i.number ? "" : `<div class="draft">DRAFT · not valid as an invoice</div>`}<div>Date: <b>${e(fmtDate(i.date))}</b></div><div>Due: <b>${e(fmtDate(i.due))}</b></div><div class="muted">Period: ${e(i.month || "")}</div></div></div>
<div><b>Bill to</b><br>${e(c.name || "")}<br>${e(c.address || "")}${c.city || c.country ? "<br>" + e([c.city, c.country].filter(Boolean).join(", ")) : ""}${c.vat ? "<br>VAT " + e(c.vat) : ""}</div>
${i.notes ? `<p>${e(i.notes)}</p>` : ""}
<table><thead><tr><th>Work type</th><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th><th></th><th class="r">Amount</th></tr></thead><tbody>${body}</tbody></table>
<table class="tot"><tr><td>Net</td><td class="r">${e(invMoney(i.net, cur))}</td></tr><tr><td>VAT ${e(fmtN.format(i.vatRate || 0))}%</td><td class="r">${e(invMoney(i.vat, cur))}</td></tr><tr><td>Total ${e(cur)}</td><td class="r">${e(invMoney(i.total, cur))}</td></tr></table>
${!+i.vatRate && i.vatNote ? `<p class="muted">${e(i.vatNote)}</p>` : ""}
<p>${is.bank || is.iban ? `Payment to ${e(is.bank || "")} · IBAN ${e(is.iban || "")}${is.swift ? " · BIC " + e(is.swift) : ""} · reference <b>${e(i.number || "")}</b>` : ""}</p>
${is.footer ? `<div class="foot">${e(is.footer)}</div>` : ""}<script>setTimeout(()=>print(),300)<\/script></body></html>`;
  const w = window.open(URL.createObjectURL(new Blob([html], { type: "text/html" })), "_blank");
  if (!w) offerFile(`${title.replace(/\s+/g, "-").toLowerCase()}.html`, new Blob([html], { type: "text/html" }), "text/html");
}
