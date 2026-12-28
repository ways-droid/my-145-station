"use strict";
/* ======================= Traduction FR → EN =======================
   L'application est écrite en français. En anglais, chaque texte affiché est traduit au moment où il
   apparaît (dictionnaire + règles pour les textes qui contiennent des nombres ou des dates).
   Les données saisies (noms de clients, descriptions…) ne sont jamais traduites. */
const I18N_RULES = [], I18N_LATE = [];   // [regex, remplacement] ; les règles génériques passent en dernier
const rule = (re, rep, late) => (late ? I18N_LATE : I18N_RULES).push([re, rep]);
const EN = {};           // rempli par i18n-en.js
const I18N_MISS = new Set();

function trSeg(t) {
  if (EN[t] != null) return EN[t];
  const t2 = t.replace(/\s+/g, " ");
  if (EN[t2] != null) return EN[t2];
  for (const list of [I18N_RULES, I18N_LATE]) for (const [re, rep] of list) {
    if (re.test(t2)) {
      /* les morceaux repris tels quels ($1, $2…) sont traduits eux aussi : « Reprendre » dans « $1 shift $2 on behalf of $3 » */
      const r = typeof rep === "string" ? t2.replace(re, (...a) => rep.replace(/\$(\d)/g, (_, k) => { const g = a[+k] ?? ""; const x = /[A-Za-zÀ-ÿ]{3}/.test(g) && g.length < t2.length ? trCore(g.trim()) : null; return x != null ? g.replace(g.trim(), x) : g; })) : t2.replace(re, rep);
      if (r !== t2) return r; }
  }
  return null;
}
/* traduit une phrase ; null si inconnue */
function trCore(core) {
  const exact = EN[core] ?? EN[core.replace(/\s+/g, " ")]; if (exact != null) return exact;
  if (core.includes(" · ")) {
    let hit = false;
    const parts = core.split(" · ").map(p => { const x = trCore(p); if (x != null && x !== p) hit = true; return x ?? p; });
    if (hit) return parts.join(" · ");
  }
  const r = trSeg(core); if (r != null) return r;
  /* message fait de plusieurs phrases (ex. un message système composé) : traduit phrase par phrase */
  const ss = core.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ý«])/);
  if (ss.length > 1) { let hit = false; const out = ss.map(p => { const x = trCore(p); if (x != null && x !== p) hit = true; return x ?? p; }); if (hit) return out.join(" "); }
  return null;
}
function tr(s, lang = LANG) {
  if (lang !== "en" || s == null) return s;
  s = String(s);
  const m = s.match(/^(\s*(?:[·○✔✍★•⚠✦▸▾] )?)([\s\S]*?)((?: ·)?\s*)$/), core = m[2];
  if (!core || !/[A-Za-zÀ-ÿ]/.test(core)) return s;
  const r = trCore(core);
  if (r == null) { if (window.__i18nAll || /[éèêàùçôîû]|\b(le|la|les|des|du|une?|et|est|pour|dans|sur|au|aux)\b/i.test(core)) I18N_MISS.add(core); return s; }
  return m[1] + r + m[3];
}
/* --- application au DOM --- */
const NO_TR = "script,style,textarea,input,.plate,.fleetno,[data-noi18n],.ogm,.ai-txt,.ai-topic";   // .ai-txt : messages de la conversation avec Huginn (dans la langue de la personne)
/* Données aviation toujours en anglais (règle de l'utilisateur, 2026-11-22) : les écrans aviation (body.avi-route) et les blocs .avi
   sont traduits en anglais même quand l'interface est en français. */
const AVI_ROUTES = new Set(["avions", "shift", "mur", "fids", "charge", "pieces", "reception", "stock", "etalonnage", "expirations", "rapport"]);
const enHere = n => { if (UI_LANG === "en") return true; const e = n && (n.nodeType === 1 ? n : n.parentElement); return !!e && (!!e.closest(".avi") || document.body.classList.contains("avi-route") && !!e.closest("#main, #modal-root, .toasts")); };
function trNode(n) {
  if (!enHere(n)) return;
  if (n.nodeType === 3) {
    const p = n.parentElement; if (!p || p.closest(NO_TR)) return;
    const t = tr(n.data, "en"); if (t !== n.data) n.data = t;
    return;
  }
  if (n.nodeType !== 1) return;
  if (n.matches && n.matches(NO_TR) && n.tagName !== "INPUT" && n.tagName !== "TEXTAREA") return;
  for (const a of ["placeholder", "title", "aria-label"]) if (n.hasAttribute && n.hasAttribute(a)) { const v = n.getAttribute(a), t = tr(v, "en"); if (t !== v) n.setAttribute(a, t); }
  if (n.tagName === "INPUT" && (n.type === "button" || n.type === "submit")) { const t = tr(n.value, "en"); if (t !== n.value) n.value = t; }
  const w = document.createTreeWalker(n, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let c = w.nextNode();
  while (c) {
    if (c.nodeType === 3) trNode(c);
    else for (const a of ["placeholder", "title", "aria-label"]) if (c.hasAttribute(a)) { const v = c.getAttribute(a), t = tr(v, "en"); if (t !== v) c.setAttribute(a, t); }
    c = w.nextNode();
  }
}
const i18nObserver = new MutationObserver(muts => {
  if (UI_LANG !== "en" && !document.body.classList.contains("avi-route") && !document.querySelector(".avi")) return;
  for (const m of muts) {
    if (m.type === "characterData") trNode(m.target);
    else for (const n of m.addedNodes) trNode(n);
  }
});
i18nObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true });

/* exécute fn dans une autre langue (PDF ou e-mail dans la langue du client) */
async function withLang(lang, fn) {
  const prev = LANG; LANG = lang === "en" ? "en" : "fr";
  try { return await fn(); } finally { LANG = prev; }
}
function setUiLang(l) {
  UI_LANG = LANG = l === "en" ? "en" : "fr";
  try { localStorage.setItem("st-lang", UI_LANG); } catch { }
  document.documentElement.lang = UI_LANG;
  closeModal(); staticDone = null; render(true);
}
document.documentElement.lang = UI_LANG;
