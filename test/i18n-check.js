"use strict";
/* The site is English only, but the code is written in French and translated on screen (js/i18n.js + js/i18n-en.js).
   This check finds French texts in the JS that have no English translation (they would show in French).
   Usage: node test/i18n-check.js   → exit 1 if a French text is untranslated. */
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const ctx = { window: {}, document: { documentElement: {}, body: { classList: { contains: () => false } }, querySelector: () => null }, MutationObserver: class { observe() {} }, NodeFilter: {}, localStorage: { getItem: () => null, setItem() {} }, console };
ctx.window = ctx; vm.createContext(ctx);
vm.runInContext("let UI_LANG='en', LANG='en';", ctx);
for (const f of ["js/i18n.js", "js/i18n-en.js"]) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
const tr = s => vm.runInContext("tr", ctx)(s, "en");
/* French: accented letter, or at least two common French words */
const FR_W = /\b(le|la|les|des|du|une?|et|est|pour|dans|sur|aux?|avec|pas|ou|ce|cette|qui|que|sont|vous|nous|votre|aucune?|avion|avions|heures?|jour|jours)\b/gi;
/* frequent French interface words without accents (a single one is enough) */
const FR_UI = /\b(onglet|personnaliser|disponibles?|panne|atelier|immobilisés?|cochez|copiez|copier|collez|jeton|abonnement|ajoutez|saisissez|cliquez|puis)\b/i;
const isFr = s => /[éèêàùçôîûœ]/i.test(s) || (s.match(FR_W) || []).length >= 2 || FR_UI.test(s);
/* strip comments (keeps strings) */
let TPLS = [];
function strings(src) {
  const out = []; let i = 0; const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") { while (i < n && src[i] !== "\n") i++; continue; }
    if (c === "/" && d === "*") { i = src.indexOf("*/", i + 2); if (i < 0) break; i += 2; continue; }
    if (c === "/" && /[(,=:[!&|?{};]\s*$/.test(src.slice(Math.max(0, i - 3), i))) {   // regex literal: skipped
      let j = i + 1, cls = false; while (j < n && src[j] !== "\n") { if (src[j] === "\\") { j += 2; continue; } if (src[j] === "[") cls = true; else if (src[j] === "]") cls = false; else if (src[j] === "/" && !cls) break; j++; }
      i = j + 1; continue; }
    if (c === '"' || c === "'") { let j = i + 1, s = ""; while (j < n && src[j] !== c && src[j] !== "\n") { if (src[j] === "\\") { s += src[j + 1]; j += 2; continue; } s += src[j++]; } out.push(s); i = j + 1; continue; }
    if (c === "`") { let j = i + 1, s = "", depth = 0, full = "";   // template: keep the literal parts, ${…} becomes a gap
      while (j < n) { if (src[j] === "\\") { s += src[j + 1]; full += src[j + 1]; j += 2; continue; } if (src[j] === "$" && src[j + 1] === "{") { out.push(s); s = ""; full += "X1"; depth = 1; j += 2; while (j < n && depth) { if (src[j] === "{") depth++; else if (src[j] === "}") depth--; j++; } continue; } if (src[j] === "`") break; s += src[j]; full += src[j++]; }
      out.push(s); if (full.includes("X1")) TPLS.push(full); i = j + 1; continue; }
    i++;
  }
  return out;
}
/* a piece of a longer sentence (text + value + text) is covered when it is part of a dictionary entry or a rule */
const norm = x => x.toLowerCase().replace(/\\/g, "").replace(/\s+/g, " ");
const KNOWN = norm(Object.keys(vm.runInContext("EN", ctx)).join("\n") + "\n" + vm.runInContext("[...I18N_RULES, ...I18N_LATE]", ctx).map(r => r[0].source).join("\n"));
const covered = t => /\s/.test(t) && KNOWN.includes(norm(t));   // a single word must translate on its own
const SKIP = new Set(["i18n.js", "i18n-en.js"]);
const miss = new Map();
for (const f of fs.readdirSync(path.join(root, "js")).filter(f => f.endsWith(".js") && !SKIP.has(f))) {
  /* a line ending with « // i18n-ok: reason » is French on purpose (e.g. an e-mail in a French customer's language) */
  const src = fs.readFileSync(path.join(root, "js", f), "utf8").split("\n").filter(l => !/\/\/ i18n-ok\b/.test(l)).join("\n");
  for (let s of strings(src)) {
    /* HTML fragments: check each text between tags */
    const parts = [];
    for (const m of s.matchAll(/(?:title|placeholder|aria-label)="([^"]*)"/g)) parts.push(m[1]);
    for (const t of s.replace(/[\w-]+="[^"]*"/g, "").split(/[<>]/)) if (!/="|^\s*[\w-]+=/.test(t)) parts.push(t);
    for (let t of parts) { t = t.replace(/&[a-z]+;/g, " ").replace(/^[\s"'»«:;,.()]+|[\s"'«»:(]+$/g, "").trim(); if (t.length < 3 || !isFr(t)) continue;
      if (!/\s/.test(t) && !FR_UI.test(t)) continue;   // a lone word (plural ending, key…) is usually part of a longer sentence translated by a rule
      if (tr(t) !== t || covered(t)) continue;
      const k = f + ": " + t; miss.set(k, (miss.get(k) || 0) + 1); }
  }
}
/* whole sentences built with ${…} (confirmations, toasts…): a translation of each piece is not enough, the sentence with its
   values must translate as a whole (else the screen shows "Reprendre shift … on behalf of …") */
for (const f of fs.readdirSync(path.join(root, "js")).filter(f => f.endsWith(".js") && !SKIP.has(f))) {
  TPLS = []; strings(fs.readFileSync(path.join(root, "js", f), "utf8").split("\n").filter(l => !/\/\/ i18n-ok\b/.test(l)).join("\n"));
  for (const full of TPLS) for (let t of full.replace(/[\w-]+="[^"]*"/g, "").split(/[<>]/)) {
    t = t.replace(/&[a-z]+;/g, " ").replace(/\s+/g, " ").trim(); if (!t.includes("X1") || t.length < 8) continue;
    const words = t.replace(/X1/g, " ").trim(); if (!isFr(words) || !/\s/.test(words)) continue;
    const done = tr(t); if (done !== t && !isFr(done.replace(/X1/g, " "))) continue;   // translated, and not only half
    /* every literal piece around the values translates on its own (the screen translates them one by one) */
    const pieces = t.split("X1").map(x => x.replace(/^[\s"'»«:;,.()·—–\-?!%/]+|[\s"'«»:(·—–\-?!/]+$/g, "").trim()).filter(x => x.length > 2 && isFr(x) || /[éèêàùç]/i.test(x));
    if (process.env.I18N_PIECES === "1" && pieces.every(x => tr(x) !== x || tr(x + " :") !== x + " :")) continue;
    miss.set(`${f}: sentence "${t.slice(0, 120)}"`, 1);
  }
}
/* API error messages (shown to the user): deny('…') and fail(code, '…') with a plain text */
for (const f of fs.readdirSync(path.join(root, "api")).filter(f => f.endsWith(".php"))) {
  const src = fs.readFileSync(path.join(root, "api", f), "utf8").split("\n").filter(l => !/\/\/ i18n-ok\b/.test(l)).join("\n");
  for (const m of src.matchAll(/\b(?:deny|fail)\(\s*(?:\d+\s*,\s*)?(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\$]|\\.)*)")\s*[),]/g)) {
    const t = (m[1] ?? m[2]).replace(/\\(['"\\])/g, "$1").trim();
    if (t.length < 3 || !isFr(t) || tr(t) !== t) continue;
    miss.set(f + ": " + t, 1);
  }
}
/* outgoing e-mails (sign-in code, security alerts, test mail): not translated on screen, so they must be written in English.
   Checks every string literal on a line that sends or builds a mail, and the body of the *_mail() helpers. */
for (const f of fs.readdirSync(path.join(root, "api")).filter(f => f.endsWith(".php"))) {
  const lines = fs.readFileSync(path.join(root, "api", f), "utf8").split("\n"); let inMail = false;
  lines.forEach((l, i) => {
    if (/^function \w*_mail\b/.test(l)) inMail = true; else if (/^function /.test(l) || /^}/.test(l)) inMail = inMail && !/^}/.test(l) && !/^function /.test(l);
    if (!inMail && !/\b(?:send_mail|sec_alert_admins)\(/.test(l) || /function (?:send_mail|sec_alert_admins)\(/.test(l) || /\/\/ i18n-ok\b/.test(l)) return;
    for (const m of l.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)) { const t = (m[1] ?? m[2]).replace(/<[^>]+>/g, " ").trim(); if (t.length > 3 && isFr(t)) miss.set(`${f}:${i + 1}: e-mail text "${t.slice(0, 70)}"`, 1); }
  });
}
/* composed texts: a symbol in front, several sentences in one system message */
for (const [fr, en] of [["○ Badge aéroport et règles d'accès", "○ Airport badge and access rules"],
  ["Aucun message. Aucun message.", "No messages. No messages."]]) {
  if (tr(fr) !== en) miss.set(`tr("${fr}") = "${tr(fr)}", expected "${en}"`, 1);
}
/* plural(n, "mot"[, "mots"]) : the word is translated by plural() itself (it often ends up glued to an English sentence,
   e.g. "9 tâches of the Tech Log…"), so each literal word must translate, in the singular and the plural */
vm.runInContext("var fmtN = new Intl.NumberFormat('en');", ctx);
vm.runInContext(fs.readFileSync(path.join(root, "js/core.js"), "utf8").split("\n").filter(l => /^const plural|^  if \(typeof tr/.test(l)).join("\n").replace(/^const plural/, "var plural"), ctx);
const plural = vm.runInContext("plural", ctx);
const SAME = /^(shifts?|lines?|documents?|codes?|questions?|situations?|interventions?|modifications?|versions?|notifications?|minutes?|messages?|photos?|stations?|options?|sessions?|actions?|rotations?|transactions?|images?|instructions?|signatures?|badges?|contacts?|notes?|tests?|plans?|mails?|e-mails?|SMS|URL|PDF)$/i;
for (const f of fs.readdirSync(path.join(root, "js")).filter(f => f.endsWith(".js") && !SKIP.has(f))) {
  const src = fs.readFileSync(path.join(root, "js", f), "utf8");
  for (const m of src.matchAll(/\bplural\([^,()]*(?:\([^()]*\)[^,()]*)*,\s*"([^"]+)"(?:\s*,\s*"([^"]+)")?\s*\)/g))
    for (const n of [1, 2]) { const fr = n > 1 ? (m[2] || m[1] + "s") : m[1], out = plural(n, m[1], m[2]), w = out.replace(/^\S+ /, "");
      /* still the French word, and not a word that is the same in English */
      if (w === fr && !SAME.test(fr)) miss.set(`${f}: plural(${n}, "${m[1]}") = "${out}"`, 1); }
}
const list = [...miss.keys()];
if (list.length) console.log(list.join("\n"));
console.log(`${list.length} untranslated French text(s)`);
process.exit(list.length ? 1 : 0);
