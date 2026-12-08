"use strict";
/* ======================= STANDARD JOBS =======================
   Daily, Transit, Pre-Departure… : tâches pré-définies du Tech Log, réglées par le Station Lead ou le bureau.
   settings/company.jobTypes = [{ id, name, hours, incl, price, currency, prices: [{ clientId, acType, price }] }]
   hours = heures standard (pas de MHRS dans le shift), incl = heures de defect rectification comprises (déduites dans la Charge Sheet),
   price = prix fixe par défaut, prices = prix d'un client (et, si indiqué, d'un type d'avion), qui priment.
   clientId / acType / regs = portée (vide = tous) : « Daily BE 747 » ne s'offre qu'aux avions concernés, avec les termes de son contrat. */
const canJobs = () => !readOnly && (isOffice() || meStaff()?.function === "lead");
/* prix fixe d'une tâche standard pour un client et un type d'avion : client + type, puis client, puis prix par défaut */
function jobPrice(j, clientId, acType) {
  const ps = (j.prices || []).filter(p => p.clientId === clientId), d = x => String(x || "").replace(/\D/g, "");
  const hit = (acType && ps.find(p => p.acType && d(p.acType) === d(acType))) || ps.find(p => !p.acType);
  return hit ? { price: +hit.price || 0, own: true } : { price: +j.price || 0, own: false };
}

VIEWS.jobs = {
  render() {
    const js = jobTypes(), ed = canJobs(), cur = x => `${fmtN.format(+x.price || 0)} ${esc(x.currency || "EUR")}`;
    return head("Standard jobs", "Daily, Transit, Pre-Departure… : standard hours and fixed prices. In the shift they show in blue, with technicians but no MHRS.",
      ed ? `<button class="btn primary" data-a="job-form">Add a standard job</button>` : "") +
      `<div class="panel"><div class="tablewrap"><table><thead><tr><th>Standard job</th><th>Applies to</th><th class="r">Theoretical hours</th><th class="r">Defect rectification included</th><th class="r">Default price</th><th>Customer prices</th>${ed ? "<th></th>" : ""}</tr></thead><tbody>
      ${js.map(j => `<tr class="${ed ? "click" : ""}" ${ed ? `data-a="job-form" data-id="${esc(j.id)}"` : ""}><td><span class="chip sm job-chip">${esc(j.name)}</span>${j.kind === "fs" ? ` <span class="chip sm fs-chip">Flying Spanner</span>` : ""}</td><td class="small">${jobScoped(j) ? [j.clientId ? `<b>${esc(chCode(client(j.clientId)) || client(j.clientId)?.name || "?")}</b>` : "", esc(j.acType || ""), esc(jobRegs(j).join(", "))].filter(Boolean).join(" · ") : `<span class="muted">All aircraft</span>`}</td>
        <td class="r num">${numH(j.hours) ? fmtH(numH(j.hours)) + " h" : `<span class="txt-warn small">to fill in</span>`}</td><td class="r num">${numH(j.incl) ? fmtH(numH(j.incl)) + " h" : "—"}</td>
        <td class="r num">${+j.price ? cur(j) : `<span class="txt-warn small">to fill in</span>`}</td>
        <td class="small">${(j.prices || []).map(p => `<b>${esc(chCode(client(p.clientId)) || "?")}</b>${p.acType ? " " + esc(p.acType) : ""} ${fmtN.format(+p.price || 0)}`).join(" · ") || "—"}</td>${ed ? `<td class="r"><button type="button" class="btn sm" data-a="job-form" data-dup="${esc(j.id)}" title="Copy this standard job, then change only what differs">⧉ Duplicate</button></td>` : ""}</tr>`).join("")}
      </tbody></table>${js.length ? "" : `<div class="empty">No standard job yet.</div>`}</div></div>
      <div class="hint" style="margin-top:12px">Charge Sheet: each standard job of an aircraft gives one fixed-price line. The defect rectification hours of that aircraft are billed in Tech Assist, minus the hours included in its standard jobs.</div>`;
  }
};
ACTIONS["job-form"] = el => {
  if (!canJobs()) return;
  const all = jobTypes().map(x => Object.assign({}, x, { prices: (x.prices || []).map(p => Object.assign({}, p)) }));
  /* dupliquer : même contenu, nouveau nom, enregistré comme une nouvelle tâche */
  const src = el.dataset.dup && all.find(x => x.id === el.dataset.dup);
  if (src) { let n = src.name + " (copy)", k = 2; while (all.some(x => x.name.toLowerCase() === n.toLowerCase())) n = `${src.name} (copy ${k++})`;
    el = { dataset: {} }; var dup = Object.assign({}, src, { id: "", name: n, prices: (src.prices || []).map(p => Object.assign({}, p)) }); }
  const j = dup || all.find(x => x.id === el.dataset.id) || { name: "", hours: "", incl: "", price: "", currency: (all[0] || {}).currency || "EUR", prices: [] };
  const cls = S.clients.slice().sort(byName);
  const m = modal(`${mHead(j.id ? "Standard job" : "New standard job")}<form><div class="body"><div class="fields">
    ${field("jb-name", "Name (button in the shift)", j.name, { autofocus: true, ph: "e.g. Daily Inspection" })}${field("jb-kind", "Kind", j.kind || "", { type: "select", options: [["", "Tech Log task (Daily, Transit…)"], ["fs", "Flying Spanner Day (price per full day, same for Operated / Covered, FS T days included)"]] })}
    ${field("jb-hours", "Theoretical labour hours (information)", j.hours, { cls: "mono", ph: "e.g. 1.5" })}${field("jb-incl", "Defect rectification hours included", j.incl, { cls: "mono", ph: "e.g. 1" })}
    ${field("jb-client", "Customer (empty = all)", j.clientId || "", { type: "select", options: [["", "All customers"], ...cls.map(c => [c.id, chCode(c) ? chCode(c) + " · " + c.name : c.name])] })}
    ${field("jb-actype", "Aircraft type (empty = all)", j.acType || "", { ph: "e.g. B747" })}${field("jb-regs", "Registrations only (empty = all)", j.regs || "", { cls: "mono", ph: "e.g. OO-ACE, OO-ACF" })}
    <div class="wide hint">An aircraft with its own standard jobs (customer, type or registration) is only offered those in the shift; the others are offered the general ones.</div>
    ${field("jb-price", "Default fixed price", j.price, { cls: "mono", ph: "e.g. 350" })}${field("jb-cur", "Currency", j.currency || "EUR", { type: "currency" })}</div>
    <div class="f wide"><span>Customer prices (override the default; aircraft type optional)</span><div id="jb-prices" class="stack"></div>
      <div><button type="button" class="btn sm" data-jbadd>+ Customer price</button></div></div><div class="err" id="jb-err"></div></div>
    <footer>${j.id ? `<div class="left"><button type="button" class="btn danger" data-jbdel>Remove</button> <button type="button" class="btn" data-jbdup>⧉ Duplicate</button></div>` : ""}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></footer></form>`);
  const box = m.querySelector("#jb-prices");
  const draw = () => { box.innerHTML = j.prices.map((p, i) => `<div class="row-g wrap" data-pi="${i}"><select data-pk="clientId"><option value="">Customer…</option>${cls.map(c => `<option value="${c.id}" ${c.id === p.clientId ? "selected" : ""}>${esc(chCode(c) ? chCode(c) + " · " + c.name : c.name)}</option>`).join("")}</select>
    <input data-pk="acType" value="${esc(p.acType || "")}" placeholder="Aircraft type (all)" style="width:150px"><input data-pk="price" class="mono" value="${esc(p.price ?? "")}" placeholder="Price" inputmode="decimal" style="width:110px">
    <button type="button" class="x" data-pdel="${i}" aria-label="Remove">×</button></div>`).join(""); };
  draw();
  box.addEventListener("input", e => { const r = e.target.closest("[data-pi]"); if (r && e.target.dataset.pk) j.prices[+r.dataset.pi][e.target.dataset.pk] = e.target.value; });
  box.addEventListener("change", e => { const r = e.target.closest("[data-pi]"); if (r && e.target.dataset.pk) j.prices[+r.dataset.pi][e.target.dataset.pk] = e.target.value; });
  m.addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return;
    if (b.hasAttribute("data-jbadd")) { j.prices.push({ clientId: "", acType: "", price: "" }); draw(); }
    else if (b.dataset.pdel != null) { j.prices.splice(+b.dataset.pdel, 1); draw(); }
    else if (b.hasAttribute("data-jbdup")) { closeModal(); ACTIONS["job-form"]({ dataset: { dup: j.id } }); }
    else if (b.hasAttribute("data-jbdel")) confirmBox(`Remove the standard job <b>${esc(j.name)}</b>? Lines already entered in shifts keep their text.`, async () => { await saveSettings({ jobTypes: all.filter(x => x.id !== j.id) }); closeModal(); render(true); }, "Remove"); });
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault();
    const name = val("jb-name").trim(), num = x => String(x || "").trim().replace(",", ".");
    if (!name) { m.querySelector("#jb-err").textContent = "Give the standard job a name."; return; }
    if (all.some(x => x.id !== j.id && x.name.toLowerCase() === name.toLowerCase())) { m.querySelector("#jb-err").textContent = "A standard job already has this name."; return; }
    const bad = [val("jb-hours"), val("jb-incl"), val("jb-price"), ...j.prices.map(p => p.price)].find(x => String(x || "").trim() && isNaN(+num(x)));
    if (bad != null) { m.querySelector("#jb-err").textContent = `"${bad}" is not a number.`; return; }
    let id = j.id || jobSlug(name); while (!j.id && all.some(x => x.id === id)) id += "x";
    const next = { id, name, kind: val("jb-kind"), clientId: val("jb-client"), acType: val("jb-actype").trim(), regs: jobRegs({ regs: val("jb-regs") }).join(", "), hours: num(val("jb-hours")), incl: num(val("jb-incl")), price: num(val("jb-price")), currency: (val("jb-cur").trim() || "EUR").toUpperCase(),
      prices: j.prices.filter(p => p.clientId && String(p.price).trim()).map(p => ({ clientId: p.clientId, acType: String(p.acType || "").trim(), price: num(p.price) })) };
    const list = j.id ? all.map(x => x.id === j.id ? next : x) : [...all, next];
    await saveSettings({ jobTypes: list }); closeModal(); render(true); toast("Standard job saved");
  };
};
