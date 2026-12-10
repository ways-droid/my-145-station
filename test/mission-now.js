"use strict";
/* Missions: the step happening now (missionNow in js/duty.js), on Ludo's Flying Spanner trip MUC-BOM, hotel, taxis, NMI-HKG, HKG-TLV */
const fs = require("fs"), path = require("path"), vm = require("vm"), root = path.join(__dirname, "..");
const ctx = { Intl, Date, Math, String, Number, isNaN, Object, Infinity }; vm.createContext(ctx);
const core = fs.readFileSync(path.join(root, "js/core.js"), "utf8").match(/const STATION_TZ = \{[\s\S]*?\};/)[0];
const d = fs.readFileSync(path.join(root, "js/duty.js"), "utf8"), f = d.slice(d.indexOf("function zonedMs"), d.indexOf("/* frais : station"));
vm.runInContext(core + "\nconst stationTz = () => 'Asia/Jerusalem';\n" + f + "\nthis.missionNow = missionNow;", ctx);
const steps = [{ date: "2026-12-08", t: "11:40", arr: "23:55", from: "MUC", to: "BOM" }, { date: "2026-12-08", t: "23:59", hotel: true, out: "2026-12-09" },
  { date: "2026-12-09", t: "00:35", arr: "01:35", from: "BOM", to: "Vivanta", taxi: true }, { date: "2026-12-09", t: "02:30", from: "BOM", to: "NMI", taxi: true },
  { date: "2026-12-10", t: "07:30", arr: "15:40", from: "NMI", to: "HKG" }, { date: "2026-12-10", t: "19:40", arr: "23:00", from: "HKG", to: "TLV" }];
const cases = [["2026-12-08T12:00Z", 0, -1], ["2026-12-08T19:20Z", 2, -1], ["2026-12-10T01:48Z", -1, 4], ["2026-12-10T03:30Z", 4, -1], ["2026-12-10T09:00Z", -1, 5], ["2026-12-11T00:00Z", -1, -1], ["2026-12-01T00:00Z", -1, -1]];
let bad = 0;
for (const [iso, cur, next] of cases) { const r = ctx.missionNow(steps, Date.parse(iso)); if (r.cur !== cur || r.next !== next) { console.log(`${iso}: now ${r.cur} next ${r.next}, expected ${cur} / ${next}`); bad++; } }
console.log(`${bad} mission step problem(s)`); process.exit(bad ? 1 : 0);
