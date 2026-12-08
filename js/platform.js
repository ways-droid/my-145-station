"use strict";
/* ======================= CONSOLE DE LA PLATEFORME =======================
   Visible seulement pour l'équipe de la plateforme (organisme de type « platform », ex. WAYS sur my-145-station.pro),
   avec la double authentification activée (ME.platform, calculé par le serveur : api/tenant.php).
   Organismes clients : création (code à 3 lettres, adresse, premier administrateur), modification, suspension.
   Portail commun (code à 3 lettres → adresse de l'organisme) : allumage et adresses. Texte écrit directement en anglais. */
let PLAT = null;   // { orgs, settings } chargé à l'ouverture
async function platLoad() {
  try {
    const [o, st] = await Promise.all([API.call("GET", "platform/orgs"), API.call("GET", "platform/settings")]);
    PLAT = { orgs: o.orgs || [], settings: st, current: o.current };
  } catch (e) { PLAT = { error: e.message || "Not available" }; }
  if (route() === "platform") render(true);
}
const platUrl = o => {
  const s = PLAT.settings || {};
  if (o.kind === "platform" && o.hosts.length) return "https://" + o.hosts[0] + "/";
  if (s.orgDomain) return "https://" + o.slug + "." + s.orgDomain + "/";
  return o.hosts.length ? "https://" + o.hosts[0] + "/" : "";
};

VIEWS.platform = { title: "Platform", render() {
  const H = t => head("Platform", "Client organisations and the common sign-in portal", t);
  if (!PLAT) { platLoad(); return H("") + `<div class="panel empty muted">Loading…</div>`; }
  if (PLAT.error) return H("") + `<div class="panel empty">${esc(PLAT.error)}</div>`;
  const s = PLAT.settings || {};
  const rows = PLAT.orgs.map(o => {
    const u = platUrl(o);
    return `<tr class="click" data-a="plat-org" data-id="${esc(o.slug)}">
      <td class="mono"><b>${esc(o.code || "—")}</b></td>
      <td><b>${esc(o.name)}</b>${o.kind === "platform" ? ` <span class="chip info">Platform team</span>` : ""}${o.main ? ` <span class="chip">Org #1</span>` : ""}<div class="small muted mono">${esc(o.slug)}</div></td>
      <td class="small">${u ? `<a href="${esc(u)}" target="_blank" rel="noopener" data-stop>${esc(u.replace(/^https:\/\//, "").replace(/\/$/, ""))} ↗</a>` : `<span class="muted">No address yet</span>`}</td>
      <td>${o.status === "active" ? `<span class="chip good">Active</span>` : `<span class="chip bad">Suspended</span>`}</td>
      <td class="small muted">${o.createdAt ? esc(fmtDate(new Date(o.createdAt).toISOString().slice(0, 10))) : ""}</td></tr>`;
  }).join("");
  return H(`<button class="btn" data-a="plat-portal">Portal settings</button><button class="btn primary" data-a="plat-org">New organisation</button>`)
    + `<div class="panel"><div class="small muted" style="padding:10px 14px">Common portal: ${s.portalEnabled ? `<span class="chip good">On</span> ${esc(s.portalHost || "no address")} → <span class="mono">&lt;org&gt;.${esc(s.orgDomain || "?")}</span>` : `<span class="chip">Off</span> each organisation signs in at its own address`}</div>
      <div class="tablewrap"><table><thead><tr><th>Code</th><th>Organisation</th><th>Address</th><th>Status</th><th>Created</th></tr></thead><tbody>${rows}</tbody></table>
      ${PLAT.orgs.length ? "" : `<div class="empty">No organisation yet.</div>`}</div></div>`;
} };

ACTIONS["plat-org"] = el => {
  const o = PLAT.orgs.find(x => x.slug === el.dataset.id) || null;
  const isNew = !o, own = o && o.slug === PLAT.current;
  const m = modal(`${mHead(isNew ? "New organisation" : esc(o.name))}<form><div class="body"><div class="fields">
    ${field("po-name", "Name", o ? o.name : "", { required: true, autofocus: true, ph: "E.g. Air Atlanta Technic" })}
    ${o && o.kind === "platform" ? "" : field("po-code", "3-letter code (typed on the portal)", o ? o.code || "" : "", { cls: "mono", ph: "E.g. AAT" })}
    ${isNew ? field("po-slug", "Short name for the address (letters and digits)", "", { cls: "mono", required: true, ph: "E.g. airatlanta → airatlanta." + ((PLAT.settings || {}).orgDomain || "my-145-station.com") }) : ""}
    ${field("po-hosts", "Other addresses (one per line, optional)", o ? o.hosts.join("\n") : "", { type: "textarea", wide: true, ph: "E.g. station.airatlanta.com" })}
    ${isNew ? field("po-an", "First administrator: full name", "", { ph: "Signs in first, then adds the team" }) + field("po-ae", "First administrator: e-mail", "", { type: "email" }) : ""}
    ${o && !own ? field("po-status", "Status", o.status, { type: "select", options: [["active", "Active"], ["suspended", "Suspended (nobody can sign in)"]] }) : ""}
    </div>${isNew ? `<div class="small muted">The organisation gets its own data, files, users and keys. It uses the same mailbox for sign-in codes as this console.</div>` : ""}<div class="err" id="po-err"></div></div>
    <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${isNew ? "Create" : "Save"}</button></footer></form>`, "lg");
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault();
    const err = m.querySelector("#po-err"); err.textContent = "";
    const hosts = (document.getElementById("po-hosts").value || "").split(/[\s,]+/).map(h => h.trim()).filter(Boolean);
    const body = { name: val("po-name"), hosts };
    if (document.getElementById("po-code")) body.code = val("po-code").toUpperCase();
    if (document.getElementById("po-status")) body.status = val("po-status");
    try {
      if (isNew) {
        Object.assign(body, { slug: val("po-slug").toLowerCase(), adminName: val("po-an"), adminEmail: val("po-ae") });
        const r = await API.call("POST", "platform/orgs", body);
        closeModal(); toast(r.url ? "Organisation created: " + r.url : "Organisation created");
      } else {
        await API.call("PATCH", "platform/orgs/" + encodeURIComponent(o.slug), body);
        closeModal(); toast("Saved");
      }
      PLAT = null; render(true);
    } catch (er) { err.textContent = er.message || "Not saved"; }
  };
};

ACTIONS["plat-portal"] = () => {
  const s = PLAT.settings || {};
  const m = modal(`${mHead("Common portal")}<form><div class="body">
    <div class="small muted">Users type their organisation's 3-letter code on the portal, then sign in at the organisation's own address. While the portal is off, nothing changes for anyone.</div>
    <div class="fields">
    ${field("pp-host", "Portal address", s.portalHost || "", { ph: "E.g. huginn.aero" })}
    ${field("pp-dom", "Domain of the organisation addresses", s.orgDomain || "", { ph: "E.g. my-145-station.com → challenge.my-145-station.com" })}
    </div><label class="chk"><input type="checkbox" id="pp-on" ${s.portalEnabled ? "checked" : ""}> Portal on</label><div class="err" id="pp-err"></div></div>
    <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></footer></form>`);
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault();
    const on = m.querySelector("#pp-on").checked, dom = val("pp-dom");
    if (on && !dom) { m.querySelector("#pp-err").textContent = "Enter the domain of the organisation addresses first."; return; }
    try { await API.call("PATCH", "platform/settings", { portalEnabled: on, portalHost: val("pp-host"), orgDomain: dom }); closeModal(); toast("Saved"); PLAT = null; render(true); }
    catch (er) { m.querySelector("#pp-err").textContent = er.message || "Not saved"; }
  };
};
