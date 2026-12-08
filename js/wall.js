"use strict";
/* ======================= MUR DE LA STATION =======================
   Écran TV du bureau : le shift en cours en grand, mis à jour tout seul (synchronisation habituelle + horloge chaque minute).
   Qui va à quel avion (CRS et mécanos), heures ARR / DEP et état FR24, tâches à faire, équipe, alerte rafales,
   situations ouvertes. Plein écran : le menu est masqué ; « Quitter » ou Échap ramène au Shift. Rien ne s'y modifie. */
const wallClock = tz => { try { return new Intl.DateTimeFormat("fr-BE", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date()); } catch { return ""; } };
VIEWS.mur = {
  render() {
    const cur = currentShift(), [date, sh] = UI.wallShift || cur, id = hoId(date, sh), h = hoDoc(id) || {}, isCur = cur[0] === date && cur[1] === sh;
    /* lignes Station / Other du shift : cartes à part, après les avions */
    const others = hoItems(id, "visit").filter(v => visitNonAc(v)).slice().sort((a, b) => tgtRank(a) - tgtRank(b) || String(a.arr || "99").localeCompare(String(b.arr || "99")));
    const visits = hoItems(id, "visit").filter(v => !v.target).slice().sort((a, b) => String(a.arr || "99").localeCompare(String(b.arr || "99")));
    const crewIds = Array.from(new Set([...onShift(date, sh).map(p => p.id), ...(h.extra || [])]));
    const on = pid => [...visits, ...others].filter(v => (v.crs || []).includes(pid) || (v.mech || []).includes(pid) || visitTasks(v).some(t => (t.techs || []).some(x => x.id === pid))).map(v => visitNonAc(v) ? NONAC[v.target] : v.reg);
    const sits = typeof sitOpen === "function" ? S.situations.filter(s => sitOpen(s) && s.showInShift).sort(sitSort) : [];
    const todo = hoItems(id, "todo").filter(x => !x.done);
    return `<div class="wall-top"><div><div class="wall-st">${esc(stationIata())} · ${esc(settings().stationName || settings().name || "")}</div><div class="wall-sh">${esc(shiftName(date, sh))}${h.foreman ? ` · ${esc(tr("Shift Foreman"))} ${esc(staff(h.foreman)?.name || h.foreman)}` : ""}</div></div>
        <div class="wall-clk"><div><b>${esc(wallClock(stationTz() || undefined))}</b><span>${esc(tr("Local"))} (LT)</span></div><div><b>${esc(wallClock("UTC"))}</b><span>UTC (Z)</span></div>
        <button class="btn sm" data-a="wall-exit">${esc(tr("Quitter"))}</button></div></div>
      <div class="row-g wrap wall-sel"><button class="btn sm" data-a="wall-go" data-n="-1" aria-label="Previous shift">‹</button><button class="btn sm" data-a="wall-go" data-n="1" aria-label="Next shift">›</button>
        <input type="date" id="wall-date" value="${esc(date)}" aria-label="Date"><div class="wall-dn">${shiftKeys().map(k => { const ph = shPhase(shDefK(k)); return `<button data-a="wall-sh" data-sh="${k}" class="${k === sh ? "on " : ""}${ph}">${{ day: "☀️", evening: "🌇", night: "🌙" }[ph]} ${esc(shDefK(k).name.toUpperCase())}</button>`; }).join("")}</div>
        ${isCur ? `<span class="wall-cur" role="status"><i aria-hidden="true"></i>CURRENT SHIFT</span>` : `<button class="btn sm primary" data-a="wall-now">Back to current shift</button>`}</div>` +
      (typeof wxBanner === "function" ? wxBanner() : "") +
      `<div class="wall-grid"><div class="wall-acs">${visits.map(v => { const open = visitTasks(v).filter(t => t.text && !tlFull(t)), c = visitCheck(v);   // une tâche reste au Mur tant que son cadre n'est pas vert
        return `<div class="wall-ac ${visitOff(v) ? "v-off" : c.ok ? "" : "warn"}"><div class="wall-reg"><b class="${regState(v)}">${esc(v.reg || "")}</b><span>${esc(v.acType || "")}</span></div>
          ${wallTimes(v)}${fr24Times(v)}${schedTimes(v)}
          <div class="wall-who"><span class="lbl">CRS</span> ${crsHtml(v, ", ") || `<span class="txt-bad">${esc(tr("à affecter"))}</span>`}</div>
          ${(v.mech || []).length ? `<div class="wall-who"><span class="lbl">${esc(tr("Mécanos"))}</span> ${(v.mech || []).map(sName).map(esc).join(", ")}</div>` : ""}
          ${open.length ? `<ul class="wall-tasks">${open.slice(0, 5).map(t => `<li class="${t.from ? "carry" : ""}${t.sp ? " sp" : ""}">${t.sp ? "★ " : ""}${esc(t.text)}</li>`).join("")}${open.length > 5 ? `<li>… +${open.length - 5}</li>` : ""}</ul>` : visitTasks(v).length ? `<div class="wall-done">✓ ${esc(tr("Tout fait"))}</div>` : ""}</div>`; }).join("")}${others.map(v => { const open = visitTasks(v).filter(t => t.text && !tlFull(t, true)), all = visitTasks(v);
        return `<div class="wall-ac wall-st-card"><div class="wall-reg"><b>${esc(NONAC[v.target])}</b>${v.notes ? `<span>${esc(String(v.notes).slice(0, 60))}</span>` : ""}</div>
          ${v.arr || v.dep ? `<div class="wall-t"><span>START <b>${esc(zHM(v.arr))}</b></span><span>END <b>${esc(zHM(v.dep))}</b></span></div>` : ""}
          ${(v.crs || []).length ? `<div class="wall-who"><span class="lbl">CRS</span> ${(v.crs || []).map(sName).map(esc).join(", ")}</div>` : ""}
          ${(v.mech || []).length ? `<div class="wall-who"><span class="lbl">${esc(tr("Mécanos"))}</span> ${(v.mech || []).map(sName).map(esc).join(", ")}</div>` : ""}
          ${open.length ? `<ul class="wall-tasks">${open.slice(0, 5).map(t => `<li class="${t.from ? "carry" : ""}${t.sp ? " sp" : ""}">${t.sp ? "★ " : ""}${esc(t.text)}</li>`).join("")}${open.length > 5 ? `<li>… +${open.length - 5}</li>` : ""}</ul>` : all.length ? `<div class="wall-done">✓ ${esc(tr("Tout fait"))}</div>` : `<div class="muted">No task</div>`}</div>`; }).join("")}${visits.length || others.length ? "" : `<div class="wall-empty">${esc(tr("Aucun avion encodé pour ce shift."))}</div>`}</div>
        <aside class="wall-side"><h3>${esc(tr("Équipe"))} (${crewIds.length})</h3>${crewIds.map(staff).filter(Boolean).sort(staffSort).map(p => `<div class="wall-p"><b>${esc(p.name)}</b><span>${on(p.id).map(esc).join(" · ") || `<i>${esc(tr("libre"))}</i>`}</span></div>`).join("") || `<div class="muted">${esc(tr("Personne au roster pour ce shift."))}</div>`}
          ${todo.length ? `<h3>${esc(tr("Travail repris"))}</h3>${todo.map(x => `<div class="wall-p"><b class="mono">${esc(x.reg || "")}</b><span>${esc(x.text || "")}</span></div>`).join("")}` : ""}
          ${sits.length ? `<h3>⚠ ${esc(tr("Situations ouvertes"))}</h3>${sits.map(s => `<div class="wall-p"><b>${esc(sitName(s))}</b><span>${esc(sitParty(s))}</span></div>`).join("")}` : ""}
          ${WX && WX.metar ? `<h3>Weather (METAR)</h3>${wxPlain(WX.metar.raw)}<div class="mono small muted">${esc(WX.metar.raw)}</div>` : ""}</aside></div>` + wallGantt(id);
  },
  after() { if (typeof wxLoad === "function") wxLoad(); }
};
/* ARR / DEP of a Wall card: live time when the planned one is outdated (planned struck through, delay badge);
   the day is shown when ARR and DEP are not on the same day */
function wallTimes(v) {
  const L = visitLive(v), day = L.arr.at != null && L.dep.at != null && new Date(L.arr.at).toISOString().slice(0, 10) !== new Date(L.dep.at).toISOString().slice(0, 10);
  return `<div class="wall-t${L.arr.stale || L.dep.stale ? " lv" : ""}"><span>ARR ${liveHM(L.arr, v.arr, day)}</span><span>DEP ${liveHM(L.dep, v.dep, day)}${L.dep.pushed ? ` <span class="lv-d late" title="The aircraft arrives after the planned departure">after ARR</span>` : ""}</span></div>`;
}
/* Gantt du temps au sol : du début du shift - 6 h à la fin + 6 h ; une barre par escale, de l'arrivée au départ (le vol ne compte pas).
   Les escales des shifts voisins (copiées d'un shift à l'autre) ne sont montrées qu'une fois. */
const WG_PAD = 6 * 3600000;
function wallGantt(id) {
  /* fenêtre glissante : UI.wgOff = décalage (ms) choisi en faisant glisser la ligne du temps ; 0 = shift ± 6 h */
  const off = UI.wgOff || 0, [a, b] = shiftWindow(id), w0 = a - WG_PAD + off, w1 = b + WG_PAD + off, span = w1 - w0, pct = t => ((Math.min(Math.max(t, w0), w1) - w0) / span * 100).toFixed(3);
  const seen = new Set(), rows = [];
  for (const v of S.shiftItems) {
    if (v.kind !== "visit" || !v.reg) continue;
    const m = visitTimes(v), L = visitLive(v), t = { arr: L.arr.at, dep: L.dep.pushed ? null : L.dep.at }; if (t.arr == null && t.dep == null) continue;
    /* heure manquante : on borne au shift de l'escale elle-même (pas au shift affiché), et la barre est marquée « heure inconnue » */
    const own = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+$/.test(v.ho || "") ? shiftWindow(v.ho) : [a, b];
    const s0 = t.arr ?? Math.min(t.dep, own[0]), s1 = t.dep ?? Math.max(t.arr, own[1]);
    if (s1 < w0 || s0 > w1) continue;
    /* the same stay copied on several shifts: one bar; the copy that carries live data wins */
    const k = `${v.reg}|${m.arr ?? ""}|${m.dep ?? ""}`, live = L.arr.live || L.dep.live, row = { v, s0, s1, arr: t.arr, dep: t.dep, L, m, live };
    if (seen.has(k)) { const i = rows.findIndex(x => x.k === k); if (live && i >= 0 && !rows[i].live) rows[i] = Object.assign(row, { k }); continue; }
    seen.add(k); rows.push(Object.assign(row, { k }));
  }
  rows.sort((x, y) => x.s0 - y.s0 || String(x.v.reg).localeCompare(String(y.v.reg)));
  const hm = (ms, tz) => { try { return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms)); } catch { return ""; } };
  const tz = stationTz() || undefined, ticks = [];
  for (let t = Math.ceil(w0 / 3600000) * 3600000; t <= w1; t += 3600000) ticks.push(t);
  const now = Date.now();
  const grid = ticks.map(t => `<i class="wg-tick${hm(t, tz) === "00:00" ? " mid" : (+hm(t, tz).slice(0, 2)) % 3 === 0 ? " maj" : ""}" style="left:${pct(t)}%"></i>`).join("");
  /* une étiquette d'heure par heure ; la largeur décide lesquelles restent (toutes, paires, toutes les 3 h, toutes les 6 h) — container queries */
  const hcls = t => { const h = +hm(t, tz).slice(0, 2); return ["e1", h % 2 ? "" : "e2", h % 3 ? "" : "e3", h % 6 ? "" : "e6"].filter(Boolean).join(" "); };
  const closed = wgClosed(), nowIn = now > w0 && now < w1;
  /* où suis-je ? plage affichée (dates), shifts de la fenêtre avec leur date, séparateurs de minuit, écart avec maintenant */
  const dfmt = (ms, o) => { try { return new Intl.DateTimeFormat("en-GB", Object.assign({ timeZone: tz }, o)).format(new Date(ms)); } catch { return ""; } };
  const dlong = ms => dfmt(ms, { weekday: "short", day: "2-digit", month: "short" }), range = `${dlong(w0)} ${hm(w0, tz)} → ${dlong(w1)} ${hm(w1, tz)} LT`;
  const shs = []; for (let d = addDays(new Date(w0).toISOString().slice(0, 10), -1); d <= addDays(new Date(w1).toISOString().slice(0, 10), 1); d = addDays(d, 1))
    for (const k of shiftKeys()) { const [x0, x1] = shiftWindow(hoId(d, k)); if (x1 > w0 && x0 < w1) shs.push({ d, k, x0, x1, me: hoId(d, k) === id }); }
  const mids = ticks.filter(t => hm(t, tz) === "00:00");
  const nowOff = nowIn ? "" : `<button type="button" class="chip sm wg-off" data-a="wg-now" title="Centre on the current time">${now < w0 ? "◂ now: " + wgAgo(w0 - now) + " earlier" : "now: " + wgAgo(now - w1) + " later ▸"}</button>`;
  /* heures ARR / DEP sur une ligne au-dessus de la barre : jamais coupées ; barre courte = une seule étiquette « ARR → DEP » ;
     escale qui commence avant / finit après la fenêtre = flèche ◂ / ▸ avec l'heure réelle */
  const times = (r, p0, p1, cut0, cut1) => {
    /* live time: the outdated planned time struck through, then the live time and the gap (+5h45) */
    const lv = (x, ms, planned) => x && x.stale ? `<s>${esc(hm(x.man, tz))}</s> <em>${esc(hm(ms, tz))}</em> <i class="lv-d ${x.delta > 0 ? "late" : "early"}">${esc(liveDelta(x.delta))}</i>` : x && x.live ? `<em>${esc(hm(ms, tz))}</em>` : esc(planned);
    const ta = r.arr != null ? lv(r.L.arr, r.arr, hm(r.arr, tz)) : "ARR ?", td = r.dep != null ? lv(r.L.dep, r.dep, hm(r.dep, tz)) : r.L.dep.pushed ? `DEP <i class="lv-d late">after ARR</i>` : "DEP ?";
    const A = `${cut0 && r.arr != null ? "◂ " : ""}${ta}`, D = `${td}${cut1 && r.dep != null ? " ▸" : ""}`;
    const one = c => p0 > 55 ? `<span class="wg-t r ${c}" style="right:${(100 - p1).toFixed(3)}%">${A} → ${D}</span>` : `<span class="wg-t ${c}" style="left:${p0.toFixed(3)}%">${A} → ${D}</span>`;
    const two = c => `<span class="wg-t ${c}" style="left:${p0.toFixed(3)}%">${A}</span><span class="wg-t r ${c}" style="right:${(100 - p1).toFixed(3)}%">${D}</span>`;
    const w = p1 - p0; return w < 16 ? one("") : w < 45 ? two("sp") + one("cb") : two(""); };   // barre moyenne : 2 étiquettes si la place le permet, sinon une (container query)
  return `<section class="wall-gantt${closed ? " wg-closed" : ""}"><div class="row-sb wrap"><h3><button class="wg-tog" data-a="wg-toggle" aria-expanded="${!closed}" title="${esc(tr(closed ? "Show the Gantt" : "Hide the Gantt"))}">${closed ? "▸" : "▾"}</button> ${esc(tr("Ground time"))} <span class="muted small">${esc(tr("shift ± 6 h"))} · ${rows.length} ${esc(tr(rows.length > 1 ? "aircraft" : "aircraft"))}</span></h3>
      <span class="row-g wg-nav"><button type="button" class="btn sm" data-a="wg-move" data-h="-3" aria-label="Earlier">◀</button><button type="button" class="btn sm" data-a="wg-now" title="Centre on the current time">Now</button>${off ? `<button type="button" class="btn sm" data-a="wg-move" data-h="0" title="Back to the shift ± 6 h">Shift</button>` : ""}<button type="button" class="btn sm" data-a="wg-move" data-h="3" aria-label="Later">▶</button></span>
      <span class="small muted wg-legend"><span><i class="wg-key in"></i> ${esc(tr("this shift"))}</span> <span><i class="wg-key out"></i> ${esc(tr("before / after"))}</span>${rows.some(r => r.live) ? ` <span><i class="wg-key live"></i> live time (FR24)</span>` : ""}${nowIn ? ` <span><i class="wg-key now"></i> now</span>` : ""}</span></div>
    <div class="wg-where"><b>${esc(range)}</b> ${nowOff}</div>
    <div class="wg"><div class="wg-lbl wg-lt">Shift</div><div class="wg-shs">${shs.map(x => { const l = Math.max(0, +pct(x.x0)), r = Math.min(100, +pct(x.x1));
      return `<span class="wg-shb${x.me ? " me" : ""}${shDefK(x.k).code === "N" || /night/i.test(shDefK(x.k).name) ? " nt" : ""}" style="left:${l.toFixed(3)}%;width:${(r - l).toFixed(3)}%" title="${esc(shDefK(x.k).name)} shift · ${esc(dlong(x.x0))}"><em>${esc(shDefK(x.k).name)} · ${esc(dfmt(x.x0, { weekday: "short", day: "2-digit" }))}</em></span>`; }).join("")}</div>
    <div class="wg-lbl wg-lt">LT</div><div class="wg-axis">${ticks.filter(t => +pct(t) > 1.5 && +pct(t) < 98.5 && !(nowIn && Math.abs(+pct(t) - +pct(now)) < 2)).map(t => `<span class="${hcls(t)}${nowIn && Math.abs(+pct(t) - +pct(now)) < 10 ? " nn" : ""}" style="left:${pct(t)}%" title="${esc(dlong(t))} ${esc(hm(t, tz))} LT · ${esc(hm(t, "UTC"))} UTC">${hm(t, tz) === "00:00" ? `<b class="wg-day">${esc(dfmt(t, { weekday: "short", day: "2-digit" }))}</b>` : esc(hm(t, tz).slice(0, 2))}</span>`).join("")}
      ${nowIn ? `<b class="wg-nowlbl" style="left:${pct(now)}%">${esc(hm(now, tz))}</b>` : ""}</div>
    ${rows.map(r => { const inSh = r.s1 > a && r.s0 < b, cut0 = r.arr == null || r.arr < w0, cut1 = r.dep == null || r.dep > w1, unk = r.arr == null || r.dep == null, p0 = +pct(r.s0), p1 = +pct(r.s1);
      return `<div class="wg-lbl"><b>${esc(r.v.reg)}</b><span>${esc(r.v.acType || "")}</span></div><div class="wg-row"><div class="wg-sh" style="left:${pct(a)}%;width:${(pct(b) - pct(a)).toFixed(3)}%"></div>${grid}
        ${times(r, p0, p1, cut0 && r.arr != null, cut1 && r.dep != null)}
        ${r.live && (r.L.arr.stale || r.L.dep.stale) && r.m.arr != null ? (() => { const g0 = +pct(r.m.arr), g1 = +pct(r.m.dep ?? r.s1); return g1 > g0 ? `<div class="wg-ghost" style="left:${g0.toFixed(3)}%;width:${(g1 - g0).toFixed(3)}%" title="Planned ground time (outdated)"></div>` : ""; })() : ""}
        <div class="wg-bar ${r.live ? "live " : ""}${inSh ? "in" : "out"}${cut0 ? " cut0" : ""}${cut1 ? " cut1" : ""}${visitOff(r.v) ? " off" : ""}${unk ? " unk" : ""}" style="left:${p0.toFixed(3)}%;width:${Math.max(0.8, p1 - p0).toFixed(3)}%" title="${esc(`${r.v.reg} · ARR ${r.arr != null ? hm(r.arr, tz) + " LT / " + hm(r.arr, "UTC") + " UTC" : "?"}${r.L.arr.stale ? " (live, planned " + hm(r.m.arr, tz) + " LT)" : ""} · DEP ${r.dep != null ? hm(r.dep, tz) + " LT / " + hm(r.dep, "UTC") + " UTC" : "?"}${r.L.dep.stale ? " (live, planned " + hm(r.m.dep, tz) + " LT)" : ""}`)}"></div>
        ${nowIn ? `<i class="wg-now" style="left:${pct(now)}%"></i>` : ""}</div>`; }).join("") || `<div class="wg-lbl"></div><div class="wg-row wg-empty"><div class="wg-sh" style="left:${pct(a)}%;width:${(pct(b) - pct(a)).toFixed(3)}%"></div>${grid}<span>${esc(tr("No aircraft on the ground in this window."))}</span></div>`}
    </div><div class="small muted wg-note">${esc(tr("Bars = ground time, from arrival to departure, in local time (LT; UTC on hover). Shaded = the shift. ◂ ▸ = arrival before or departure after the window. Faded bar = arrival or departure time unknown. Green-edged bar = live time from Flightradar24 (estimate or actual); the planned time is struck through and its dashed outline stays behind."))}</div></section>`;
}
/* glisser la ligne du temps : souris ou doigt sur les barres ; boutons ◀ ▶ (3 h), Now (centre sur maintenant), Shift (retour) ;
   le mur revient tout seul sur le shift après 2 min sans geste */
let wgIdle = null;
const wgSet = v => { UI.wgOff = v; render(true); clearTimeout(wgIdle); if (v) wgIdle = setTimeout(() => { if (route() === "mur" && UI.wgOff) { UI.wgOff = 0; render(true); } }, 120000); };
ACTIONS["wg-move"] = el => wgSet(+el.dataset.h ? (UI.wgOff || 0) + +el.dataset.h * 3600000 : 0);
ACTIONS["wg-now"] = () => { const cur = currentShift(), [d, sh] = UI.wallShift || cur, [a, b] = shiftWindow(hoId(d, sh)); wgSet(Math.round((Date.now() - (a + b) / 2) / 900000) * 900000); };
(() => { let st = null;
  const rows = () => [...document.querySelectorAll(".wg-row, .wg-axis")];
  document.addEventListener("pointerdown", e => { const g = e.target.closest && e.target.closest(".wg-row, .wg-axis"); if (!g || e.button > 0) return; const w = g.getBoundingClientRect().width; st = { x: e.clientX, w, moved: false }; });
  document.addEventListener("pointermove", e => { if (!st) return; const dx = e.clientX - st.x; if (Math.abs(dx) > 6) st.moved = true; if (st.moved) rows().forEach(r => r.style.transform = `translateX(${dx}px)`); });
  const end = e => { if (!st) return; const s = st; st = null; const dx = (e.clientX ?? s.x) - s.x; rows().forEach(r => r.style.transform = "");
    if (!s.moved) return; const cur = currentShift(), [d, sh] = UI.wallShift || cur, [a, b] = shiftWindow(hoId(d, sh)), span = b - a + 2 * WG_PAD;
    wgSet(Math.round(((UI.wgOff || 0) - dx / s.w * span) / 900000) * 900000); };
  document.addEventListener("pointerup", end); document.addEventListener("pointercancel", end);
  document.addEventListener("wheel", e => { const g = e.target.closest && e.target.closest(".wg"); if (!g || Math.abs(e.deltaX) < Math.abs(e.deltaY) || Math.abs(e.deltaX) < 20) return; e.preventDefault(); wgSet((UI.wgOff || 0) + Math.sign(e.deltaX) * 3600000); }, { passive: false });
})();
const wgAgo = ms => ms < 3600000 ? Math.max(1, Math.round(ms / 60000)) + " min" : Math.round(ms / 3600000) + " h";
/* Gantt repliable ; l'état est retenu sur ce navigateur */
const wgClosed = () => { try { return localStorage.getItem("st-wg-closed") === "1"; } catch { return false; } };
ACTIONS["wg-toggle"] = () => { const c = !wgClosed(); try { localStorage.setItem("st-wg-closed", c ? "1" : "0"); } catch {} render(true); };
/* le Mur s'ouvre dans sa propre fenêtre : en sortir la ferme (sinon retour au Shift) */
const wallExit = () => { if (history.length <= 1) { window.close(); setTimeout(() => { location.hash = "#shift"; }, 200); } else location.hash = "#shift"; };
ACTIONS["wall-exit"] = wallExit;
/* choix du shift affiché sur le Mur (comme sur la page Shift) ; « Back to current shift » revient au direct */
ACTIONS["wall-go"] = el => { const c = UI.wallShift || currentShift(); UI.wallShift = (+el.dataset.n < 0 ? prevShift : nextShift)(...c); render(true); };
ACTIONS["wall-sh"] = el => { UI.wallShift = [(UI.wallShift || currentShift())[0], el.dataset.sh]; render(true); };
ACTIONS["wall-now"] = () => { UI.wallShift = null; render(true); };
document.addEventListener("keydown", e => { if (e.key === "Escape" && ["mur", "fids"].includes(route()) && !document.getElementById("modal-root").innerHTML) wallExit(); });
setInterval(() => { if (route() === "mur") render(true); }, 60000);

/* ======================= FIDS DE LA STATION =======================
   Tableau type aéroport, seulement « nos » vols. Nos avions volent souvent sous le code d'une autre compagnie (sous-traitance) :
   on part donc d'abord de l'IMMATRICULATION (toute la flotte du module Avions + avions du shift) → n° de vol Flightradar24 → FIDS.
   Le vol retour est cherché au n° voisin (X6 600 → X6 601, 5C 102 → 5C 101), marqué « ? ». En plus : compagnies clientes
   (case « Show all flights in FIDS » : code IATA, sinon nom). Source : FIDS de Ben Gourion (TLV). FIDS relu toutes les 5 min, Flightradar24 toutes les 15 min. */
let FIDSB = null, FIDSB_T = 0, FIDSB_Q = "", FB_FLEET = {}, FB_FLEET_T = 0, FB_FLEET_Q = "", FB_FR24ERR = "", FB_FR24 = null, FB_RETRY = 0;
const fbNear = f => { const m = f.match(/^([A-Z0-9]{2}[A-Z]?)(\d{1,4})$/); return m ? [m[1] + (+m[2] + 1), +m[2] > 1 ? m[1] + (+m[2] - 1) : ""].filter(Boolean) : []; };
async function fbFleet(force) {
  const regs = [...new Set([...(S.aircraft || []).filter(a => a.active !== false && a.reg).map(a => normReg(a.reg)), ...fbVisits().map(v => normReg(v.reg))])].slice(0, 60);
  if (!regs.length || !force && regs.join() === FB_FLEET_Q && Date.now() - FB_FLEET_T < 15 * 60000) return;
  FB_FLEET_T = Date.now(); FB_FLEET_Q = regs.join();
  try { const r = await API.call("POST", "fr24/track", { regs, station: stationIata() }), key = s => String(s || "").toUpperCase().replace(/[^A-Z0-9-]/g, ""), m = {};
    for (const g of regs) { const x = r.items[key(g)]; if (!x) continue;
      for (const f of [x.live && x.live.flight, x.arr && x.arr.flight, x.dep && x.dep.flight, x.last && x.last.flight].map(fidsNorm).filter(Boolean)) m[f] = g; }
    FB_FLEET = m; FB_FR24 = { regs, items: r.items, errors: r.errors || [] }; FB_FR24ERR = (r.errors || []).join(" · "); }
  catch (e) { FB_FR24ERR = e.message; }
}
/* n° de vol → immatriculation : sûr (shift, Flightradar24) ou probable (n° voisin) */
function fbRegs() {
  const sure = Object.assign({}, FB_FLEET); for (const v of fbVisits()) for (const f of fbFls(v)) sure[f] = normReg(v.reg);
  const likely = {}; for (const [f, g] of Object.entries(sure)) for (const n of fbNear(f)) if (!sure[n]) likely[n] = g;
  return { sure, likely };
}
const fbVisits = () => { const [d, sh] = currentShift(), ids = [hoId(d, sh), hoId(...prevShift(d, sh))]; return S.shiftItems.filter(x => x.kind === "visit" && !x.target && ids.includes(x.ho) && x.reg); };
const fbFls = v => { const x = v.fr24 || {}; return [v.flight, x.live && x.live.flight, x.arr && x.arr.flight, x.dep && x.dep.flight, x.last && x.last.flight, v.fids && v.fids.arr && v.fids.arr.fl, v.fids && v.fids.dep && v.fids.dep.fl].map(fidsNorm).filter(Boolean); };
async function fbLoad(force) {
  /* compagnies dont on montre TOUS les vols : case « Show all flights in FIDS » de la fiche client (ex. Cargojet) */
  const all = S.clients.filter(c => c.fidsAll);
  const airlines = [...new Set(all.map(c => String(c.iata || "").toUpperCase().trim()).filter(Boolean))];
  const names = all.filter(c => !c.iata).map(c => c.name).filter(Boolean);   // sans code IATA : rapprochement par le nom de la compagnie
  await fbFleet(force);
  const { sure, likely } = fbRegs(), flights = [...new Set([...Object.keys(sure), ...Object.keys(likely)])].slice(0, 120), q = JSON.stringify([airlines, names, flights]);
  if (!force && FIDSB && !FIDSB.none && q === FIDSB_Q && Date.now() - FIDSB_T < 5 * 60000) return;   // relu si les compagnies ou les vols du shift changent
  FIDSB_T = Date.now(); FIDSB_Q = q;
  if (!airlines.length && !names.length && !flights.length) {   // données pas encore chargées (fenêtre qui vient de s'ouvrir) : on réessaie
    const first = !(FIDSB && FIDSB.none); FIDSB = { rows: [], none: true };
    if (first && route() === "fids") render(true);
    if (!FB_RETRY) FB_RETRY = setTimeout(() => { FB_RETRY = 0; if (route() === "fids") fbLoad(); }, 3000);
    return; }
  try { FIDSB = await API.call("POST", "fids/board", { airlines, names, flights }); } catch (e) { FIDSB = { rows: [], error: e.message }; }
  if (route() === "fids") render(true);
}
/* « 2026-11-22T22:59:00Z » → heure locale de la station « 2026-11-23T00:59 » (même forme que le FIDS) */
function fbLt(iso) { const d = new Date(iso); if (isNaN(d)) return "";
  try { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: stationTz() || "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d).map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${String(+p.hour % 24).padStart(2, "0")}:${p.minute}:00`; } catch { return ""; } }
/* nos avions que l'aéroport ne publie pas (cargo, sous-traitance) : lignes tirées de Flightradar24, pour que le tableau ne soit jamais vide */
function fbFr24Rows(have) {
  if (!FB_FR24) return [];
  const st = stationIata(), key = s => String(s || "").toUpperCase().replace(/[^A-Z0-9-]/g, ""), out = [], now = Date.now();
  for (const g of FB_FR24.regs) { const x = FB_FR24.items[key(g)]; if (!x) continue;
    const add = (dir, fl, t, other, status) => { const f = fidsNorm(fl); if (f && have.has(f + dir)) return; if (rowsHasReg(have, g, dir)) return;
      out.push({ fr24: true, reg: g, dir, fl: f || String(fl || "").toUpperCase(), sched: "", est: t ? fbLt(t) : "", status, other, city: "", name: "" }); };
    if (x.live && x.live.to === st) add("A", x.live.flight, x.live.eta, x.live.from, "EN ROUTE");
    else if (x.live && x.live.from === st) add("D", x.live.flight, x.live.at, x.live.to, "AIRBORNE");
    if (!(x.live && x.live.to === st) && x.arr && now - Date.parse(x.arr.at) < 6 * 3600000) add("A", x.arr.flight, x.arr.at, x.arr.from, "LANDED");
    if (!(x.live && x.live.from === st) && x.dep && now - Date.parse(x.dep.at) < 3 * 3600000) add("D", x.dep.flight, x.dep.at, x.dep.to, "DEPARTED"); }
  return out;
}
const rowsHasReg = (have, g, dir) => have.has("R" + g + dir);
function fbRow(x, R) {
  const t = x.est || x.sched, late = x.est && x.sched && x.est !== x.sched, st = String(x.status || "").toUpperCase();
  const cls = /CANCEL/.test(st) ? "bad" : /DELAY/.test(st) ? "warn" : /LAND|DEPART|ARRIV/.test(st) ? "good" : "";
  const reg = x.reg || R.sure[x.fl] || R.likely[x.fl], guess = !x.reg && !R.sure[x.fl] && !!R.likely[x.fl];
  return `<tr><td class="fb-time">${esc(fidsHM(x.sched))}</td><td class="fb-time ${late ? "late" : ""}">${late ? esc(fidsHM(t)) : ""}</td>
    <td class="fb-fl">${esc(x.fl)}</td><td>${x.fr24 ? `<span class="fb-iata" title="Not on the airport FIDS: time and status from Flightradar24">Flightradar24</span>` : esc(x.name || x.al || "")}</td><td>${esc(x.city || x.other || "")}${x.other && x.city ? ` <span class="fb-iata">${esc(x.other)}</span>` : ""}</td>
    <td class="fb-reg">${reg ? esc(reg) + (guess ? ` <span class="fb-iata" title="Likely: next/previous flight number of this aircraft">?</span>` : "") : ""}</td><td>${esc(x.terminal || "")}</td><td class="fb-st ${cls}">${esc(x.status || "")}</td></tr>`;
}
VIEWS.fids = {
  render() {
    const R = fbRegs();
    const now = Date.now(), keep = x => { const m = ltMs(x.est || x.sched); return m == null || (m > now - 3 * 3600000 && m < now + 24 * 3600000); };
    const fids = ((FIDSB && FIDSB.rows) || []).filter(keep), R0 = fbRegs(), have = new Set();
    for (const x of fids) { have.add(x.fl + x.dir); const g = R0.sure[x.fl]; if (g) have.add("R" + g + x.dir); }
    const extra = fbFr24Rows(have), rows = [...fids, ...extra].sort((a, b) => String(a.est || a.sched).localeCompare(String(b.est || b.sched)));
    /* avions au sol en ce moment (shift en cours et précédent), avec leur stand */
    const seen = new Set(), ground = fbVisits().filter(v => onGround(v) && !seen.has(normReg(v.reg)) && seen.add(normReg(v.reg)));
    const gnd = ground.length ? `<section class="fb-sec"><h2>🅿 On ground</h2><table class="fb"><thead><tr><th>Stand</th><th>Reg.</th><th>Type</th><th>ATA</th><th>ETD</th><th>Arrival flight</th></tr></thead><tbody>${ground.map(v =>
      `<tr><td><span class="gnd-tag">GROUND${v.stand ? " PK " + esc(v.stand) : ""}</span></td><td class="fb-reg">${esc(normReg(v.reg))}</td><td>${esc(v.acType || "")}</td><td class="fb-time">${v.ata ? esc(v.ata) + "Z" : ""}</td><td class="fb-time">${v.dep ? esc(v.dep) + "Z" : ""}</td><td class="fb-fl">${esc(v.flight || "")}</td></tr>`).join("")}</tbody></table></section>` : "";
    /* ligne de diagnostic : ce que chaque source a donné */
    const live = FB_FR24 ? FB_FR24.regs.filter(g => { const x = FB_FR24.items[String(g).toUpperCase().replace(/[^A-Z0-9-]/g, "")]; return x && (x.live || x.last); }) : [];
    const diag = `<div class="fb-diag">Airport FIDS: ${FIDSB && FIDSB.error ? `<b class="bad">${esc(FIDSB.error)}</b>` : FIDSB && FIDSB.total != null ? `${FIDSB.total} flights published, ${fids.length} ours` : FIDSB && FIDSB.none ? "nothing to look up (no aircraft, no flight number)" : "…"}
      · Flightradar24: ${FB_FR24ERR ? `<b class="bad">${esc(tr(FB_FR24ERR))}</b>` : FB_FR24 ? `${live.length} of ${FB_FR24.regs.length} aircraft with a recent flight (${esc(Object.keys(R0.sure).join(", ") || "no flight numbers")})` : "…"}${extra.length ? ` · ${extra.length} shown from Flightradar24 (not on the airport FIDS)` : ""}</div>`;
    const tab = (dir, title) => { const r = rows.filter(x => x.dir === dir);
      return `<section class="fb-sec"><h2>${dir === "A" ? "🛬" : "🛫"} ${title}</h2><table class="fb"><thead><tr><th>${"Sched."}</th><th>${"Est."}</th><th>${"Flight"}</th><th>${"Airline"}</th><th>${dir === "A" ? "From" : "To"}</th><th>${"Reg."}</th><th>T</th><th>${"Status"}</th></tr></thead>
        <tbody>${r.map(x => fbRow(x, R)).join("") || `<tr><td colspan="8" class="fb-none">${"No flights"}</td></tr>`}</tbody></table></section>`; };
    return `<div class="fb-wrap"><div class="wall-top"><div><div class="wall-st">FIDS ${esc(stationIata())}</div><div class="wall-sh">${"Our aircraft (by registration) and our customers' flights"}${FIDSB && FIDSB.at ? ` · ${"updated"} ${esc(wallClock(stationTz() || undefined))}` : ""}</div></div>
        <div class="wall-clk"><div><b>${esc(wallClock(stationTz() || undefined))}</b><span>${"Local"} (LT)</span></div><div><b>${esc(wallClock("UTC"))}</b><span>UTC (Z)</span></div>
        <button class="btn sm" data-a="fb-refresh">↻</button><button class="btn sm" data-a="wall-exit">${"Exit"}</button></div></div>` +
      (stationIata() !== "TLV" ? `<div class="wall-empty">${"FIDS is only available for the TLV station."}</div>` :
      (!FIDSB ? `<div class="wall-empty">${"Loading…"}</div>` : gnd + tab("A", "Arrivals") + tab("D", "Departures") + diag)) + `</div>`;
  },
  after() { if (stationIata() === "TLV") fbLoad(); }
};
ACTIONS["fb-refresh"] = () => fbLoad(true);
setInterval(() => { if (route() === "fids") fbLoad(); }, 60000);
