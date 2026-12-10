"use strict";
/* ======================= WhatsApp (Paramètres) =======================
   Numéro de la station dédié à l'équipe, relié à l'API Cloud de Meta (API seule) : l'outil et Huginn le surveillent.
   Voir api/whatsapp.php. Identifiants saisis ici, gardés sur le serveur, jamais renvoyés. */
let WA = null, waStarted = false;
function waStart() {   // filet de sécurité : messages reçus mais pas encore traités (normalement traités dès réception)
  if (!SERVER || waStarted) return; waStarted = true;
  setInterval(() => { if (SERVER && API && ME && isOffice() && !SBX && document.visibilityState === "visible") API.call("POST", "whatsapp/tick", {}).catch(() => {}); }, 120000);
}
function waCardShell() {
  if (!SERVER || !isAdmin()) return "";
  return `<div class="panel" style="max-width:820px;margin-bottom:16px"><div class="pad stack"><h3 class="np">Team WhatsApp</h3><div id="wa-box"><div class="muted">Loading…</div></div></div></div>`;
}
const waFmtNum = n => n ? "+" + String(n).replace(/^(\d{2})(\d{3})(\d{2})(\d{2})(\d{2})$/, "$1 $2 $3 $4 $5") : "";
async function loadWa() {
  const box = document.getElementById("wa-box"); if (!box) return;
  try { WA = await API.call("GET", "whatsapp/status"); } catch (e) { box.innerHTML = `<div class="err">${esc(tr(e.message))}</div>`; return; }
  const s = WA, copy = (v, label) => `<div class="row-g"><code class="mono small" style="user-select:all;word-break:break-all">${esc(v || "")}</code><button class="btn sm" data-a="wa-copy" data-v="${esc(v || "")}">${esc(label || "Copy")}</button></div>`;
  const steps = `<ol class="small stack-s" style="margin:0;padding-left:18px">
      <li>On <b>developers.facebook.com</b> → My Apps → <b>Create app</b>, use case "Connect with customers through WhatsApp", linked to the organisation's Meta Business portfolio.</li>
      <li>WhatsApp → <b>API Setup</b> → <b>Add phone number</b>: the dedicated SIM's number (never used on WhatsApp), display name of the organisation, code received by SMS (put the SIM in a phone for the verification).</li>
      <li>Note the <b>Phone number ID</b> and the <b>WhatsApp Business Account ID</b> (in the app: WhatsApp → Configuration de la production / Production setup, the "Messaging Account ID" shown above the number; not the asset ID in the Business settings URL).</li>
      <li>Business settings → <b>System users</b> → add a system user (Admin or Employee), assign it the app and the WhatsApp account with full control, then <b>Generate token</b>: permissions <span class="mono">whatsapp_business_messaging</span> and <span class="mono">whatsapp_business_management</span>, expiry "Never".</li>
      <li>App settings → Basic → <b>App secret</b> ("Show").</li>
      <li>Enter these 4 items here, then "Test the connection" and "Register the number".</li>
      <li>WhatsApp → <b>Configuration</b> → Webhook: Callback URL ${copy(s.webhook)} Verify token ${copy(s.verify)} then "Verify and save" and subscribe the <b>messages</b> field.</li>
      <li>Add a payment method to the WhatsApp account (beyond the free messages) and publish the app (<b>Live</b> mode).</li></ol>`;
  if (!s.configured) {
    box.innerHTML = `<div class="stack-s"><div>A station WhatsApp number for the team only: colleagues write to Huginn like to a colleague — questions, photos, documents. Huginn answers with the person's rights, and the conversation is the same as in their Huginn panel.</div>
      ${steps}${s.error ? `<div class="banner warn">${esc(s.error)}</div>` : ""}<div><button class="btn primary" data-a="wa-form">Enter the Meta credentials</button></div></div>`;
    return;
  }
  const n = s.number || {};
  const people = [...(s.users || []).map(u => ({ kind: "user", ref: u.id, name: u.name, sub: ROLE_LBL[u.role] || u.role }))];
  const pl = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;
  box.innerHTML = `<div class="stack">
    <dl class="kv"><dt>Number</dt><dd>${n.display ? `<b>${esc(n.display)}</b>${n.name ? " · " + esc(n.name) : ""}${n.quality ? ` · quality <span class="chip ${n.quality === "GREEN" ? "good" : n.quality === "RED" ? "bad" : "warn"}">${esc(n.quality)}</span>` : ""}` : `<span class="muted">not tested yet</span>`}</dd>
      <dt>API registration</dt><dd>${s.registered ? `<span class="chip good">registered</span> <span class="muted small">(PIN kept on the server)</span>` : `<span class="chip warn">to do</span>`}</dd>
      <dt>Token</dt><dd class="mono small">${esc(s.tokenHint || "—")} · version ${esc(s.ver)}</dd>
      <dt>This month</dt><dd>${pl(s.stats.in, "message")} received · ${s.stats.out} sent${s.lastIn ? ` · last received ${esc(fmtDT(new Date(s.lastIn).toISOString()))}` : ""}${s.queue ? ` · <b>${s.queue} waiting</b>` : ""}</dd>
      <dt>Receiving</dt><dd>${s.sub === "ok" ? `<span class="chip good">app subscribed to the account</span>` : s.sub ? `<span class="chip bad">subscription failed</span> <span class="small">${esc(s.sub)}</span>` : `<span class="chip warn">subscription not checked</span> <span class="muted small">click "Test the connection"</span>`}<div class="small muted">${s.lastHook ? `Last call from Meta: ${esc(fmtDT(new Date(s.lastHook).toISOString()))}` : "Meta has never called the webhook address yet"}</div></dd>
      <dt>Webhook</dt><dd>${copy(s.webhook)}<div class="small muted">Verify token</div>${copy(s.verify)}</dd></dl>
    ${s.error ? `<div class="banner warn"><b>Last error:</b> ${esc(s.error)}</div>` : ""}
    <div class="row-g wrap"><button class="btn" data-a="wa-test">Test the connection</button>${s.registered ? "" : `<button class="btn primary" data-a="wa-register">Register the number</button>`}<button class="btn" data-a="wa-send-test">Send a test message</button><button class="btn" data-a="wa-form">Edit credentials</button><button class="btn danger" data-a="wa-off">Disconnect</button></div>
    <details><summary class="small">Meta procedure (reminder)</summary>${steps}</details>

    <h4 class="np" style="margin-top:6px">Who can write to Huginn</h4>
    <div class="small muted"><b>Everyone in Staff</b> can write to Huginn from the phone number in their Staff record: Huginn answers with the rights of their user account (same e-mail), or with field rights if they have no account. Someone who left the station is ignored. Below: extra numbers only (e.g. a second phone), linked to a user account.</div>
    <div id="wa-contacts" class="stack-s">${(s.contacts || []).map((c, i) => waContactRow(c, people, i)).join("")}</div>
    <div class="row-g"><button class="btn sm" data-a="wa-c-add">Add an extra number</button><button class="btn sm primary" data-a="wa-c-save">Save the list</button></div>

    <h4 class="np" style="margin-top:6px">Messages to the team (via Huginn)</h4>
    <div class="small">You can ask Huginn to send a WhatsApp message to a team member ("tell Marc that…"); it shows the text and waits for a "yes" before sending. WhatsApp only accepts free text if the person wrote to the station number in the last 24 hours; otherwise a Meta-approved message template is needed.</div>
    ${(() => { const t = s.tpl || {}, st = t.status || ""; const chip = st === "APPROVED" ? `<span class="chip good">approved</span>` : st === "PENDING" ? `<span class="chip warn">under review at Meta</span>` : st === "REJECTED" ? `<span class="chip bad">rejected${t.error ? ": " + esc(t.error) : ""}</span>` : st ? `<span class="chip">${esc(st)}</span>` : `<span class="chip">not created yet</span>`;
      return `<div class="small">Template "<span class="mono">${esc(t.name || "team_message")}</span>" (${esc(t.lang || "en")}): ${chip}</div><pre class="small" style="white-space:pre-wrap;margin:0;padding:8px 10px;background:var(--bg);border-radius:8px">${esc(s.tplBody || "")}</pre>
      <div class="row-g">${st === "APPROVED" ? "" : `<button class="btn sm primary" data-a="wa-tpl" data-create="1">Create the template at Meta</button>`}<button class="btn sm" data-a="wa-tpl">Check status</button></div>${t.error && st !== "REJECTED" ? `<div class="small txt-bad">${esc(t.error)}</div>` : ""}`; })()}

    <h4 class="np" style="margin-top:6px">Voice messages</h4>
    ${(() => { const v = s.voice || {}; return `<div class="small">Team members can send Huginn a WhatsApp <b>voice message</b> in any language: it is turned into text (OpenAI speech-to-text, model <span class="mono">${esc(v.model || "")}</span>), Huginn shows what it understood and answers. Optionally Huginn also answers with a voice message.</div>
      <dl class="kv"><dt>OpenAI key</dt><dd>${v.keyHint ? `<span class="chip good">set</span> <span class="mono small">${esc(v.keyHint)}</span>` : `<span class="chip warn">not set</span> <span class="muted small">voice messages get a "please type" reply</span>`}${v.count ? ` · <span class="small">${v.count} voice message${v.count === 1 ? "" : "s"} this month</span>` : ""}</dd></dl>
      <label class="chk line"><input type="checkbox" id="wa-vr" ${v.reply ? "checked" : ""} ${v.keyHint ? "" : "disabled"}> Also answer voice messages with a voice message (written answer always sent)</label>
      <div class="row-g"><span class="small">Huginn's voice</span><select class="fsel" id="wa-vn">${(v.voices || []).map(x => `<option ${x === v.voiceName ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>
        <button class="btn sm" data-a="wa-v-save">Save</button><button class="btn sm ${v.keyHint ? "" : "primary"}" data-a="wa-v-key">${v.keyHint ? "Change the key" : "Enter the OpenAI key"}</button>${v.keyHint ? `<button class="linkbtn small" data-a="wa-v-rm">Remove the key</button>` : ""}</div>`; })()}

    <h4 class="np" style="margin-top:6px">Unknown numbers</h4>
    <label class="chk line"><input type="checkbox" id="wa-ur" ${s.unknownReply ? "checked" : ""}> Reply to them automatically (once a week per number)</label>
    <textarea id="wa-ut" rows="2" class="wide">${esc(s.unknownTxt || "")}</textarea>
    <div><button class="btn sm" data-a="wa-u-save">Save</button></div>
    ${(s.unknown || []).length ? `<details><summary class="small">${pl(s.unknown.length, "message")} from unknown numbers</summary><div class="stack-s" style="margin-top:6px">${s.unknown.slice(0, 40).map(u => `<div class="small"><span class="num muted">${esc(fmtDT(u.at))}</span> · <b>${esc(waFmtNum(u.num))}</b>${u.name ? " (" + esc(u.name) + ")" : ""} · ${esc(u.text || "[" + u.type + "]")}</div>`).join("")}</div></details>` : `<div class="small muted">No message from an unknown number.</div>`}
  </div>`;
  box._people = people;
}
function waContactRow(c, people, i) {
  return `<div class="row-g wa-c" data-i="${i}"><input class="fsel mono" style="width:170px" placeholder="+972 50 123 4567" value="${esc(c.num ? waFmtNum(c.num) : "")}" data-f="num">
    <select class="fsel" data-f="who"><option value="">— person —</option>${people.map(p => `<option value="${p.kind}:${esc(p.ref)}" ${c.kind === p.kind && c.ref === p.ref ? "selected" : ""}>${esc(p.name)} · ${esc(tr(p.sub))}</option>`).join("")}</select>
    <button class="linkbtn small" data-a="wa-c-rm" aria-label="Remove">Remove</button></div>`;
}
ACTIONS["wa-copy"] = async el => toast(await copyText(el.dataset.v) ? "Copied" : "Select the text and copy it");
ACTIONS["wa-c-add"] = () => { const box = document.getElementById("wa-box"), list = document.getElementById("wa-contacts"); list.insertAdjacentHTML("beforeend", waContactRow({}, box._people || [], list.children.length)); };
ACTIONS["wa-c-rm"] = el => el.closest(".wa-c").remove();
ACTIONS["wa-c-save"] = async () => {
  const box = document.getElementById("wa-box"), rows = [...document.querySelectorAll("#wa-contacts .wa-c")];
  const contacts = rows.map(r => { const who = r.querySelector("[data-f=who]").value, [kind, ...ref] = who.split(":"); const p = (box._people || []).find(x => x.kind === kind && x.ref === ref.join(":"));
    return { num: r.querySelector("[data-f=num]").value, kind, ref: ref.join(":"), name: p ? p.name : "" }; }).filter(c => c.num.trim() && c.kind);
  try { await API.call("POST", "whatsapp/contacts", { contacts }); toast("Team numbers saved"); loadWa(); }
  catch (e) { toast(tr(e.message)); }
};
ACTIONS["wa-tpl"] = async el => {
  try { await API.call("POST", "whatsapp/template", el.dataset.create ? { create: 1 } : {}); toast(el.dataset.create ? "Template sent to Meta for approval" : "Status updated"); loadWa(); }
  catch (e) { toast(tr(e.message)); }
};
ACTIONS["wa-u-save"] = async () => {
  try { await API.call("POST", "whatsapp/config", { unknownReply: document.getElementById("wa-ur").checked, unknownTxt: document.getElementById("wa-ut").value }); toast("Saved"); loadWa(); }
  catch (e) { toast(tr(e.message)); }
};
ACTIONS["wa-form"] = () => {
  const s = WA || {};
  const m = modal(`${mHead("WhatsApp credentials (Meta)")}<form autocomplete="off"><div class="body stack-s"><div class="fields">
    ${field("wf-phone", "Phone number ID", s.phoneId || "", { cls: "mono", required: true })}${field("wf-waba", "WhatsApp Business Account ID (the \"Messaging Account ID\" shown above the number in the Meta app)", s.wabaId || "", { cls: "mono" })}
    ${field("wf-token", "Permanent token (system user)", "", { type: "password", required: !s.tokenHint, ph: s.tokenHint ? "unchanged (" + s.tokenHint + ")" : "" })}
    ${field("wf-secret", "App secret", "", { type: "password", required: !s.secretSet, ph: s.secretSet ? "unchanged" : "" })}
    ${field("wf-ver", "Graph API version", s.ver || "v23.0", { cls: "mono" })}
    ${field("wf-pin", "6-digit PIN (only if one was already set at Meta)", "", { type: "password", ph: s.registered ? "unchanged" : "leave empty: the tool picks one" })}</div>
    <div class="hint">Kept on the server only, never shown again.</div><div class="err" id="wf-err"></div></div>
    <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></footer></form>`);
  ["wf-token", "wf-secret", "wf-pin"].forEach(id => m.querySelector("#" + id).setAttribute("autocomplete", "new-password"));
  m.querySelector("form").onsubmit = async e => { e.preventDefault();
    try { await API.call("POST", "whatsapp/config", { phoneId: val("wf-phone"), wabaId: val("wf-waba"), token: m.querySelector("#wf-token").value.trim(), secret: m.querySelector("#wf-secret").value.trim(), ver: val("wf-ver").trim(), pin: m.querySelector("#wf-pin").value.replace(/\D/g, "") });
      closeModal(); await loadWa(); if (WA && WA.configured) ACTIONS["wa-test"](); }
    catch (x) { m.querySelector("#wf-err").textContent = tr(x.message); } };
};
ACTIONS["wa-test"] = async () => { try { await API.call("POST", "whatsapp/test", {}); toast("WhatsApp connection OK"); } catch (e) { toast(tr(e.message)); } loadWa(); };
ACTIONS["wa-register"] = () => confirmBox("Register the number on the WhatsApp API? The tool picks a 6-digit PIN (two-step verification) and keeps it on the server. This number can then no longer be used in the WhatsApp app.", async () => {
  try { await API.call("POST", "whatsapp/register", {}); toast("Number registered: Huginn can receive messages"); } catch (e) { toast(tr(e.message)); } loadWa(); }, "Register");
ACTIONS["wa-send-test"] = () => {
  const m = modal(`${mHead("Test message")}<form><div class="body stack-s">${field("wt-to", "WhatsApp number", "", { required: true, ph: "+32 470 12 34 56", autofocus: true })}
    <div class="hint">The person must have written to this number in the last 24 h (WhatsApp rule for free-text messages): first send it "test" from your phone.</div><div class="err" id="wt-err"></div></div>
    <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Send</button></footer></form>`, "sm");
  m.querySelector("form").onsubmit = async e => { e.preventDefault();
    try { await API.call("POST", "whatsapp/send-test", { to: val("wt-to") }); closeModal(); toast("Test message sent"); } catch (x) { m.querySelector("#wt-err").textContent = tr(x.message); } };
};
ACTIONS["wa-off"] = () => confirmBox("Disconnect WhatsApp? Huginn will no longer receive messages. Nothing is deleted at Meta.", async () => { await API.call("POST", "whatsapp/config", { disconnect: true }); loadWa(); }, "Disconnect");

ACTIONS["wa-v-save"] = async () => {
  try { await API.call("POST", "whatsapp/config", { voiceReply: document.getElementById("wa-vr").checked, voiceName: document.getElementById("wa-vn").value }); toast("Saved"); loadWa(); }
  catch (e) { toast(tr(e.message)); }
};
ACTIONS["wa-v-rm"] = () => confirmBox("Remove the OpenAI key? Voice messages will no longer be understood.", async () => { await API.call("POST", "whatsapp/config", { voiceKeyRemove: true }); loadWa(); }, "Remove");
ACTIONS["wa-v-key"] = () => {
  const m = modal(`${mHead("OpenAI key (voice messages)")}<form autocomplete="off"><div class="body stack-s">
    <div class="small">On <b>platform.openai.com</b> → API keys → <b>Create new secret key</b> (a project key restricted to "Audio" is enough), and add some credit under Billing. A one-minute voice message costs well under 1 cent.</div>
    ${field("wv-key", "Secret key (sk-…)", "", { type: "password", required: true, autofocus: true })}
    <div class="hint">Kept on the server only, never shown again.</div><div class="err" id="wv-err"></div></div>
    <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></footer></form>`, "sm");
  m.querySelector("#wv-key").setAttribute("autocomplete", "new-password");
  m.querySelector("form").onsubmit = async e => { e.preventDefault();
    try { await API.call("POST", "whatsapp/config", { voiceKey: m.querySelector("#wv-key").value.trim() }); closeModal(); toast("OpenAI key saved"); loadWa(); }
    catch (x) { m.querySelector("#wv-err").textContent = tr(x.message); } };
};
