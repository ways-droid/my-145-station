"use strict";
/* The browser loads every js/*.js of index.html as classic scripts sharing ONE global scope:
   a top-level const/let declared twice (in two files) stops the second file and breaks the site.
   This check loads them in the page order, in one shared scope, and fails on any such clash or syntax error. */
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const files = [...html.matchAll(/<script src="(js\/[^"?]+)/g)].map(m => m[1]).filter(f => fs.existsSync(path.join(root, f)));
let bad = 0;
for (const f of files) {
  /* compile-only in the shared global scope: declarations are hoisted, nothing runs */
  try { new vm.Script(fs.readFileSync(path.join(root, f), "utf8"), { filename: f }); }
  catch (e) { console.log(`${f}: ${e.message}`); bad++; continue; }
}
/* clashes between files: all files compiled as one script, as they share one global scope (still nothing runs) */
if (!bad) try { new vm.Script(files.map(f => fs.readFileSync(path.join(root, f), "utf8")).join("\n;\n"), { filename: "all-scripts" }); }
catch (e) { const n = (e.message.match(/'([^']+)'/) || [])[1];
  const where = n ? files.filter(f => new RegExp(`(?:^|[\\s,;])(?:let|const|class|function)\\s*\\*?\\s*${n}\\b|\\b${n}\\s*=`, "m").test(fs.readFileSync(path.join(root, f), "utf8"))) : [];
  console.log(`${e.message}${where.length ? " (" + where.join(", ") + ")" : ""}`); bad++; }
console.log(`${bad} script problem(s) in ${files.length} files`);
process.exit(bad ? 1 : 0);
