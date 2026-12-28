"use strict";
/* ======================= PLUSIEURS STATIONS =======================
   Un organisme, plusieurs stations (Tel Aviv, Liège, Cologne…). Le personnel, les clients et les avions sont communs ; le roster,
   les shifts, l'outillage, le stock… sont propres à chaque station (voir api/station.php).
   - Une personne d'une seule station y est connectée directement ; une personne mobile choisit à la connexion, puis change
     quand elle veut (pastille en haut à droite, ou menu). Headquarters et administrateurs système ouvrent toutes les stations.
   - La station ouverte est propre à l'onglet du navigateur (sessionStorage) ; un nouvel onglet reprend la dernière utilisée.
   - Changer de station recharge la page : aucune donnée de l'autre station ne reste à l'écran.
   stations/<CODE> = { name, icao, timeZone, active } ; la station principale est celle des Paramètres, elle n'a pas de fiche. */
const STN = { cur: "", list: [], main: null };   // cur : code ouvert ; list : [{code, name, main}] que la personne peut ouvrir ; main : {code, name}
const STN_LS = "st-station", STN_INFO = "st-station-info";
/* modules propres à chaque station (même liste que ST_SCOPED dans api/station.php) */
const STN_SCOPED = new Set(["roster", "handovers", "shiftItems", "chargeLines", "partMoves", "inspections", "stock", "stockTx", "stockLocs", "stockParts", "needs", "situations", "expiries", "contacts", "instructions", "induction",
  "travel", "hotels", "vehicles", "vehEvents", "faults", "driverLogs", "tires", "tools", "links"]);
const ssGet = k => { try { return sessionStorage.getItem(k) || ""; } catch { return ""; } };
const ssSet = (k, v) => { try { v ? sessionStorage.setItem(k, v) : sessionStorage.removeItem(k); } catch { } };

const stnMainCode = () => STN.main ? STN.main.code : (settings().stationCode || "TLV").toUpperCase();
const stnCode = () => STN.cur || stnMainCode();
const stnIsMain = () => stnCode() === stnMainCode();
/* toutes les stations de l'organisme, la principale d'abord */
function stnAll() {
  const m = stnMainCode(), s = settings(), here = stnIsMain();
  return [{ code: m, main: true, active: true, name: here ? s.stationName || "" : (STN.main && STN.main.name) || "", timeZone: here ? s.timeZone || "" : "" },
    ...S.stations.filter(x => x.id !== m).map(x => ({ code: x.id, main: false, active: x.active !== false, name: x.name || "", icao: x.icao || "", timeZone: x.timeZone || "" })).sort((a, b) => (a.name || a.code).localeCompare(b.name || b.code))];
}
const stnMulti = () => S.stations.length > 0 || STN.list.length > 1;
const stnName = c => { const x = stnAll().find(y => y.code === c) || STN.list.find(y => y.code === c); return x && x.name ? x.name : c; };
/* stations que la personne connectée peut ouvrir (un administrateur voit aussitôt une station qu'il vient de créer) */
const stnMine = () => isAdmin() && S.loaded.stations ? stnAll().filter(x => x.active) : STN.list;

/* ---- personnel : stations cochées ; rien de coché = station principale ---- */
const stnOf = p => p && Array.isArray(p.stations) && p.stations.length ? p.stations : [stnMainCode()];
const inStation = (p, c = stnCode()) => stnOf(p).includes(c);
const stnChips = p => p.function === "hq" ? `<span class="chip sm info" title="Headquarters opens every station">All</span>` : stnOf(p).map(c => `<span class="chip sm ${c === stnCode() ? "info" : ""}" title="${esc(stnName(c))}">${esc(c)}</span>`).join(" ");

/* ---- connexion : quelle station ouvrir ? me = réponse de auth/me ; fresh = la personne vient de taper son code ---- */
async function stnConnect(me, fresh) {
  if (me && Array.isArray(me.stations)) { STN.list = me.stations; STN.main = me.mainStation || null; lsSet(STN_INFO, JSON.stringify({ list: STN.list, main: STN.main })); }
  else { try { const o = JSON.parse(lsGet(STN_INFO) || "null"); if (o) { STN.list = o.list || []; STN.main = o.main || null; } } catch { } }   // hors ligne
  if (!me && !STN.list.length) return;
  if (!STN.list.length) { await stnGate(true); return; }
  const has = c => STN.list.some(x => x.code === c), url = (new URLSearchParams(location.search).get("station") || "").toUpperCase(), last = ssGet(STN_LS) || lsGet(STN_LS);
  let c = "";
  if (STN.list.length === 1) c = STN.list[0].code;
  else if (has(url)) c = url;
  else if (!fresh && has(last)) c = last;
  else c = await stnGate(false, last);
  stnRemember(c);
}
/* recharge sans « ?station= », qui rouvrirait l'ancienne */
const stnReload = () => location.search ? location.replace(location.pathname + location.hash) : location.reload();
function stnRemember(c) { STN.cur = c; ssSet(STN_LS, c); lsSet(STN_LS, c); }
const stnBtns = (list, cur) => `<div class="stn-list">${list.map(x => `<button type="button" class="stn-btn ${x.code === cur ? "on" : ""}" data-stn="${esc(x.code)}"><b class="mono">${esc(x.code)}</b><span>${esc(x.name || x.code)}</span></button>`).join("")}</div>`;
/* écran de choix après la connexion ; closed : plus aucune station ouverte pour cette personne */
function stnGate(closed, last) {
  return new Promise(resolve => {
    const w = document.createElement("div"); w.className = "keygate";
    w.innerHTML = `<div class="keybox stn-box"><h2>${closed ? "No open station" : "Which station?"}</h2>
      ${closed ? `<p class="small">Your station is closed, or your staff record has no open station. Contact Headquarters.</p>` : `<p class="muted small">You work in several stations. You can change at any time from the top of the page.</p>${stnBtns(STN.list, last)}`}
      <button type="button" class="linkbtn small" data-out>Log out</button></div>`;
    document.body.appendChild(w);
    w.querySelectorAll("[data-stn]").forEach(b => b.onclick = () => { w.remove(); resolve(b.dataset.stn); });
    w.querySelector("[data-out]").onclick = async () => { try { await API.call("POST", "auth/logout", {}); } catch { } lsSet(SESSION_LS, ""); location.reload(); };
    (w.querySelector(".stn-btn.on") || w.querySelector(".stn-btn") || w.querySelector("button")).focus();
  });
}
/* le serveur refuse la station ouverte (droits retirés, station fermée) : on oublie le choix et on recommence */
function stnLost() {
  if (!STN.cur) return;
  STN.cur = ""; ssSet(STN_LS, ""); lsSet(STN_LS, "");
  stnReload();
}

/* ---- changer de station ---- */
const stnPill = () => !SERVER || !ME || !stnMulti() ? "" : stnMine().length > 1
  ? `<button class="stn-pill" data-a="stn-open" aria-haspopup="dialog" title="Change station">📍 <b class="mono">${esc(stnCode())}</b> <span class="stn-n">${esc(stnName(stnCode()))}</span> ▾</button>`
  : `<span class="stn-pill" title="Your station">📍 <b class="mono">${esc(stnCode())}</b> <span class="stn-n">${esc(stnName(stnCode()))}</span></span>`;
ACTIONS["stn-open"] = () => {
  const m = modal(`${mHead("Open a station")}<div class="body stack">${stnBtns(stnMine(), stnCode())}
    <div class="hint">Staff, customers and aircraft are shared by all stations. The roster, shifts, tools, vehicles, parts and stock are those of the station you open.</div><div class="err" id="stn-err"></div></div>
    <footer>${isAdmin() ? `<div class="left"><button class="btn" data-a="stn-manage">Manage stations</button></div>` : ""}<button class="btn" data-close>Close</button></footer>`, "sm");
  m.querySelectorAll("[data-stn]").forEach(b => b.onclick = async () => {
    if (b.dataset.stn === stnCode()) return closeModal();
    b.disabled = true; try { await stnSwitch(b.dataset.stn); } catch (e) { m.querySelector("#stn-err").textContent = tr(e.message); b.disabled = false; } });
};
ACTIONS["stn-manage"] = () => { closeModal(); location.hash = "#parametres"; setTimeout(() => document.getElementById("stn-card")?.scrollIntoView({ block: "start" }), 300); };
async function stnSwitch(code) {
  if (API && API.pending && API.pending()) { try { await API.refresh(); } catch { } if (API.pending()) throw new Error("Some changes are still waiting to be sent. Try again once you are back online."); }
  if (S.offline) throw new Error("You are offline: the other station can only be opened with a connection.");
  stnRemember(code);
  try { if (API && API.forgetOffline) await API.forgetOffline(); } catch { }
  stnReload();
}
/* lien vers une page dans un nouvel onglet (Station Wall, FIDS) : garde la station de cet onglet */
const stnHref = hash => (stnMulti() ? `?station=${encodeURIComponent(stnCode())}` : "") + hash;

/* ---- gestion des stations (Paramètres ; Headquarters et administrateur système) ---- */
const stnPeople = c => S.staff.filter(p => p.active !== false && inStation(p, c)).length;
function stnCard() {
  if (!SERVER || !isAdmin()) return "";
  return `<div class="panel" id="stn-card" style="max-width:820px;margin-bottom:16px"><div class="pad stack"><div class="row-sb"><h3 class="np">Stations</h3><button class="btn sm primary" data-a="stn-form" ${dis()}>Add a station</button></div>
    <div class="muted small">Each station has its own roster, shifts, tools, vehicles, parts and stock. Staff, customers and aircraft are shared. Tick each person's stations in their staff record.</div>
    ${stnAll().map(x => `<div class="list-row"><span><b class="mono">${esc(x.code)}</b> ${esc(x.name)}${x.main ? ` <span class="chip sm">Main station</span>` : ""}${x.active ? "" : ` <span class="chip sm warn">Closed</span>`}${x.code === stnCode() ? ` <span class="chip sm info">Open now</span>` : ""}
      <span class="muted small"> · ${stnPeople(x.code)} staff${x.timeZone ? " · " + esc(x.timeZone) : ""}</span></span>
      <span class="row-g">${x.active && x.code !== stnCode() ? `<button class="btn sm" data-a="stn-go" data-id="${esc(x.code)}">Open</button>` : ""}${x.main ? "" : `<button class="btn sm" data-a="stn-form" data-id="${esc(x.code)}" ${dis()}>Edit</button>`}</span></div>`).join("")}</div></div>`;
}
ACTIONS["stn-go"] = async el => { try { await stnSwitch(el.dataset.id); } catch (e) { toast(tr(e.message)); } };
ACTIONS["stn-form"] = el => {
  const x = S.stations.find(s => s.id === el.dataset.id), isNew = !x, d = x || { name: "", icao: "", timeZone: "", active: true };
  const m = modal(`${mHead(isNew ? "New station" : "Station " + esc(x.id))}<form><div class="body stack"><div class="fields">
    ${field("sn-code", "Station code (IATA)", isNew ? "" : x.id, { required: true, autofocus: isNew, ph: "LGG", cls: "mono" })}${field("sn-name", "Name", d.name, { required: true, ph: "Liège" })}
    ${field("sn-icao", "ICAO code (weather)", d.icao, { ph: "EBLG", cls: "mono" })}${field("sn-tz", "Time zone (empty = from the station code)", d.timeZone, { ph: "Europe/Brussels" })}</div>
    ${isNew ? "" : `<label class="chk"><input type="checkbox" id="sn-off" ${d.active === false ? "checked" : ""}> Station closed <span class="muted small">(its data is kept, nobody can open it)</span></label>`}
    <div class="err" id="sn-err"></div></div>
    <footer>${isNew ? "" : `<div class="left"><button type="button" class="btn danger" id="sn-del">Delete</button></div>`}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></footer></form>`);
  const err = t => { m.querySelector("#sn-err").textContent = tr(t); }, code = m.querySelector("#sn-code");
  if (!isNew) code.disabled = true;
  code.onchange = () => { const c = code.value = code.value.trim().toUpperCase(), tz = m.querySelector("#sn-tz"); if (!tz.value && STATION_TZ[c]) tz.value = STATION_TZ[c]; };
  /* directement par l'API : un refus du serveur s'affiche dans la fenêtre */
  const send = async (method, body) => { try { await API.call(method, "docs/stations/" + encodeURIComponent(isNew ? code.value : x.id), body); await API.refresh(); return true; } catch (e) { err(e.message); return false; } };
  m.querySelector("form").onsubmit = async e => {
    e.preventDefault(); code.onchange(); const c = code.value, tz = val("sn-tz").trim();
    if (!/^[A-Z0-9]{3,4}$/.test(c)) return err("The station code has 3 or 4 letters or digits (IATA code, e.g. LGG).");
    if (isNew && stnAll().some(s => s.code === c)) return err(`Station ${c} already exists.`);
    if (!tz && !STATION_TZ[c]) return err("Time zone not known for this code: enter it (e.g. Europe/Brussels).");
    if (await send("PUT", Object.assign(strip(d), { name: val("sn-name").trim(), icao: val("sn-icao").trim().toUpperCase(), timeZone: tz, active: !m.querySelector("#sn-off")?.checked }))) { closeModal(); toast("Station saved"); render(true); }
  };
  const del = m.querySelector("#sn-del"); if (del) del.onclick = async () => { if (await send("DELETE")) { closeModal(); toast("Station deleted"); render(true); } };
};

/* ---- personnel mobile : jours déjà planifiés dans une autre station (lus sur le serveur, gardés 1 minute) ---- */
const stnRost = {};
function stnOther(ym) {
  if (!SERVER || !API || !stnMulti() || !staffActive().some(p => stnOf(p).length > 1)) return {};
  const c = stnRost[ym] || (stnRost[ym] = { at: 0, staff: {} });
  if (Date.now() - c.at > 60000 && !S.offline) { c.at = Date.now();
    API.call("GET", "stations/roster?month=" + ym).then(r => { const a = JSON.stringify(c.staff); c.staff = r.staff || {}; if (JSON.stringify(c.staff) !== a) render(); }).catch(() => {}); }
  return c.staff;
}
const stnElse = (sid, date) => ((stnOther(date.slice(0, 7))[sid] || {})[String(+date.slice(8))]) || [];
