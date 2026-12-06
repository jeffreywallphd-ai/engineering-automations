/* Dependency Radar – UI. Depends on engine.js (window.DR) and data.js (window.DR_DATA). */
(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (d) => (d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "—");
  const fmtShort = (d) => (d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "—");
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const SXLSX = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";

  const VIEWS = { board: "Board", timeline: "Timeline", list: "List", impact: "Impact analysis", checks: "Data checks", tests: "Test scenarios", inbox: "Notifications" };
  const FILTER_VIEWS = new Set(["board", "timeline", "list"]);
  const COLUMNS = [["Not Started", "To do"], ["In Progress", "In progress"], ["Complete", "Done"]];
  // A delayed task stays in its normal column (In progress once started, To do otherwise) and is flagged in red.
  // Delays come from the chosen delay set (or a "Delayed" status in an uploaded workbook).
  const setDelay = (id) => state.delays.find((d) => d.fromSet && d.id === id);
  const isDelayed = (t) => !!setDelay(t.id) || t.status === "Delayed";
  const STAGE_COLORS = ["#1d7afc", "#9f6bdc", "#e06c00", "#22a06b", "#e2483d", "#1d9aaa", "#b65c02", "#8590a2"];
  const TEAM_COLORS = ["#0c66e4", "#6e5dc6", "#1f845a", "#c9372c", "#a54800", "#1d7f8c", "#ae4787", "#5e6c84"];
  const TASK_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1" y="1" width="14" height="14" rx="3" fill="#4bade8" stroke="none"/><path d="M4.5 8.2l2.2 2.2 4.8-4.8" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const LINK_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1"/></svg>`;
  const FLAG_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 14.5V2.5M3.5 3h8.5l-2 3 2 3H3.5"/></svg>`;
  const CAL_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3"/></svg>`;

  const state = {
    data: null, model: null, res: null, impact: new Map(), checks: [], noteDeps: [],
    delays: [], delaySet: "", overrides: new Map(), sets: [], useNotes: false, useNotesTests: false, alertFilter: "all", openTest: null, notifs: [], notifiedKey: null, drafts: [], inboxOwner: "", inboxUnread: false,
    view: "board", task: null, q: "", team: "", owners: new Set(), groupBy: "none", impactOnly: false, collapsed: new Set(), hover: null,
  };

  // ------------------------------------------------------------------ helpers
  const initials = (n) => { const p = String(n).trim().split(/\s+/); return ((p[0] || "")[0] + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase(); };
  const teamColor = (team) => TEAM_COLORS[Math.max(0, state.teams.indexOf(team)) % TEAM_COLORS.length];
  const stageColor = (stage) => STAGE_COLORS[Math.max(0, state.stages.indexOf(stage)) % STAGE_COLORS.length];
  const avatar = (t, cls = "") => `<span class="avatar ${cls}" style="--c:${teamColor(t.team)}" title="${esc(t.owner)} · ${esc(t.team)}">${esc(initials(t.owner))}</span>`;
  const epic = (t) => `<span class="epic" style="--c:${stageColor(t.stage)}" title="${esc(t.stage)} ${esc(t.stageName)}">${esc(t.stageName || t.stage)}</span>`;
  const lozenge = (s) => `<span class="lozenge ${esc(String(s).replace(/\s/g, ""))}">${esc(s)}</span>`;
  // Every user-facing task reference is a link showing the ID and the task name.
  const keyLink = (id) => {
    const t = state.model && state.model.tasks.get(String(id));
    return `<button class="key-link" data-task="${esc(id)}" title="Open task ${esc(id)}"><span class="k">${esc(id)}</span>${t ? ` <span class="n">${esc(t.name)}</span>` : ""}</button>`;
  };
  const taskText = (id) => { const t = task(String(id)); return t ? `${id} ${t.name}` : String(id); }; // plain-text version
  let idRegex = null, numericIds = false;
  // Numeric task IDs are linked where text says "task 13"; other IDs are linked wherever they appear.
  const linkIds = (text) => {
    const h = esc(text);
    if (numericIds) return h.replace(/\b([Tt]asks?\s+#?)(\d+)\b/g, (m, w, n) => (state.model.tasks.has(n) ? keyLink(n) : m));
    return idRegex ? h.replace(idRegex, (m) => keyLink(m)) : h;
  };
  const labelU = (id) => (DR.isNum(id) ? "Task " + id : String(id));
  const task = (id) => state.model.tasks.get(id);
  function impactBadge(id, compact) {
    const im = state.impact.get(id); if (!im) return "";
    if (im.kind === "source" && compact && setDelay(id)) return "";
    if (im.kind === "source") return `<span class="badge source" title="Delay simulated on this task">${compact ? "Simulated" : "Simulated delay"} +${im.slip}d</span>`;
    if (im.kind === "will") return `<span class="badge will" title="Will slip because of the simulated delay">+${im.slip}d slip</span>`;
    return `<span class="badge possible" title="Downstream of the delay, but slack absorbs it">${compact ? "Absorbed" : "Absorbed by slack"}</span>`;
  }

  // ------------------------------------------------------------------ status changes (board drag, task panel, reset)
  // Changes are kept in this browser only; the workbook is never edited.
  const STATUS_LABEL = { "Not Started": "To do", "In Progress": "In progress", "Complete": "Done" };
  const storeKey = () => "dr-status:" + ((state.data && state.data.source) || "workbook");
  function saveOverrides() { try { localStorage.setItem(storeKey(), JSON.stringify([...state.overrides])); } catch (e) { /* storage unavailable */ } }
  function readOverrides() { try { return new Map(JSON.parse(localStorage.getItem(storeKey()) || "[]")); } catch (e) { return new Map(); } }
  function applyStatus(t, st) {
    if (!t.orig) t.orig = { status: t.status, as: t.as, af: t.af, pct: t.pct };
    const o = t.orig;
    if (!st || st === o.status) { Object.assign(t, { status: o.status, as: o.as, af: o.af, pct: o.pct }); return; }
    t.status = st;
    if (st === "Not Started") Object.assign(t, { as: null, af: null, pct: 0 });
    else if (st === "In Progress") Object.assign(t, { as: o.as || t.bs, af: null, pct: o.status === "In Progress" ? o.pct : 0 });
    else if (st === "Complete") Object.assign(t, { as: o.as || t.bs, af: o.af || t.bf, pct: 1 });
  }
  // "Late start" is about the workbook's own statuses, so skip it for tasks the user moved on the board.
  const computeChecks = (m) => DR.dataChecks(m).filter((c) => !(c.type === "Late start" && state.overrides.has(c.task)));
  function afterStatusChange() {
    saveOverrides();
    state.checks = computeChecks(state.model);
    state.noteDeps = DR.noteDependencies(state.model);
    $$("#taskSelect option").forEach((o) => { const t = task(o.value); if (t) o.disabled = t.status === "Complete"; });
    rerender(); renderCounts();
  }
  function setStatus(id, st) {
    const t = task(id); if (!t || t.status === st) return;
    applyStatus(t, st);
    if (t.status === t.orig.status) state.overrides.delete(id); else state.overrides.set(id, st);
    afterStatusChange();
    toast(`${taskText(id)} moved to ${STATUS_LABEL[st] || st}.`);
  }

  // ------------------------------------------------------------------ data loading
  function load(data) {
    state.data = data;
    const m = state.model = DR.buildModel(data);
    state.baseModel = DR.buildModel(data); // untouched copy for scoring the test scenarios
    state.overrides = readOverrides();
    for (const [id, st] of [...state.overrides]) { if (m.tasks.has(id)) applyStatus(m.tasks.get(id), st); else state.overrides.delete(id); }
    state.delays = []; state.delaySet = ""; // start on schedule: nothing is delayed until a delay set is chosen
    state.sets = DR.delaySets(data, m);
    state.notifs = readNotifs(); state.notifiedKey = null; state.drafts = []; notifsChanged();
    state.openTest = null; state.task = null; state.owners.clear(); state.team = ""; state.q = ""; $("#q").value = "";
    state.teams = [...new Set([...m.tasks.values()].map((t) => t.team))].sort();
    state.stages = [...new Set([...m.tasks.values()].map((t) => t.stage))].sort();
    state.checks = computeChecks(m);
    state.noteDeps = DR.noteDependencies(m);
    const ids = [...m.tasks.keys()].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    idRegex = ids.length ? new RegExp(ids.join("|"), "g") : null;
    numericIds = ids.length > 0 && [...m.tasks.keys()].every(DR.isNum);

    $("#projName").textContent = m.project; $("#crumbProject").textContent = m.project;
    $("#projIcon").textContent = initials(m.project);
    $("#asOf").textContent = `Status date ${fmt(m.asOf)}`;
    $("#sourceName").textContent = `Data: ${data.source || "uploaded workbook"}`;
    document.title = `${m.project} · Dependency Radar`;
    fillControls();
    recompute();
    renderCounts();
    route();
  }

  function fillControls() {
    const m = state.model;
    const byStage = {};
    for (const t of m.tasks.values()) (byStage[t.stage + " " + t.stageName] = byStage[t.stage + " " + t.stageName] || []).push(t);
    $("#taskSelect").innerHTML = Object.keys(byStage).sort().map((st) =>
      `<optgroup label="${esc(st)}">` + byStage[st].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })).map((t) =>
        `<option value="${esc(t.id)}" ${t.status === "Complete" ? "disabled" : ""}>${esc(t.id)} – ${esc(t.name)}${t.status === "Complete" ? " (done)" : ""}</option>`).join("") + "</optgroup>").join("");
    const firstOpen = [...m.tasks.values()].find((t) => t.status !== "Complete");
    if (firstOpen) $("#taskSelect").value = firstOpen.id;
    $("#scenarioSelect").innerHTML = `<option value="">Choose scenario…</option>` + (state.data.scenarios || []).map((s) =>
      `<option value="${esc(s["Scenario ID"])}">Scenario ${esc(s["Scenario ID"])} – ${esc(s["Scenario"])}</option>`).join("");
    $("#teamFilter").innerHTML = `<option value="">All teams</option>` + state.teams.map((t) => `<option>${esc(t)}</option>`).join("");
    const owners = new Map(); for (const t of m.tasks.values()) if (!owners.has(t.owner)) owners.set(t.owner, t);
    $("#ownerFilter").innerHTML = [...owners.values()].sort((a, b) => a.team.localeCompare(b.team) || a.owner.localeCompare(b.owner))
      .map((t) => `<button class="avatar" style="--c:${teamColor(t.team)}" data-action="owner" data-owner="${esc(t.owner)}" title="${esc(t.owner)} · ${esc(t.team)}" aria-pressed="false">${esc(initials(t.owner))}</button>`).join("");
    $("#notesCount").textContent = state.noteDeps.length ? `(${state.noteDeps.length} found)` : "(none found)";
  }

  const extraEdges = (on) => (on ? state.noteDeps.map((e) => ({ from: e.from, to: e.to })) : []);

  function recompute() {
    state.res = DR.analyze(state.model, state.delays, { extraEdges: extraEdges(state.useNotes) });
    state.impact = new Map();
    for (const s of state.res.sources) state.impact.set(s.id, { kind: "source", slip: s.slip, src: s });
    for (const a of state.res.alerts) state.impact.set(a.id, { kind: a.level, slip: a.slip, alert: a });
    state.drafts = buildDrafts(state.res);
    autoNotify();
  }

  // ------------------------------------------------------------------ routing
  function route() {
    const h = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
    const [v, ...rest] = h.split("/");
    state.view = VIEWS[v] ? v : "board";
    const t = rest.join("/");
    state.task = t && state.model.tasks.has(t) ? t : null;
    render();
  }
  function go(view, taskId) {
    const h = "#/" + view + (taskId ? "/" + encodeURIComponent(taskId) : "");
    if (location.hash !== h) location.hash = h; else route();
  }
  const openTask = (id) => go(state.view, id);
  window.addEventListener("hashchange", route);

  // ------------------------------------------------------------------ render
  function render() {
    $$(".sidenav nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === state.view));
    $$(".view").forEach((s) => s.classList.toggle("active", s.id === "view-" + state.view));
    $("#viewTitle").textContent = VIEWS[state.view];
    $("#filterBar").hidden = !FILTER_VIEWS.has(state.view);
    $("#groupBy").hidden = state.view !== "board";
    $("#resetTodo").hidden = state.view !== "board";
    $("#restoreStatus").hidden = state.view !== "board" || !state.overrides.size;
    renderSimbar();
    ({ board: renderBoard, timeline: renderTimeline, list: renderList, impact: renderImpact, checks: renderChecks, tests: renderTests, inbox: renderInbox })[state.view]();
    renderDrawer();
  }
  function rerender() { recompute(); render(); }

  function renderCounts() {
    const bad = state.checks.filter((c) => c.severity !== "info").length;
    $("#checksCount").textContent = bad || ""; $("#checksCount").className = "count " + (bad ? "bad" : "");
    const results = DR.scoreScenarios(state.baseModel, state.data, // always the workbook as-is: the answer key assumes its statuses
      { extraEdges: extraEdges(state.useNotesTests) });
    state.testResults = results;
    const pass = results.filter((r) => r.verdict === "Pass").length;
    $("#testsCount").textContent = results.length ? `${pass}/${results.length}` : "";
    $("#testsCount").className = "count " + (results.some((r) => r.verdict === "Fail") ? "bad" : "ok");
  }

  // ------------------------------------------------------------------ simulation bar (visible everywhere)
  // Showcase picker: start on schedule, or apply one of the workbook's delay sets
  function setPicker() {
    if (!state.sets.length) return "";
    return `<span class="label muted-label">Try a delay:</span><div class="seg showcase" role="group" aria-label="Delay options"><button data-action="delaySet" data-set="" class="${state.delays.length ? "" : "active"}">On schedule</button>` +
      state.sets.map((s) => `<button data-action="delaySet" data-set="${esc(s.id)}" class="${state.delaySet === s.id ? "active" : ""}" title="${esc(s.delays.map((d) => `${taskText(d.id)}: ${d.type === "start" ? "starts" : "finishes"} +${d.days}d`).join("; "))}">${esc(s.name)}</button>`).join("") + `</div>`;
  }

  function renderSimbar() {
    const bar = $("#simbar"), r = state.res;
    const picker = setPicker();
    if (!state.delays.length) {
      bar.className = "simbar";
      bar.innerHTML = picker + `<span class="muted">Everything is on schedule. Pick a delay option, or open a task and choose <b>Simulate delay</b>.</span>`;
      return;
    }
    const will = r.alerts.filter((a) => a.level === "will").length;
    bar.className = "simbar on";
    bar.innerHTML = picker + `<span class="label">${state.delays.every((d) => d.fromSet) ? "Delayed" : "Simulating"}</span>
      <div class="chips">${state.delays.map((d) => `<span class="chip" data-task="${esc(d.id)}" title="Open task ${esc(taskText(d.id))}"><span class="k">${esc(d.id)}</span> <span class="n">${esc(task(d.id) ? task(d.id).name : "")}</span> <b>${d.type === "start" ? "starts " : ""}+${d.days}d</b></span>`).join("")}</div>
      <span class="sum">${plural(r.alerts.length, "task")} affected · <span class="w">${will} will slip</span> · finish ${r.finishSlip ? `<span class="w">+${r.finishSlip} workdays</span>` : "unchanged"}</span>
      ${state.view === "impact" ? "" : `<button class="btn small ghost" data-action="goImpact">View impact</button>`}
      <button class="btn small ghost" data-action="clearDelays">Clear</button>`;
  }

  // ------------------------------------------------------------------ filters
  function matches(t) {
    if (state.team && t.team !== state.team) return false;
    if (state.owners.size && !state.owners.has(t.owner)) return false;
    if (state.impactOnly && !state.impact.has(t.id)) return false;
    const q = state.q.trim().toLowerCase();
    if (q && ![t.id, t.name, t.desc, t.owner, t.team, t.stageName, t.notes].join(" ").toLowerCase().includes(q)) return false;
    return true;
  }
  function syncFilterUI() {
    $("#impactOnly").setAttribute("aria-pressed", state.impactOnly);
    $("#ownerFilter").classList.toggle("has-sel", state.owners.size > 0);
    $$("#ownerFilter .avatar").forEach((b) => { const on = state.owners.has(b.dataset.owner); b.classList.toggle("sel", on); b.setAttribute("aria-pressed", on); });
    $("#teamFilter").value = state.team; $("#groupBy").value = state.groupBy;
    $("#clearFilters").hidden = !(state.q || state.team || state.owners.size || state.impactOnly);
  }
  const sortTasks = (arr) => arr.sort((a, b) => (a.bs - b.bs) || a.id.localeCompare(b.id, undefined, { numeric: true }));

  // ------------------------------------------------------------------ board
  function renderBoard() {
    syncFilterUI();
    const all = sortTasks([...state.model.tasks.values()]);
    const vis = all.filter(matches);
    let groups;
    if (state.groupBy === "stage") groups = state.stages.map((s) => ({ key: "stage:" + s, head: () => { const t = all.find((x) => x.stage === s); return `${epic(t)} <span>${esc(s)}</span>`; }, tasks: vis.filter((t) => t.stage === s) }));
    else if (state.groupBy === "team") groups = state.teams.map((tm) => ({ key: "team:" + tm, head: () => `<span class="avatar" style="--c:${teamColor(tm)}">${esc(initials(tm))}</span> <span>${esc(tm)}</span>`, tasks: vis.filter((t) => t.team === tm) }));
    else groups = [{ key: "all", head: null, tasks: vis }];
    groups = groups.filter((g) => g.tasks.length || !g.head);

    const known = new Set(COLUMNS.map((c) => c[0]));
    const colOf = (t) => (t.status === "Complete" ? "Complete" : isDelayed(t) ? (t.as ? "In Progress" : "Not Started") : known.has(t.status) ? t.status : "Not Started");
    let html = "";
    if (!vis.length) html = `<div class="empty-state">No tasks match these filters. <button class="btn link" data-action="clearFilters">Clear filters</button></div>`;
    for (const g of groups) {
      if (!g.tasks.length) continue;
      const nImp = g.tasks.filter((t) => state.impact.has(t.id)).length;
      const collapsed = state.collapsed.has(g.key);
      html += `<div class="lane ${collapsed ? "collapsed" : ""}">`;
      if (g.head) html += `<button class="lane-head" data-action="toggleLane" data-lane="${esc(g.key)}" aria-expanded="${!collapsed}"><span class="caret">▾</span>${g.head()} <span class="lane-meta">${plural(g.tasks.length, "task")}${nImp ? ` · ${nImp} affected` : ""}</span></button>`;
      html += `<div class="cols">` + COLUMNS.map(([st, label]) => {
        const items = g.tasks.filter((t) => colOf(t) === st);
        return `<div class="col" data-col="${esc(st)}"><div class="col-head">${esc(label)} <span class="count">${items.length}</span></div>${items.map(cardHtml).join("") || `<div class="col-empty">No tasks</div>`}</div>`;
      }).join("") + `</div></div>`;
    }
    $("#board").innerHTML = html;
    applyHover();
  }

  // What the owner reported on the Schedule sheet (forecast vs baseline)
  function reportedDelay(t) {
    const d = setDelay(t.id);
    if (d) return d.type === "start"
      ? { text: `starts ${d.days} workdays late (${fmtShort(DR.addWd(t.bs, d.days))})`, title: d.reason || "Reported by the owner" }
      : { text: `finishes ${d.days} workdays late (${fmtShort(DR.addWd(t.bf, d.days))})`, title: d.reason || "Reported by the owner" };
    const startSlip = !t.as && t.fs && t.bs ? DR.wdBetween(t.bs, t.fs) : 0;
    const finSlip = t.ff && t.bf ? DR.wdBetween(t.bf, t.ff) : 0;
    if (startSlip > 0) return { text: `starts ${startSlip} workdays late (${fmtShort(t.fs)})`, title: `Owner reported a later start: ${fmt(t.fs)} instead of ${fmt(t.bs)} (${startSlip} workdays)` };
    if (finSlip > 0) return { text: `finishes ${finSlip} workdays late (${fmtShort(t.ff)})`, title: `Owner reported a later finish: ${fmt(t.ff)} instead of ${fmt(t.bf)} (${finSlip} workdays)` };
    return { text: "reported by owner", title: "Status is Delayed on the Schedule sheet" };
  }

  function cardHtml(t) {
    const im = state.impact.get(t.id), fc = state.res.fc[t.id];
    const finish = t.status === "Complete" ? (t.af || t.bf) : fc.f;
    const slip = t.status === "Complete" ? 0 : DR.wdBetween(t.bf, finish);
    const nP = state.model.preds.get(t.id).length, nS = state.model.succs.get(t.id).length;
    const showProg = (t.status === "In Progress" || t.status === "Delayed") && t.pct > 0;
    const late = isDelayed(t) ? reportedDelay(t) : null;
    return `<div class="issue ${im ? "imp-" + im.kind : ""} ${late ? "delayed" : ""} ${state.task === t.id ? "selected" : ""}" role="button" tabindex="0" draggable="true" data-task="${esc(t.id)}" aria-label="${esc(t.id)} ${esc(t.name)}${late ? ", delayed" : ""}">
      ${late ? `<div class="delay-flag" title="${esc(late.title)}">${FLAG_ICON}<span>Delayed: ${esc(late.text)}</span></div>` : ""}
      <div class="issue-title">${esc(t.name)}</div>
      <div class="issue-tags">${epic(t)}${impactBadge(t.id, true)}${nP + nS ? `<span class="issue-meta" title="Blocked by ${nP} · Blocks ${nS}">${LINK_ICON}${nP}↑ ${nS}↓</span>` : ""}</div>
      ${showProg ? `<div class="progress" title="${Math.round(t.pct * 100)}% complete"><i style="width:${Math.round(t.pct * 100)}%"></i></div>` : ""}
      <div class="issue-foot">
        <span class="issue-key">${TASK_ICON}${esc(t.id)}</span><span class="spacer"></span>
        <span class="issue-meta due ${slip > 0 ? "late" : ""}" title="${t.status === "Complete" ? "Finished" : "Forecast finish"} ${fmt(finish)}${slip > 0 ? ` (baseline ${fmt(t.bf)})` : ""}">${CAL_ICON}${fmtShort(finish)}</span>
        ${avatar(t)}
      </div>
    </div>`;
  }

  // highlight what a hovered/focused card depends on and what waits on it
  function applyHover() {
    $$("#board .issue").forEach((c) => c.classList.remove("rel-pred", "rel-succ", "rel-self"));
    const id = state.hover; if (!id || !state.model.tasks.has(id)) return;
    const preds = new Set(state.model.preds.get(id)), succs = new Set(state.model.succs.get(id));
    $$("#board .issue").forEach((c) => {
      const k = c.dataset.task;
      if (k === id) c.classList.add("rel-self"); else if (preds.has(k)) c.classList.add("rel-pred"); else if (succs.has(k)) c.classList.add("rel-succ");
    });
  }

  // ------------------------------------------------------------------ drawer (task detail)
  function renderDrawer() {
    const d = $("#drawer"), prev = renderDrawer.shown || null;
    renderDrawer.shown = state.task;
    $$("#board .issue").forEach((c) => c.classList.toggle("selected", c.dataset.task === state.task));
    if (!state.task) {
      d.hidden = true; d.innerHTML = "";
      // return focus to the card/row/bar the panel was opened from
      if (prev && d.contains(document.activeElement) === false && (document.activeElement === document.body || !document.activeElement)) {
        const back = $(`.view.active [data-task="${CSS.escape(prev)}"][tabindex]`); if (back) back.focus();
      }
      return;
    }
    // Re-rendering the same task (a filter or status change) keeps scroll position and typed values.
    const keep = prev === state.task && !d.hidden ? { top: d.scrollTop, type: ($("#dType") || {}).value, days: ($("#dDays") || {}).value } : null;
    const m = state.model, t = task(state.task), id = t.id, im = state.impact.get(id), fc = state.res.fc[id];
    const preds = m.preds.get(id), succs = m.succs.get(id);
    const mySims = state.delays.map((x, i) => [x, i]).filter(([x]) => x.id === id);
    const checks = state.checks.filter((c) => c.task === id || c.related === id);
    const fSlip = t.status === "Complete" ? 0 : DR.wdBetween(t.bf, fc.f);

    let impactHtml = "";
    if (im && im.kind === "source") {
      const n = state.res.alerts.length, will = state.res.alerts.filter((a) => a.level === "will").length;
      const sd = setDelay(id);
      impactHtml = `<div class="callout ${sd ? "will" : "source"}"><b class="t">${sd ? `Delayed: ${sd.type === "start" ? "starts" : "finishes"} ${sd.days} workdays late` : "Delay simulated on this task"}</b>${sd && sd.reason ? `<div><i>${esc(sd.reason)}</i></div>` : ""}Finish ${fmt(im.src.baseFinish)} → <b>${fmt(im.src.newFinish)}</b> (+${im.slip} workdays). Across the simulation, ${plural(n, "downstream task")} ${n === 1 ? "is" : "are"} affected and ${will} will slip.
        <div class="row gap wrap" style="margin-top:8px"><button class="btn small ghost" data-action="showAffected">Show affected on board</button><button class="btn small ghost" data-action="goImpact">Open impact analysis</button></div></div>`;
    } else if (im) {
      const a = im.alert, from = task(a.link.from);
      impactHtml = `<div class="callout ${a.level}"><b class="t">${a.level === "will" ? `Will slip +${a.slip} workdays` : "Absorbed by slack: downstream, but the finish doesn't move"}</b>
        ${a.level === "will" ? `Finish ${fmt(a.baseFinish)} → <b>${fmt(a.newFinish)}</b>.` : `Finish stays ${fmt(a.baseFinish)} for now. Watch it if the delay grows.`}
        ${chainHtml(a.chain)}
        <div><b>Why:</b> ${keyLink(a.link.to)} needs <b>${esc(a.link.deliverable)}</b> from ${keyLink(a.link.from)} (${esc(from.team)}). ${linkIds(a.link.why)}</div></div>`;
    }
    const checksHtml = checks.length ? `<div class="callout warn"><b class="t">Data check${checks.length > 1 ? "s" : ""}</b>${checks.map((c) => `<div>${linkIds(c.msg)}</div>`).join("")}</div>` : "";

    let simHtml;
    if (t.status === "Complete") simHtml = `<p class="muted small">Completed tasks can't be delayed.</p>`;
    else simHtml = `${mySims.map(([x, i]) => `<div class="row between" style="margin-bottom:8px"><span>Simulating: ${x.type === "start" ? "starts" : "finishes"} <b>+${x.days}</b> workdays</span><button class="btn small ghost" data-action="removeDelay" data-i="${i}">Remove</button></div>`).join("")}
      <div class="sim-form"><label>Delay type<select id="dType"><option value="finish">Finishes later</option><option value="start" ${t.as ? "disabled" : ""}>Starts later${t.as ? " (already started)" : ""}</option></select></label>
      <label>Workdays<input type="number" id="dDays" min="1" max="${MAX_DAYS}" value="5"></label>
      <button class="btn" data-action="simAdd">Simulate delay</button></div>`;

    const linkRow = (other, deliverable, why) => `<button class="link-row" data-task="${esc(other.id)}">${TASK_ICON.replace("<svg", '<svg width="16" height="16"')}<span class="lt"><span class="mono">${esc(other.id)}</span> ${esc(other.name)}</span>${lozenge(other.status)}
      <span class="ld">${esc(deliverable)}${why ? " — " + esc(why) : ""}</span></button>`;
    const predHtml = preds.map((p) => { const e = m.edgeInfo.get(p + "|" + id); return linkRow(task(p), e ? "Needs: " + e.deliverable : "Listed in Predecessor IDs", e && e.why); }).join("");
    const succHtml = succs.map((s) => { const e = m.edgeInfo.get(id + "|" + s); return linkRow(task(s), e ? "Hands off: " + e.deliverable : "Lists this task as a predecessor", e && e.why); }).join("");
    const noteLinks = state.noteDeps.filter((e) => e.to === id || e.from === id);

    d.hidden = false;
    d.innerHTML = `
      <div class="drawer-head"><div class="crumbs">${epic(t)} / <span class="mono">${esc(id)}</span></div>
        <button class="icon-btn" data-action="closeTask" aria-label="Close task details" title="Close (Esc)"><svg viewBox="0 0 20 20"><path d="M5 5l10 10M15 5L5 15" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg></button></div>
      <h2 class="title">${esc(t.name)}</h2>
      <div class="row gap wrap"><select class="status-select s-${esc(t.status.replace(/\s/g, ""))}" data-status-for="${esc(id)}" aria-label="Status">${COLUMNS.map(([st, label]) => `<option value="${esc(st)}" ${t.status === st ? "selected" : ""}>${esc(label)}</option>`).join("")}${COLUMNS.some(([st]) => st === t.status) ? "" : `<option selected>${esc(t.status)}</option>`}</select> ${impactBadge(id, false)}</div>
      ${impactHtml}${checksHtml}
      <h3>Simulate a delay</h3>${simHtml}
      <h3>Details</h3>
      <dl class="fields">
        <dt>Assignee</dt><dd>${avatar(t, "lg")}<span><b>${esc(t.owner)}</b><br><span class="muted small">${esc(t.role)}</span></span></dd>
        <dt>Team</dt><dd>${esc(t.team)}</dd>
        <dt>Stage</dt><dd>${epic(t)}</dd>
        <dt>Progress</dt><dd><span class="progress" style="width:120px"><i style="width:${Math.round(t.pct * 100)}%"></i></span> ${Math.round(t.pct * 100)}%</dd>
        <dt>Duration</dt><dd>${plural(t.dur, "workday")}</dd>
        <dt>Baseline</dt><dd>${fmt(t.bs)} → ${fmt(t.bf)}</dd>
        ${t.status === "Complete" ? `<dt>Actual</dt><dd>${fmt(t.as)} → ${fmt(t.af)}</dd>` :
          `<dt>Forecast</dt><dd>${fmt(fc.s)} → <b class="${fSlip > 0 ? "due late" : ""}">${fmt(fc.f)}</b>${fSlip > 0 ? ` <span class="badge will">+${fSlip}d</span>` : ""}</dd>`}
      </dl>
      <h3>Description</h3><div class="desc">${esc(t.desc) || '<span class="muted">No description.</span>'}</div>
      ${t.notes ? `<h3>Notes</h3><div class="desc">${linkIds(t.notes)}</div>` : ""}
      <h3>Is blocked by (${preds.length})</h3><div class="links">${predHtml || '<span class="muted">Nothing. This task can start on its own.</span>'}</div>
      <h3>Blocks (${succs.length})</h3><div class="links">${succHtml || '<span class="muted">No downstream tasks.</span>'}</div>
      ${noteLinks.length ? `<h3>Mentioned in Notes only</h3><div class="links">${noteLinks.map((e) => linkRow(task(e.from === id ? e.to : e.from), e.from === id ? "May wait on this task (from its Notes)" : "May be needed by this task (from its Notes)", "Not in Predecessor IDs")).join("")}</div>` : ""}
    `;
    if (keep) {
      d.scrollTop = keep.top;
      if (keep.type && $("#dType") && !$(`#dType option[value="${keep.type}"]`).disabled) $("#dType").value = keep.type;
      if (keep.days && $("#dDays")) $("#dDays").value = keep.days;
    } else {
      d.scrollTop = 0;
      // a newly opened task moves keyboard focus into the panel, unless the user is typing in a filter
      if (!document.activeElement || !document.activeElement.matches("input, select, textarea")) d.querySelector("[data-action=closeTask]").focus({ preventScroll: true });
    }
  }

  // ------------------------------------------------------------------ timeline
  function renderTimeline() {
    syncFilterUI();
    const m = state.model, res = state.res;
    const tasks = [...m.tasks.values()].filter(matches).sort((a, b) => a.stage.localeCompare(b.stage) || (a.bs - b.bs) || a.id.localeCompare(b.id, undefined, { numeric: true }));
    if (!tasks.length) { $("#gantt").innerHTML = `<div class="empty-state">No tasks match these filters.</div>`; $("#legend").innerHTML = ""; return; }
    const dates = []; for (const t of tasks) dates.push(t.bs, t.bf, res.fc[t.id].s, res.fc[t.id].f);
    let min = new Date(Math.min(...dates.filter(Boolean))), max = new Date(Math.max(...dates.filter(Boolean)));
    min = new Date(Date.UTC(min.getUTCFullYear(), min.getUTCMonth(), 1)); max = new Date(Date.UTC(max.getUTCFullYear(), max.getUTCMonth() + 1, 1));
    const rows = []; let last = null;
    for (const t of tasks) { if (t.stage !== last) { rows.push({ stage: t }); last = t.stage; } rows.push({ t }); }
    const W = 1100, L = 260, R = 12, RH = 24, TOP = 40, H = TOP + rows.length * RH + 6;
    const x = (d) => L + ((d - min) / (max - min)) * (W - L - R);
    const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
    const col = { source: css("--source"), will: css("--will"), possible: css("--possible"), done: css("--ok"), other: css("--ok"), delayed: "url(#reportedDelay)" };
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Timeline of baseline and forecast dates">
      <defs><pattern id="reportedDelay" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="${css("--will")}"/><rect width="2.5" height="6" fill="${css("--will-weak")}"/></pattern></defs>`;
    rows.forEach((r, i) => { if (r.stage) s += `<rect class="stage-row" x="0" y="${TOP + i * RH}" width="${W}" height="${RH}"/>`; });
    for (let d = new Date(min); d <= max; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
      s += `<line class="grid" x1="${x(d)}" x2="${x(d)}" y1="${TOP - 6}" y2="${H}"/>`;
      if (d < max) s += `<text class="tick" x="${x(d) + 3}" y="14">${d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })}${d.getUTCMonth() === 0 ? " " + d.getUTCFullYear() : ""}</text>`;
    }
    rows.forEach((r, i) => {
      const y = TOP + i * RH;
      if (r.stage) { s += `<text class="stage-lbl" x="6" y="${y + 16}">${esc((r.stage.stage + " · " + r.stage.stageName).toUpperCase())}</text>`; return; }
      const t = r.t, im = state.impact.get(t.id), late = isDelayed(t);
      // A reported delay that is not being simulated is drawn at the owner's forecast dates.
      const f = late && !im ? { s: t.as || t.fs || t.bs, f: t.ff || t.bf } : res.fc[t.id];
      const kind = late ? "delayed" : im ? im.kind : t.status === "Complete" ? "done" : "other";
      const name = t.name.length > 44 ? t.name.slice(0, 43) + "…" : t.name;
      s += `<g data-task="${esc(t.id)}" tabindex="0" role="button" aria-label="Open task ${esc(t.id)} ${esc(t.name)}"><rect class="hit" x="0" y="${y}" width="${W}" height="${RH}" fill="transparent"/><title>${esc(t.id)} ${esc(t.name)}: forecast ${DR.iso(f.s)} → ${DR.iso(f.f)}, baseline ${DR.iso(t.bs)} → ${DR.iso(t.bf)}${im && im.kind !== "source" ? (im.kind === "will" ? ` (+${im.slip} workdays)` : " (absorbed)") : ""}</title>`;
      s += `<text class="lbl-id" x="14" y="${y + 16}">${esc(t.id)}</text><text x="40" y="${y + 16}" ${(im && im.kind !== "possible") || late ? 'font-weight="700"' : ""} ${late ? `style="fill:${css("--will")}"` : ""}>${late ? "⚑ " : ""}${esc(name)}</text>`;
      s += `<rect x="${x(t.bs)}" y="${y + 17}" width="${Math.max(2, x(DR.addWd(t.bf, 1)) - x(t.bs))}" height="4" rx="1" fill="${css("--bar")}"/>`;
      s += `<rect x="${x(f.s)}" y="${y + 5}" width="${Math.max(2, x(DR.addWd(f.f, 1)) - x(f.s))}" height="10" rx="2" fill="${col[kind]}" opacity="${kind === "done" ? 0.4 : 0.95}"${kind === "delayed" ? ` stroke="${css("--will")}"` : ""}/></g>`;
    });
    if (m.asOf) s += `<line x1="${x(m.asOf)}" x2="${x(m.asOf)}" y1="${TOP - 6}" y2="${H}" stroke="${css("--text")}" stroke-dasharray="3 3"/><text x="${x(m.asOf) + 4}" y="${TOP - 10}" font-weight="700">Status date ${fmtShort(m.asOf)}</text>`;
    $("#gantt").innerHTML = s + `</svg>`;
    const stripes = `repeating-linear-gradient(45deg, ${css("--will")} 0 4px, ${css("--will-weak")} 4px 6px)`;
    $("#legend").innerHTML = [["⚑ Delayed", stripes], ["Simulated delay", col.source], ["Will slip", col.will], ["Absorbed", col.possible], ["On schedule", col.other], ["Done", `color-mix(in srgb, ${col.done} 40%, transparent)`], ["Baseline", css("--bar")]]
      .map(([l, c]) => `<span><i style="background:${c}"></i>${l}</span>`).join("");
  }

  // ------------------------------------------------------------------ list
  function renderList() {
    syncFilterUI();
    const m = state.model;
    const rows = sortTasks([...m.tasks.values()].filter(matches));
    $("#listTable").innerHTML = `<thead><tr><th>ID</th><th>Summary</th><th>Status</th><th>Assignee</th><th>Stage</th><th>Blocked by</th><th>Baseline finish</th><th>Forecast finish</th><th>Impact</th></tr></thead><tbody>` +
      (rows.map((t) => {
        const f = t.status === "Complete" ? (t.af || t.bf) : state.res.fc[t.id].f, slip = t.status === "Complete" ? 0 : DR.wdBetween(t.bf, f);
        return `<tr class="clickable" tabindex="0" data-task="${esc(t.id)}" aria-label="Open task ${esc(t.id)} ${esc(t.name)}"><td class="nowrap"><span class="issue-key">${TASK_ICON}${esc(t.id)}</span></td><td>${esc(t.name)}</td><td>${lozenge(t.status)}</td>
          <td><span class="who">${avatar(t)}${esc(t.owner)}</span></td><td>${epic(t)}</td><td class="nowrap">${m.preds.get(t.id).map(keyLink).join("<br>") || '<span class="muted">—</span>'}</td>
          <td class="nowrap">${fmt(t.bf)}</td><td class="nowrap ${slip > 0 ? "due late" : ""}">${fmt(f)}</td><td>${impactBadge(t.id, true)}</td></tr>`;
      }).join("") || `<tr><td colspan="9"><div class="empty-state">No tasks match these filters.</div></td></tr>`) + `</tbody>`;
    const deps = [];
    for (const t of m.tasks.values()) for (const p of m.preds.get(t.id)) deps.push([p, t.id, m.edgeInfo.get(p + "|" + t.id)]);
    $("#depTable").innerHTML = `<thead><tr><th>From</th><th>To</th><th>Supplying → receiving team</th><th>Handoff deliverable</th><th>Why it matters</th></tr></thead><tbody>` +
      deps.map(([a, b, e]) => `<tr><td>${keyLink(a)}</td><td>${keyLink(b)}</td><td>${esc(task(a).team)} → ${esc(task(b).team)}</td><td>${esc(e ? e.deliverable : "—")}</td><td>${esc(e ? e.why : "Not described")}</td></tr>`).join("") + `</tbody>`;
  }

  // ------------------------------------------------------------------ impact
  const kpi = (v, l, cls) => `<div class="kpi ${cls}"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`;
  function chainHtml(chain) {
    const srcIds = new Set(state.res.sources.map((s) => s.id));
    const notesEdges = new Set(extraEdges(state.useNotes).map((e) => e.from + "|" + e.to));
    return `<div class="chain">` + chain.map((id, i) => {
      const n = notesEdges.has(chain[i - 1] + "|" + id);
      return (i ? `<span class="arrow ${n ? "notes" : ""}" title="${n ? "Dependency found in Notes" : "Finish-to-start dependency"}">→</span>` : "") +
        `<button class="node ${srcIds.has(id) ? "src" : i === chain.length - 1 ? "end" : ""}" data-task="${esc(id)}" title="Open task ${esc(taskText(id))}"><span class="k">${esc(id)}</span> ${esc(task(id).name)}</button>`;
    }).join("") + `</div>`;
  }

  function renderImpact() {
    const m = state.model, res = state.res;
    $("#delayList").innerHTML = state.delays.length ? state.delays.map((d, i) => `<li><span>${keyLink(d.id)}<br>${d.type === "start" ? "starts" : "finishes"} <b>+${d.days}</b> workdays</span>
        <button class="rm" title="Remove" aria-label="Remove delay on ${esc(d.id)}" data-action="removeDelay" data-i="${i}">×</button></li>`).join("")
      : `<li class="empty">No delays yet. Add one above, or pick an option under <b>Try a delay</b> at the top.</li>`;
    $("#useNotes").checked = state.useNotes;
    const will = res.alerts.filter((a) => a.level === "will"), poss = res.alerts.filter((a) => a.level === "possible");
    const owners = new Set(res.alerts.map((a) => a.task.owner));
    $("#kpis").innerHTML = [
      kpi(res.alerts.length, "Downstream tasks possibly affected", ""),
      kpi(will.length, "Will slip", will.length ? "will" : ""),
      kpi(poss.length, "Absorbed by slack", poss.length ? "possible" : ""),
      kpi(res.finishSlip ? `+${res.finishSlip}` : "0", `Project finish (workdays) · ${fmt(res.lastNew)}`, res.finishSlip ? "will" : "ok"),
      kpi(Object.keys(res.teams).length, `Teams to notify · ${plural(owners.size, "owner")}`, ""),
    ].join("");
    $("#warnings").innerHTML = res.warnings.map((w) => `<div class="warn-box">${linkIds(w)}</div>`).join("");
    $$("#alertFilter button").forEach((b) => b.classList.toggle("active", b.dataset.f === state.alertFilter));
    const list = res.alerts.filter((a) => state.alertFilter === "all" || a.level === state.alertFilter);
    let html;
    if (!state.delays.length) html = `<div class="empty-state">Enter a delay to see which downstream tasks may be affected.</div>`;
    else {
      html = res.sources.map((s) => { const t = s.task, what = [s.startDelay ? `start +${s.startDelay}` : "", s.finishDelay ? `finish +${s.finishDelay}` : ""].filter(Boolean).join(", ");
        return `<div class="alert source"><div class="alert-head"><div class="alert-title">${keyLink(t.id)}</div><span class="badge source">Simulated · ${esc(what)} workdays</span></div>
          <div class="meta">Finish ${fmt(s.baseFinish)} → <b>${fmt(s.newFinish)}</b> (+${s.slip}) · ${avatar(t)} <b>${esc(t.owner)}</b>, ${esc(t.team)}</div>${(setDelay(t.id) || {}).reason || t.notes ? `<div class="meta"><i>${linkIds((setDelay(t.id) || {}).reason || t.notes)}</i></div>` : ""}</div>`; }).join("");
      if (!res.alerts.length) html += `<div class="empty-state">No downstream tasks depend on the delayed task${res.sources.length > 1 ? "s" : ""}, so nothing else is affected.</div>`;
      else html += list.map((a) => { const from = task(a.link.from);
        return `<div class="alert ${a.level}"><div class="alert-head"><div class="alert-title">${keyLink(a.id)}</div>${impactBadge(a.id, false)}</div>
          <div class="meta">${a.level === "will" ? `Finish ${fmt(a.baseFinish)} → <b>${fmt(a.newFinish)}</b>` : `Finish stays ${fmt(a.baseFinish)}`} · ${a.hops === 1 ? "direct dependency" : `${a.hops} links downstream`} · ${avatar(a.task)} <b>${esc(a.task.owner)}</b> (${esc(a.task.team)}) ${a.crossTeam ? `<span class="badge team">cross-team</span>` : ""}</div>
          ${chainHtml(a.chain)}
          <div class="why"><b>Why:</b> ${keyLink(a.link.to)} needs <b>${esc(a.link.deliverable)}</b> from ${keyLink(a.link.from)} (${esc(from.team)}). ${linkIds(a.link.why)}</div></div>`; }).join("") || `<div class="empty-state">No alerts in this filter.</div>`;
    }
    $("#alerts").innerHTML = html;
    renderNotifications();
  }

  // ------------------------------------------------------------------ notification inbox (in-app; kept in this browser)
  // Notifications are sent automatically when a simulated delay affects downstream tasks. Nothing leaves the browser.
  const NOTIF_MAX = 200;
  const notifKey = () => "dr-notifs:" + ((state.data && state.data.source) || "workbook");
  function readNotifs() { try { return JSON.parse(localStorage.getItem(notifKey()) || "[]"); } catch (e) { return []; } }
  function saveNotifs() { try { localStorage.setItem(notifKey(), JSON.stringify(state.notifs.slice(0, NOTIF_MAX))); } catch (e) { /* storage unavailable */ } }
  const simKey = () => JSON.stringify([state.delays, state.useNotes]);
  function notifsChanged() {
    saveNotifs();
    const unread = state.notifs.filter((n) => !n.read).length;
    for (const el of [$("#inboxCount"), $("#bellCount")]) { el.textContent = unread || ""; el.className = (el.id === "bellCount" ? "bell-count " : "count ") + (unread ? "bad" : ""); }
    $("#bell").setAttribute("aria-label", `Notifications${unread ? `, ${unread} unread` : ""}`);
  }
  // Every time the simulated delays change and downstream tasks are affected, each affected owner gets a notification.
  // A prototype stand-in for email: a real version would send these through a mail server.
  function autoNotify() {
    state.justNotified = 0;
    const key = simKey();
    if (key === state.notifiedKey) return;
    state.notifiedKey = key; // remember the state even when no one is affected, so returning to a delay notifies again
    if (!state.delays.length || !state.drafts.length) return;
    const at = new Date().toISOString(), srcIds = state.res.sources.map((s) => s.id);
    const title = srcIds.length === 1 ? `Delay on ${taskText(srcIds[0])}` : `${srcIds.length} delayed tasks`;
    const fresh = state.drafts.map((d, i) => ({ id: Date.now() + "-" + i, at, owner: d.owner, team: d.team, read: false,
      title: `${title} ${srcIds.length === 1 ? "affects" : "affect"} ${d.tasks.length} of your tasks`, body: d.msg, tasks: d.tasks, sources: srcIds }));
    state.notifs = fresh.concat(state.notifs).slice(0, NOTIF_MAX);
    state.justNotified = fresh.length;
    notifsChanged();
  }
  const notifiedNote = () => (state.justNotified ? ` ${plural(state.justNotified, "owner")} notified.` : "");

  function renderInbox() {
    const owners = [...new Set(state.notifs.map((n) => n.owner))].sort();
    if (state.inboxOwner && !owners.includes(state.inboxOwner)) state.inboxOwner = "";
    const unreadOf = (o) => state.notifs.filter((n) => !n.read && (!o || n.owner === o)).length;
    $("#inboxOwner").innerHTML = `<option value="">Everyone (${unreadOf("")} unread)</option>` + owners.map((o) => `<option value="${esc(o)}" ${o === state.inboxOwner ? "selected" : ""}>${esc(o)} (${unreadOf(o)} unread)</option>`).join("");
    $("#inboxUnread").setAttribute("aria-pressed", state.inboxUnread);
    const list = state.notifs.filter((n) => (!state.inboxOwner || n.owner === state.inboxOwner) && (!state.inboxUnread || !n.read));
    const when = (iso) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    $("#inboxList").innerHTML = list.map((n) => `<details class="notif ${n.read ? "" : "unread"}" data-notif="${esc(n.id)}">
        <summary><span class="dot" aria-label="${n.read ? "Read" : "Unread"}"></span>${avatar(n)}<span class="nt"><b>${esc(n.owner)}</b> <span class="muted">${esc(n.team)}</span><br>${esc(n.title)}</span><span class="muted small nowrap">${esc(when(n.at))}</span></summary>
        <div class="notif-body"><div class="row gap wrap">Your tasks: ${n.tasks.map(keyLink).join(" ")}</div><pre>${esc(n.body)}</pre>
        <div class="row gap wrap"><button class="btn small ghost" data-action="toggleRead" data-id="${esc(n.id)}">Mark as ${n.read ? "unread" : "read"}</button><button class="btn small ghost" data-action="deleteNotif" data-id="${esc(n.id)}">Delete</button></div></div></details>`).join("")
      || `<div class="empty-state">${state.notifs.length ? "No notifications match this filter." : "No notifications yet. When a delay affects downstream tasks, its owners are notified here automatically."}</div>`;
  }
  // opening a notification marks it read
  $("#inboxList").addEventListener("toggle", (e) => {
    const d = e.target.closest("details.notif"); if (!d || !d.open) return;
    const n = state.notifs.find((x) => x.id === d.dataset.notif); if (!n || n.read) return;
    n.read = true; d.classList.remove("unread"); notifsChanged();
  }, true);
  $("#inboxOwner").addEventListener("change", (e) => { state.inboxOwner = e.target.value; renderInbox(); });
  $("#inboxUnread").addEventListener("click", () => { state.inboxUnread = !state.inboxUnread; renderInbox(); });
  $("#inboxReadAll").addEventListener("click", () => { state.notifs.forEach((n) => { if (!state.inboxOwner || n.owner === state.inboxOwner) n.read = true; }); notifsChanged(); renderInbox(); });
  $("#inboxClear").addEventListener("click", async () => {
    if (!state.notifs.length) return;
    if (!(await confirmDialog("Delete all notifications?", "This clears the inbox in this browser for everyone. It can't be undone.", "Delete all"))) return;
    state.notifs = []; notifsChanged(); render(); toast("Inbox cleared.");
  });

  // One draft per affected owner: what is delayed, which of their tasks are affected, and the dependency chain.
  function buildDrafts(res) {
    const byOwner = {};
    for (const a of res.alerts) (byOwner[a.task.owner] = byOwner[a.task.owner] || []).push(a);
    const srcTxt = res.sources.map((s) => `${s.id} (${s.task.name}) is forecast to finish ${s.slip ? `${s.slip} workdays late, on ${fmt(s.newFinish)}` : "on time"}`).join("; ");
    return Object.keys(byOwner).map((o) => {
      const al = byOwner[o], t0 = al[0].task;
      const lines = al.map((a) => `• ${labelU(a.id)} ${a.task.name}: ${a.level === "will" ? `may finish ${a.slip} workdays later (${fmt(a.newFinish)} instead of ${fmt(a.baseFinish)})` : "possibly affected, but current slack should absorb it"}.\n   Dependency: ${a.chain.map(taskText).join(" → ")}. Your task needs "${a.link.deliverable}" from ${taskText(a.link.from)}.`).join("\n");
      const msg = `Hi ${o.split(" ")[0]},\n\nHeads-up from Dependency Radar: ${srcTxt}.\n\nYour task${al.length > 1 ? "s" : ""} downstream:\n${lines}\n\nPlease confirm whether this matches what you see. No schedule change will be made until you approve it.`;
      return { owner: o, team: t0.team, t0, tasks: al.map((a) => a.id), msg };
    });
  }

  function renderNotifications() {
    const drafts = state.drafts;
    state.messages = drafts.map((d) => d.msg);
    if (!drafts.length) { $("#notifications").innerHTML = `<p class="muted">${state.delays.length ? "No downstream tasks are affected, so no one was notified." : "Add a delay. Owners of affected tasks are notified automatically."}</p>`; return; }
    $("#notifications").innerHTML = `<p class="muted small">Each owner below was sent this message in the app's <a class="btn link" href="#/inbox">Notifications</a> inbox when the delay was applied.</p>` + drafts.map((d, i) =>
      `<div class="notify"><div class="row between wrap"><span class="who">${avatar(d.t0)}<b>${esc(d.owner)}</b> <span class="muted">${esc(d.t0.role)}, ${esc(d.team)}</span></span>
        <button class="btn small ghost" data-action="copyMsg" data-i="${i}">Copy message</button></div><pre>${esc(d.msg)}</pre></div>`).join("");
  }

  // ------------------------------------------------------------------ checks
  function renderChecks() {
    const sev = { error: ["bad", "Problem"], warn: ["possible", "Check"], info: ["info", "Info"] };
    $("#checks").innerHTML = state.checks.length ? state.checks.map((c) => `<div class="check-item"><span class="badge ${sev[c.severity][0]}">${sev[c.severity][1]}</span>
      <div class="body"><b>${esc(c.type)}</b><div>${linkIds(c.msg)}</div>
      ${c.type === "Possible undeclared dependency" ? `<button class="btn link" data-action="useNotes">${state.useNotes ? "Already used in impact analysis" : "Use Notes dependencies in impact analysis"}</button>` : ""}
      ${c.type === "Starts before predecessor finishes" ? `<span class="muted">If the predecessor finishes as planned, this task can't start until ${fmt(DR.addWd(task(c.related).bf, 1))}.</span>` : ""}</div></div>`).join("")
      : `<div class="empty-state">No data problems found.</div>`;
  }

  // ------------------------------------------------------------------ tests
  function renderTests() {
    const results = state.testResults;
    $("#useNotesTests").checked = state.useNotesTests;
    if (!results.length) { $("#tests").innerHTML = `<div class="empty-state">This workbook has no Scenarios sheet.</div>`; $("#testKpis").innerHTML = ""; return; }
    const sum = (k) => results.reduce((s, r) => s + r[k], 0);
    const pass = results.filter((r) => r.verdict === "Pass").length, part = results.filter((r) => r.verdict === "Partial").length, fail = results.filter((r) => r.verdict === "Fail").length;
    $("#testKpis").innerHTML = [
      kpi(`${pass} / ${part} / ${fail}`, "Pass / partial / fail", fail ? "bad" : "ok"),
      kpi(`${sum("hits")}/${sum("expected")}`, "Expected impacts flagged", sum("hits") === sum("expected") ? "ok" : "bad"),
      kpi(sum("falseAlerts"), "False alerts", sum("falseAlerts") ? "bad" : "ok"),
      kpi(sum("expectedMisses"), "Missed impacts (hidden dependencies)", sum("expectedMisses") ? "possible" : "ok"),
      kpi(`${sum("slipOk")}/${sum("slipTotal")}`, "Slip amount matches key", sum("slipOk") === sum("slipTotal") ? "ok" : "possible"),
    ].join("");
    const vb = { Pass: "ok", Partial: "possible", Fail: "bad" };
    $("#tests").innerHTML = `<div class="table-wrap"><table><thead><tr><th>ID</th><th>Scenario</th><th>Delay entered</th><th class="num">Expected</th><th class="num">Hits</th><th class="num">Misses</th><th class="num">False alerts</th><th class="num">Slip match</th><th>Result</th><th></th></tr></thead><tbody>` +
      results.map((r) => `<tr class="test-row" tabindex="0" aria-expanded="${state.openTest === r.id}" data-action="toggleTest" data-id="${esc(r.id)}"><td class="mono nowrap">${state.openTest === r.id ? "▾" : "▸"} ${esc(r.id)}</td>
        <td><b>${esc(r.sc["Scenario"])}</b><div class="muted">${esc(r.sc["Type"])}</div></td><td>${linkIds(r.sc["Delay Entered"])}</td>
        <td class="num">${r.expected}</td><td class="num">${r.hits}</td><td class="num">${r.misses + r.expectedMisses}${r.expectedMisses ? " *" : ""}</td><td class="num">${r.falseAlerts}</td>
        <td class="num">${r.slipOk}/${r.slipTotal}</td><td><span class="badge ${vb[r.verdict]}">${r.verdict}</span></td>
        <td>${r.delays && r.delays.length ? `<button class="btn small ghost" data-action="openScenario" data-id="${esc(r.id)}">Simulate</button>` : ""}</td></tr>` +
        (state.openTest === r.id ? `<tr class="test-detail"><td colspan="10">${testDetail(r)}</td></tr>` : "")).join("") + `</tbody></table></div>
      <p class="muted">* Expected miss: the answer key says an IDs-only tool cannot see this impact. Turn on "Also use dependencies found in task Notes" to test the Notes scan.</p>`;
  }
  function testDetail(r) {
    const kb = { hit: ["ok", "Hit"], miss: ["bad", "Miss"], "expected-miss": ["possible", "Expected miss"], false: ["bad", "False alert"], bonus: ["ok", "Caught via Notes"] };
    return `<p><b>What a correct tool should do:</b> ${linkIds(r.sc["What a Correct Tool Should Do"])}</p>
      <table><thead><tr><th>Task</th><th>Result</th><th class="num">Expected slip</th><th class="num">Tool slip</th><th>Tool's explanation</th><th>Key note</th></tr></thead><tbody>` +
      r.rows.map((x) => `<tr><td>${keyLink(x.task)}</td><td>${x.expected ? `<span class="badge ${x.ok ? "ok" : "bad"}">${esc(x.got)}</span>` : `<span class="badge ${kb[x.kind][0]}">${kb[x.kind][1]}</span>`}
        ${x.a && x.kind === "hit" && !x.ok ? ` <span class="badge possible">slip differs</span>` : ""}</td>
        <td class="num">${x.expectedSlip ?? "—"}</td><td class="num">${x.slip ?? "—"}</td><td>${x.a ? x.a.chain.map(keyLink).join(" → ") : "—"}</td><td>${linkIds(x.note || "")}</td></tr>`).join("") + `</tbody></table>`;
  }

  // ------------------------------------------------------------------ actions
  // Short confirmations fade on their own; errors stay until dismissed (click or ×), up to 15 seconds.
  function toast(msg, isError) {
    const t = $("#toast");
    t.innerHTML = esc(msg) + (isError ? ` <button class="toast-x" aria-label="Dismiss">×</button>` : "");
    t.classList.toggle("error", !!isError); t.setAttribute("role", isError ? "alert" : "status");
    t.classList.add("show"); clearTimeout(toast.h);
    toast.h = setTimeout(() => t.classList.remove("show"), isError ? 15000 : Math.max(2400, msg.length * 45));
  }
  $("#toast").addEventListener("click", (e) => { if ($("#toast").classList.contains("error")) { clearTimeout(toast.h); $("#toast").classList.remove("show"); } });
  // Timeline colours are read from CSS when drawn, so redraw when the system theme changes.
  try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (state.view === "timeline") renderTimeline(); }); } catch (e) { /* old browser */ }
  // Add a delay, replacing any existing delay of the same type on the same task.
  // Editing delays by hand means the chosen delay set no longer applies as-is.
  const MAX_DAYS = 200;
  function readDays(v) {
    const days = Math.round(Number(v));
    if (!(days > 0)) { toast("Enter a positive number of workdays."); return 0; }
    if (days > MAX_DAYS) { toast(`Enter at most ${MAX_DAYS} workdays.`); return 0; }
    return days;
  }
  function addDelay(id, type, days) {
    const i = state.delays.findIndex((d) => d.id === id && d.type === type);
    const prev = i >= 0 ? state.delays[i] : null;
    if (prev) state.delays[i] = Object.assign({}, prev, { days, fromSet: false });
    else state.delays.push({ id, type, days });
    state.delaySet = ""; $("#scenarioSelect").value = ""; rerender();
    const n = state.res.alerts.length, w = state.res.alerts.filter((a) => a.level === "will").length;
    toast(`${prev ? "Updated" : "Simulating"} ${taskText(id)}: ${type === "start" ? "starts" : "finishes"} +${days} workdays. ${plural(n, "task")} affected, ${w} will slip.${notifiedNote()}`);
  }
  function setDelays(d, msg) { state.delays = d; state.delaySet = ""; $("#scenarioSelect").value = ""; rerender(); if (msg) toast(msg); }
  function loadScenario(id) {
    const sc = (state.data.scenarios || []).find((s) => String(s["Scenario ID"]) === String(id)); if (!sc) return false;
    const d = DR.parseDelayText(sc["Delay Entered"], state.model);
    if (!d.length) { toast(`Scenario ${id} is a data check; see Data checks.`); go("checks"); return false; }
    state.delays = d; state.delaySet = ""; recompute(); $("#scenarioSelect").value = id;
    toast(`Scenario ${id} loaded: ${plural(state.res.alerts.length, "task")} affected.${notifiedNote()}`); return true;
  }
  const actions = {
    delaySet: (el) => {
      const set = state.sets.find((x) => x.id === el.dataset.set);
      state.delaySet = set ? set.id : "";
      state.delays = set ? set.delays.map((d) => Object.assign({ fromSet: true }, d)) : [];
      $("#scenarioSelect").value = ""; rerender();
      toast(set ? `${set.name}: ${plural(set.delays.length, "task")} delayed, ${plural(state.res.alerts.length, "task")} affected downstream.${notifiedNote()}` : "Back on schedule.");
    },
    clearDelays: () => setDelays([], "Simulation cleared."),
    goImpact: () => go("impact"),
    // show every affected task: other filters could hide some of them
    showAffected: () => { state.q = ""; $("#q").value = ""; state.team = ""; state.owners.clear(); state.impactOnly = true; go("board"); },
    removeDelay: (el) => { state.delays.splice(+el.dataset.i, 1); state.delaySet = ""; rerender(); if (state.justNotified) toast(`Delay removed.${notifiedNote()}`); },
    closeTask: () => go(state.view),
    toggleLane: (el) => { const k = el.dataset.lane; state.collapsed.has(k) ? state.collapsed.delete(k) : state.collapsed.add(k); renderBoard(); },
    owner: (el) => { const o = el.dataset.owner; state.owners.has(o) ? state.owners.delete(o) : state.owners.add(o); render(); },
    clearFilters: () => { state.q = ""; $("#q").value = ""; state.team = ""; state.owners.clear(); state.impactOnly = false; render(); },
    copyMsg: (el) => { const txt = state.messages[+el.dataset.i]; (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(() => toast("Message copied."), () => toast("Copy failed; select the text instead.", true)); },
    useNotes: () => { state.useNotes = true; rerender(); go("impact"); toast("Notes dependencies are now used in the impact analysis."); },
    toggleTest: (el) => { state.openTest = state.openTest === el.dataset.id ? null : el.dataset.id; renderTests(); },
    openScenario: (el, e) => { e.stopPropagation(); state.useNotes = state.useNotesTests; if (loadScenario(el.dataset.id)) go("impact"); },
    toggleRead: (el) => { const n = state.notifs.find((x) => x.id === el.dataset.id); if (n) { n.read = !n.read; notifsChanged(); renderInbox(); } },
    deleteNotif: (el) => { state.notifs = state.notifs.filter((x) => x.id !== el.dataset.id); notifsChanged(); renderInbox(); },
    simAdd: () => {
      const days = readDays($("#dDays").value); if (!days) return;
      addDelay(state.task, $("#dType").value, days);
    },
  };

  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-action]");
    const t = e.target.closest("[data-task]");
    // the innermost interactive element wins
    if (a && (!t || t.contains(a))) { actions[a.dataset.action](a, e); return; }
    if (t) { e.preventDefault(); openTask(t.dataset.task); }
  });
  document.addEventListener("keydown", (e) => {
    const tag = (e.target.tagName || "").toLowerCase(), typing = tag === "input" || tag === "select" || tag === "textarea";
    if ($("#confirmDialog").open) return; // the dialog handles its own keys (Esc cancels)
    if (e.key === "Escape") { if ($("#sidenav").classList.contains("open")) toggleNav(false); else if (state.task) go(state.view); return; }
    if ((e.key === "Enter" || e.key === " ") && e.target.matches) {
      if (e.target.matches('.issue[data-task], tr[data-task], g[data-task]')) { e.preventDefault(); openTask(e.target.dataset.task); return; }
      if (e.target.matches("tr.test-row")) { e.preventDefault(); actions.toggleTest(e.target); const row = $(`tr.test-row[data-id="${CSS.escape(e.target.dataset.id)}"]`); if (row) row.focus(); return; }
    }
    if (e.key === "/" && !typing && FILTER_VIEWS.has(state.view)) { e.preventDefault(); $("#q").focus(); }
  });

  // board hover / focus → highlight dependencies
  const board = $("#board");
  const setHover = (id) => { if (state.hover === id) return; state.hover = id; applyHover(); };
  board.addEventListener("mouseover", (e) => { const c = e.target.closest(".issue"); setHover(c ? c.dataset.task : null); });
  board.addEventListener("mouseleave", () => setHover(null));
  board.addEventListener("focusin", (e) => { const c = e.target.closest(".issue"); setHover(c ? c.dataset.task : null); });

  // filters
  $("#q").addEventListener("input", (e) => { state.q = e.target.value; render(); });
  $("#teamFilter").addEventListener("change", (e) => { state.team = e.target.value; render(); });
  $("#groupBy").addEventListener("change", (e) => { state.groupBy = e.target.value; render(); });
  $("#impactOnly").addEventListener("click", () => { state.impactOnly = !state.impactOnly; render(); });
  $("#clearFilters").addEventListener("click", () => actions.clearFilters());

  // impact controls
  $("#addDelay").addEventListener("click", () => {
    const id = $("#taskSelect").value; if (!id) { toast("Choose a task."); return; }
    const days = readDays($("#delayDays").value); if (!days) return;
    addDelay(id, $("#delayType").value, days);
  });
  $("#clearDelays").addEventListener("click", () => actions.clearDelays());
  $("#scenarioSelect").addEventListener("change", (e) => { if (loadScenario(e.target.value)) render(); });
  $("#useNotes").addEventListener("change", (e) => { state.useNotes = e.target.checked; rerender(); });
  $("#useNotesTests").addEventListener("change", (e) => { state.useNotesTests = e.target.checked; renderCounts(); renderTests(); });
  $("#alertFilter").addEventListener("click", (e) => { const f = e.target.dataset.f; if (f) { state.alertFilter = f; renderImpact(); } });
  $("#showOnBoard").addEventListener("click", () => actions.showAffected());

  // mobile navigation
  function toggleNav(open) { $("#sidenav").classList.toggle("open", open); $("#scrim").hidden = !open; }
  $("#menuBtn").addEventListener("click", () => toggleNav(true));
  $("#scrim").addEventListener("click", () => toggleNav(false));
  $$(".sidenav nav a").forEach((a) => a.addEventListener("click", () => toggleNav(false)));

  // data source
  $("#resetData").addEventListener("click", async () => {
    if (!(await confirmDialog("Reset to the sample data?", "This reloads the bundled sample workbook and clears any status changes you made on the board. Your workbook file is not changed.", "Reset"))) return;
    state.overrides = new Map(); saveOverrides(); load(window.DR_DATA); toast("Sample data restored."); });

  // status changes from the task panel
  document.addEventListener("change", (e) => { const sel = e.target.closest("[data-status-for]"); if (sel) setStatus(sel.dataset.statusFor, sel.value); });

  // reset / restore statuses
  // in-page confirmation popup (replaces the browser's confirm())
  function confirmDialog(title, body, okLabel) {
    const dlg = $("#confirmDialog");
    $("#confirmTitle").textContent = title; $("#confirmBody").textContent = body; $("#confirmOk").textContent = okLabel || "OK";
    return new Promise((done) => {
      dlg.addEventListener("close", () => done(dlg.returnValue === "ok"), { once: true });
      dlg.returnValue = ""; dlg.showModal(); $("#confirmCancel").focus();
    });
  }
  $("#confirmDialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close("cancel"); }); // click outside to cancel

  $("#resetTodo").addEventListener("click", async () => {
    if (!(await confirmDialog("Move every task to To do?", "Progress and actual dates are cleared in this view. The workbook is not changed, and you can restore its statuses later.", "Reset all"))) return;
    for (const t of state.model.tasks.values()) { applyStatus(t, "Not Started"); if (t.orig.status === "Not Started") state.overrides.delete(t.id); else state.overrides.set(t.id, "Not Started"); }
    afterStatusChange(); toast("All tasks moved to To do.");
  });
  $("#restoreStatus").addEventListener("click", () => {
    for (const t of state.model.tasks.values()) applyStatus(t, null);
    state.overrides.clear(); afterStatusChange(); toast("Statuses restored from the workbook.");
  });

  // drag cards between board columns
  let dragId = null;
  board.addEventListener("dragstart", (e) => {
    const c = e.target.closest(".issue"); if (!c) return;
    dragId = c.dataset.task; c.classList.add("dragging"); setHover(null);
    e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", dragId);
  });
  board.addEventListener("dragend", () => { dragId = null; $$("#board .dragging, #board .drop-target").forEach((x) => x.classList.remove("dragging", "drop-target")); });
  board.addEventListener("dragover", (e) => {
    const col = e.target.closest(".col[data-col]"); if (!col || !dragId) return;
    e.preventDefault(); e.dataTransfer.dropEffect = "move";
    $$("#board .drop-target").forEach((x) => { if (x !== col) x.classList.remove("drop-target"); });
    col.classList.add("drop-target");
  });
  board.addEventListener("dragleave", (e) => { const col = e.target.closest(".col"); if (col && !col.contains(e.relatedTarget)) col.classList.remove("drop-target"); });
  board.addEventListener("drop", (e) => {
    const col = e.target.closest(".col[data-col]"); if (!col) return;
    e.preventDefault();
    const id = e.dataTransfer.getData("text/plain") || dragId;
    col.classList.remove("drop-target");
    if (id) setStatus(id, col.dataset.col);
  });
  function loadScript(src) { return new Promise((ok, no) => { if (window.XLSX) return ok(); const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => no(new Error("Could not load the spreadsheet reader. Check your internet connection.")); document.head.appendChild(s); }); }
  $("#fileInput").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      await loadScript(SXLSX);
      const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
      const sheet = (n) => (wb.Sheets[n] ? XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: null, raw: true }) : []);
      if (!wb.Sheets["Schedule"]) throw new Error('The workbook needs a sheet named "Schedule".');
      const data = { source: f.name, schedule: sheet("Schedule"), dependencies: sheet("Dependencies"), scenarios: sheet("Scenarios"), detail: sheet("Scenario Detail"), delaySets: sheet("Delay Sets"),
        readme: wb.Sheets["README"] ? XLSX.utils.sheet_to_json(wb.Sheets["README"], { header: 1, defval: null, raw: true }) : [] };
      if (!data.schedule.length || !("Task ID" in data.schedule[0])) throw new Error('The Schedule sheet needs a "Task ID" column.');
      load(data); toast(`Loaded ${f.name}.`);
    } catch (err) { toast(`Could not load ${f.name}: ${err.message}`, true); console.error(err); }
    e.target.value = "";
  });

  load(window.DR_DATA);
})();
