"use strict";
/* ======================= DIGITAL SIGNATURE (shared by the whole tool) =======================
   signBox({ coll, id, slot, title, statement, summary(doc) → html, onDone(doc) }) : shows the record as saved on the server,
   asks for the 6-digit code of the authenticator app and signs (api/sign.php). The server refuses the signature
   if the record changed since it was shown, and keeps a fingerprint of the record and of its files.
   signLine(s) : one line for a signature · signCheck(coll, id, box) : asks the server whether the signatures are still valid. */
const signLine = s => `<b>${esc(s.name || "")}</b>${s.fn ? ` · ${esc(tr(STAFF_FN[s.fn] || s.fn))}` : ""} · ${fmtDT(s.at)}`;
const signFetch = async (coll, id) => (await API.call("GET", `docs/${coll}/${encodeURIComponent(id)}`)).data;
async function signBox(o) {
  if (!API) { toast("Signing needs the server version of the tool."); return; }
  if (!meStaff()) { toast("Your account is not linked to a Staff record (same e-mail): you cannot sign."); return; }
  let doc, tfa;
  try { [doc, tfa] = await Promise.all([signFetch(o.coll, o.id), API.call("GET", "auth/tfa")]); }
  catch (x) { toast(tr(x.message) || "Signing needs a connection to the server."); return; }
  if (!tfa.on) {
    modal(`${mHead("Digital signature")}<div class="body stack-s"><div>You sign with the 6-digit code of an authenticator app. Two-factor authentication is not active on your account yet.</div></div>
      <footer><button class="btn" data-close>Cancel</button><button class="btn primary" data-a="tfa-enable">Set it up now</button></footer>`, "sm");
    return;
  }
  const m = modal(`${mHead(o.title || "Digital signature")}<form><div class="body stack-s">${o.summary ? o.summary(doc) : ""}
    <div class="sign-st">${esc(o.statement)}</div>
    <div>Signing as <b>${esc(meStaff().name)}</b></div>
    <label class="f">6-digit code from your authenticator app *<input id="sg-code" class="mono sign-code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required autofocus></label>
    <div class="hint">Once signed, the record is locked. A code works only once: if you have just signed in with it, wait for the next one.</div>
    <div class="err" id="sg-err" role="alert"></div></div>
    <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Sign</button></footer></form>`, "sm");
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault(); const b = m.querySelector("footer .primary"), err = m.querySelector("#sg-err"); b.disabled = true; err.textContent = "";
    try {
      await API.call("POST", `sign/${o.coll}/${encodeURIComponent(o.id)}`, { slot: o.slot, code: val("sg-code"), seen: doc });
    } catch (x) { err.textContent = tr(x.message); b.disabled = false; const c = m.querySelector("#sg-code"); c.value = ""; c.focus(); return; }
    toast("Signed");
    try { await API.refresh(); } catch { }
    if (o.onDone) o.onDone(o.id);
  };
}
async function signCheck(coll, id, box) {
  if (!box) return; box.textContent = "Checking…";
  try {
    const l = Object.values((await API.call("GET", `sign/${coll}/${encodeURIComponent(id)}`)).signs || {});
    box.innerHTML = l.map(s => s.ok ? `<span class="chip good">✔ Signature valid, record unchanged</span>` : `<span class="chip bad">${esc(s.reason)}</span>`).join(" ") || "Not signed.";
  } catch (x) { box.textContent = tr(x.message); }
}
ACTIONS["sign-check"] = el => signCheck(el.dataset.coll, el.dataset.id, el.parentElement.querySelector(".sign-res"));
