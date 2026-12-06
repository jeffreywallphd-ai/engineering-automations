/* Dependency Radar – impact engine.
 * Pure functions, no DOM. Works in the browser (window.DR) and in Node (module.exports).
 *
 * Rules (match the workbook README):
 *  - Workdays are Mon–Fri; durations are in workdays.
 *  - All links are finish-to-start, zero lag.
 *  - A task never starts before its baseline start (so float can absorb a slip).
 *  - Completed tasks keep their actual dates.
 */
(function (root) {
  "use strict";
  const DAY = 86400000;

  // ------------------------------------------------------------------ dates
  function toDate(v) {
    if (v === null || v === undefined || v === "") return null;
    if (v instanceof Date) return new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()));
    if (typeof v === "number") return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * DAY); // Excel serial
    const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  }
  const iso = (d) => (d ? d.toISOString().slice(0, 10) : "");
  const isWd = (d) => { const w = d.getUTCDay(); return w !== 0 && w !== 6; };
  function addWd(d, n) {
    let x = new Date(d.getTime());
    const s = n >= 0 ? 1 : -1;
    while (n !== 0) { x = new Date(x.getTime() + s * DAY); if (isWd(x)) n -= s; }
    return x;
  }
  const nextWd = (d) => addWd(d, 1);
  function wdBetween(a, b) {
    if (!a || !b || a.getTime() === b.getTime()) return 0;
    const s = b > a ? 1 : -1; let n = 0, x = new Date(a.getTime());
    while (x.getTime() !== b.getTime()) { x = new Date(x.getTime() + s * DAY); if (isWd(x)) n += s; }
    return n;
  }
  const maxDate = (arr) => arr.reduce((m, d) => (!m || d > m ? d : m), null);

  // ------------------------------------------------------------------ model
  // Numeric IDs read as "task 13" in sentences; other IDs are shown as they are.
  const isNum = (id) => /^\d+$/.test(String(id));
  const L = (id) => (isNum(id) ? "task " + id : String(id));
  const U = (id) => (isNum(id) ? "Task " + id : String(id));
  const parseIds = (s) => String(s || "").split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
  const pick = (row, ...names) => { for (const n of names) if (row[n] !== undefined && row[n] !== null && row[n] !== "") return row[n]; return null; };

  function buildModel(data) {
    const issues = [];
    const tasks = new Map();
    for (const r of data.schedule || []) {
      const id = String(pick(r, "Task ID") || "").trim();
      if (!id) continue;
      const bs = toDate(pick(r, "Baseline Start")), bf = toDate(pick(r, "Baseline Finish"));
      let dur = Number(pick(r, "Duration (workdays)"));
      if (!dur && bs && bf) dur = wdBetween(bs, bf) + 1;
      tasks.set(id, {
        id, dur,
        stage: pick(r, "Stage") || "", stageName: pick(r, "Stage Name") || "",
        name: pick(r, "Task Name") || "", desc: pick(r, "Description") || "",
        team: pick(r, "Team") || "—", owner: pick(r, "Owner") || "—", role: pick(r, "Owner Role") || "",
        predIds: parseIds(pick(r, "Predecessor IDs")),
        bs, bf,
        as: toDate(pick(r, "Actual Start")), af: toDate(pick(r, "Actual Finish")),
        fs: toDate(pick(r, "Forecast Start")) || bs, ff: toDate(pick(r, "Forecast Finish")) || bf,
        pct: Number(pick(r, "% Complete")) || 0,
        status: pick(r, "Status") || "Not Started",
        notes: pick(r, "Notes") || "",
      });
    }

    // edge metadata from the Dependencies sheet
    const edgeInfo = new Map();
    for (const r of data.dependencies || []) {
      const a = String(pick(r, "Predecessor ID") || "").trim(), b = String(pick(r, "Successor ID") || "").trim();
      if (a && b) edgeInfo.set(a + "|" + b, { deliverable: pick(r, "Handoff Deliverable") || "", why: pick(r, "Why It Matters") || "", depId: pick(r, "Dep ID") || "" });
    }

    // edges come from Predecessor IDs (the tool's single source of truth)
    const preds = new Map(), succs = new Map();
    for (const id of tasks.keys()) { preds.set(id, []); succs.set(id, []); }
    for (const t of tasks.values()) {
      for (const p of t.predIds) {
        if (!tasks.has(p)) { issues.push({ type: "Unknown predecessor", severity: "error", task: t.id, related: p, msg: `${U(t.id)} lists predecessor "${p}", which is not a task ID in the schedule.` }); continue; }
        preds.get(t.id).push(p); succs.get(p).push(t.id);
      }
    }

    // topological order (Kahn); a cycle makes forecasting impossible for those tasks
    const indeg = new Map([...tasks.keys()].map((k) => [k, preds.get(k).length]));
    const q = [...tasks.keys()].filter((k) => indeg.get(k) === 0), order = [];
    while (q.length) { const u = q.shift(); order.push(u); for (const v of succs.get(u)) { indeg.set(v, indeg.get(v) - 1); if (!indeg.get(v)) q.push(v); } }
    if (order.length < tasks.size) {
      const stuck = [...tasks.keys()].filter((k) => !order.includes(k));
      issues.push({ type: "Circular dependency", severity: "error", task: stuck[0], related: stuck.join(", "), msg: `These tasks depend on each other in a loop: ${stuck.map(L).join(", ")}.` });
      order.push(...stuck);
    }
    const asOf = findAsOf(data);
    return { tasks, preds, succs, edgeInfo, order, issues, asOf, project: findProject(data) };
  }

  function findAsOf(data) {
    for (const r of data.readme || []) if (/status date|as of/i.test(String(r[0] || ""))) return toDate(r[1]);
    return null;
  }
  function findProject(data) {
    for (const r of data.readme || []) if (String(r[0] || "").trim() === "Project") return String(r[1] || "").split(":")[0];
    return "Project schedule";
  }

  // Dependencies mentioned in a task's Notes but missing from its Predecessor IDs
  function noteDependencies(model) {
    const out = [];
    for (const t of model.tasks.values()) {
      if (!t.notes) continue;
      for (const other of model.tasks.keys()) {
        if (other === t.id || t.predIds.includes(other)) continue;
        const said = isNum(other) ? new RegExp("\\btasks?\\s+#?" + other + "\\b", "i").test(t.notes) : t.notes.includes(other);
        if (said && !reaches(model, t.id, other)) out.push({ from: other, to: t.id, text: t.notes });
      }
    }
    return out;
  }
  function reaches(model, a, b) { // is b downstream of a? (adding b→a would make a loop)
    const seen = new Set([a]), st = [a];
    while (st.length) { const u = st.pop(); if (u === b) return true; for (const v of model.succs.get(u)) if (!seen.has(v)) { seen.add(v); st.push(v); } }
    return false;
  }

  // ------------------------------------------------------------------ forecast
  /** delays: { finish: {id: workdays}, start: {id: workdays} } ; extra: [{from,to}] */
  function forecast(model, delays, extra) {
    const fin = (delays && delays.finish) || {}, st = (delays && delays.start) || {};
    const pr = predsWithExtra(model, extra);
    const out = {};
    for (const k of model.order) {
      const t = model.tasks.get(k);
      if (t.status === "Complete" && t.af) { out[k] = { s: t.as || t.bs, f: t.af, done: true }; continue; }
      let s;
      if (t.as) s = t.as; // already started: start date is fixed
      else {
        s = addWd(t.bs, st[k] || 0);
        const pf = pr.get(k).filter((p) => out[p]).map((p) => out[p].f);
        if (pf.length) { const ns = nextWd(maxDate(pf)); if (ns > s) s = ns; }
      }
      out[k] = { s, f: addWd(s, Math.max(1, t.dur + (fin[k] || 0)) - 1) };
    }
    return out;
  }
  function predsWithExtra(model, extra) {
    if (!extra || !extra.length) return model.preds;
    const m = new Map([...model.preds].map(([k, v]) => [k, v.slice()]));
    for (const e of extra) if (m.has(e.to) && !m.get(e.to).includes(e.from)) m.get(e.to).push(e.from);
    return m;
  }
  function succsWithExtra(model, extra) {
    const m = new Map([...model.succs].map(([k, v]) => [k, v.slice()]));
    for (const e of extra || []) if (m.has(e.from) && !m.get(e.from).includes(e.to)) m.get(e.from).push(e.to);
    return m;
  }
  // order must also respect extra edges
  function orderWithExtra(model, extra) {
    if (!extra || !extra.length) return model;
    const pr = predsWithExtra(model, extra), su = succsWithExtra(model, extra);
    const indeg = new Map([...model.tasks.keys()].map((k) => [k, pr.get(k).length]));
    const q = model.order.filter((k) => indeg.get(k) === 0), order = [];
    while (q.length) { const u = q.shift(); order.push(u); for (const v of su.get(u)) { indeg.set(v, indeg.get(v) - 1); if (!indeg.get(v)) q.push(v); } }
    if (order.length < model.tasks.size) return model; // extra edge would create a loop: ignore
    return Object.assign({}, model, { order });
  }

  // ------------------------------------------------------------------ impact analysis
  /**
   * delays: array of {id, type:'finish'|'start', days}
   * opts.extraEdges: additional dependencies (e.g. found in Notes)
   */
  function analyze(model0, delayList, opts) {
    const extra = (opts && opts.extraEdges) || [];
    const model = orderWithExtra(model0, extra);
    const delays = { finish: {}, start: {} }, warnings = [];
    for (const d of delayList) {
      const t = model.tasks.get(d.id);
      if (!t) { warnings.push(`Unknown task ${d.id}.`); continue; }
      if (t.status === "Complete") { warnings.push(`${U(d.id)} is already complete; a delay on it has no effect.`); continue; }
      if (d.type === "start" && t.as) { warnings.push(`${U(d.id)} has already started; its start delay was treated as a finish delay.`); delays.finish[d.id] = (delays.finish[d.id] || 0) + d.days; continue; }
      delays[d.type === "start" ? "start" : "finish"][d.id] = (delays[d.type === "start" ? "start" : "finish"][d.id] || 0) + d.days;
    }
    const src = new Set([...Object.keys(delays.finish), ...Object.keys(delays.start)]);
    const base = forecast(model, {}, extra), fc = forecast(model, delays, extra);
    const pr = predsWithExtra(model, extra), su = succsWithExtra(model, extra);
    const extraKey = new Set(extra.map((e) => e.from + "|" + e.to));

    // shortest dependency chain from any delayed task
    const paths = new Map(), q = [];
    for (const s of src) { paths.set(s, [s]); q.push(s); }
    while (q.length) { const u = q.shift(); for (const v of su.get(u)) if (!paths.has(v)) { paths.set(v, paths.get(u).concat(v)); q.push(v); } }

    // chain through the predecessor that is actually holding the task up
    function drivingPath(k) {
      const path = [k];
      for (let guard = 0; guard < model.tasks.size + 1; guard++) {
        const n = path[path.length - 1];
        const cands = pr.get(n).filter((p) => paths.has(p));
        const t = model.tasks.get(n);
        const own = t.as || addWd(t.bs, delays.start[n] || 0);
        const driven = cands.length && fc[n].s.getTime() === nextWd(maxDate(cands.map((p) => fc[p].f))).getTime() && fc[n].s > own;
        if (src.has(n) && !driven) break;
        if (!cands.length) break;
        cands.sort((a, b) => fc[b].f - fc[a].f || (src.has(b) - src.has(a)));
        path.push(cands[0]);
      }
      return path.reverse();
    }

    const explainLink = (a, b) => {
      if (extraKey.has(a + "|" + b)) return { deliverable: "(dependency found in Notes)", why: `${U(b)} Notes: "${model.tasks.get(b).notes}"`, fromNotes: true };
      return model.edgeInfo.get(a + "|" + b) || { deliverable: "(not described on Dependencies sheet)", why: `${U(b)} lists ${L(a)} in its Predecessor IDs.` };
    };

    const sources = [...src].map((id) => {
      const t = model.tasks.get(id);
      return { id, task: t, finishDelay: delays.finish[id] || 0, startDelay: delays.start[id] || 0,
        slip: wdBetween(base[id].f, fc[id].f), baseFinish: base[id].f, newFinish: fc[id].f };
    });

    const alerts = [];
    for (const k of model.order) {
      if (src.has(k) || !paths.has(k)) continue;
      const t = model.tasks.get(k);
      const slip = wdBetween(base[k].f, fc[k].f);
      const chain = slip > 0 ? drivingPath(k) : paths.get(k);
      const a = chain[chain.length - 2], b = chain[chain.length - 1];
      alerts.push({
        id: k, task: t, slip, level: slip > 0 ? "will" : "possible",
        baseFinish: base[k].f, newFinish: fc[k].f, newStart: fc[k].s, baselineFinish: t.bf,
        chain, hops: chain.length - 1, link: Object.assign({ from: a, to: b }, explainLink(a, b)),
        crossTeam: model.tasks.get(chain[0]).team !== t.team,
        viaNotes: chain.some((x, i) => i && extraKey.has(chain[i - 1] + "|" + x)),
      });
    }
    alerts.sort((x, y) => y.slip - x.slip || model.order.indexOf(x.id) - model.order.indexOf(y.id));

    const lastBase = maxDate(Object.values(base).map((x) => x.f)), lastNew = maxDate(Object.values(fc).map((x) => x.f));
    const teams = {};
    for (const al of alerts) (teams[al.task.team] = teams[al.task.team] || []).push(al);
    return { sources, alerts, base, fc, warnings, finishSlip: wdBetween(lastBase, lastNew), lastBase, lastNew, teams };
  }

  // ------------------------------------------------------------------ data checks
  function dataChecks(model) {
    const out = model.issues.slice();
    for (const t of model.tasks.values()) {
      for (const p of model.preds.get(t.id)) {
        const pt = model.tasks.get(p);
        if (t.bs && pt.bf && t.bs <= pt.bf)
          out.push({ type: "Starts before predecessor finishes", severity: "error", task: t.id, related: p,
            msg: `${U(t.id)} is planned to start ${iso(t.bs)}, ${wdBetween(t.bs, pt.bf) + 1} workdays before ${L(p)} finishes on ${iso(pt.bf)}.` });
      }
      if (t.bs && t.bf && t.dur && wdBetween(t.bs, t.bf) + 1 !== t.dur)
        out.push({ type: "Duration does not match dates", severity: "warn", task: t.id, related: "", msg: `${U(t.id)}: baseline dates span ${wdBetween(t.bs, t.bf) + 1} workdays but duration is ${t.dur}.` });
      if (model.asOf && t.status === "Not Started" && t.bs && t.bs < model.asOf)
        out.push({ type: "Late start", severity: "warn", task: t.id, related: "", msg: `${U(t.id)} should have started ${iso(t.bs)} but is still Not Started.` });
      if (t.status === "Complete" && !t.af)
        out.push({ type: "Missing actual finish", severity: "warn", task: t.id, related: "", msg: `${U(t.id)} is Complete but has no Actual Finish date.` });
    }
    for (const e of noteDependencies(model))
      out.push({ type: "Possible undeclared dependency", severity: "warn", task: e.to, related: e.from,
        msg: `${U(e.to)} Notes mention ${L(e.from)}, but it is not in the Predecessor IDs: "${e.text}"`, edge: e });
    const listed = new Set();
    for (const t of model.tasks.values()) for (const p of model.preds.get(t.id)) listed.add(p + "|" + t.id);
    for (const k of model.edgeInfo.keys()) if (!listed.has(k)) {
      const [a, b] = k.split("|");
      out.push({ type: "Dependency sheet mismatch", severity: "warn", task: b, related: a, msg: `Dependencies sheet links ${L(a)} → ${L(b)}, but ${L(b)}'s Predecessor IDs do not include ${L(a)}.` });
    }
    for (const k of listed) if (model.edgeInfo.size && !model.edgeInfo.has(k)) {
      const [a, b] = k.split("|");
      out.push({ type: "Unexplained dependency", severity: "info", task: b, related: a, msg: `${U(b)} depends on ${L(a)}, but the Dependencies sheet has no handoff description, so alerts can't explain it.` });
    }
    return out;
  }

  /** Delays the owners have already reported (Forecast vs Baseline on the Schedule sheet). */
  function reportedDelays(model) {
    const out = [];
    for (const t of model.tasks.values()) {
      if (t.status === "Complete") continue;
      const startSlip = !t.as && t.fs && t.bs ? wdBetween(t.bs, t.fs) : 0;
      const finSlip = t.ff && t.bf ? wdBetween(t.bf, t.ff) : 0;
      if (startSlip > 0) out.push({ id: t.id, type: "start", days: startSlip });
      if (finSlip - Math.max(startSlip, 0) > 0) out.push({ id: t.id, type: "finish", days: finSlip - Math.max(startSlip, 0) });
    }
    return out;
  }

  /** Showcase delay sets from the Delay Sets sheet → [{id, name, delays:[{id, type, days, reason}]}] */
  function delaySets(data, model) {
    const sets = new Map();
    for (const r of data.delaySets || []) {
      const sid = String(pick(r, "Set ID") ?? "").trim(), tid = String(pick(r, "Task ID") ?? "").trim(), days = Number(pick(r, "Workdays"));
      if (!sid || !model.tasks.has(tid) || !(days > 0)) continue;
      if (!sets.has(sid)) sets.set(sid, { id: sid, name: pick(r, "Set Name") || "Delay set " + sid, delays: [] });
      sets.get(sid).delays.push({ id: tid, type: /start/i.test(pick(r, "Delay Type") || "") ? "start" : "finish", days, reason: pick(r, "Reason (owner's report)", "Reason") || "" });
    }
    return [...sets.values()];
  }

  /** "Task 15 +8d, task 17 start +5d" (or "15 +8d") → delay list */
  function parseDelayText(text, model) {
    const out = [];
    for (const part of String(text || "").split(",")) {
      const m = part.trim().replace(/^task\s+#?/i, "").match(/^(.*?)\s+(start\s+)?\+(\d+)\s*d/i);
      if (m && model.tasks.has(m[1].trim())) out.push({ id: m[1].trim(), type: m[2] ? "start" : "finish", days: +m[3] });
    }
    return out;
  }

  // ------------------------------------------------------------------ scoring against the answer key
  function scoreScenarios(model, data, opts) {
    const checks = dataChecks(model);
    const results = [];
    for (const sc of data.scenarios || []) {
      const id = String(sc["Scenario ID"]);
      const key = (data.detail || []).filter((r) => String(r["Scenario ID"]) === id)
        .map((r) => Object.assign({}, r, { "Affected Task": String(r["Affected Task"]) }));
      const isDataCheck = /data/i.test(sc["Type"] || "") && !parseDelayText(sc["Delay Entered"], model).length;
      if (isDataCheck) {
        const rows = key.map((r) => {
          const hit = checks.some((c) => c.task === r["Affected Task"] && c.type === "Starts before predecessor finishes");
          return { task: r["Affected Task"], expected: "Flag data conflict", got: hit ? "Flagged" : "Not flagged", ok: hit, kind: hit ? "hit" : "miss" };
        });
        results.push({ id, sc, rows, hits: rows.filter((r) => r.ok).length, expected: rows.length, misses: rows.filter((r) => !r.ok).length,
          expectedMisses: 0, falseAlerts: 0, slipOk: rows.length, slipTotal: rows.length, pass: rows.every((r) => r.ok),
          verdict: rows.every((r) => r.ok) ? "Pass" : "Fail" });
        continue;
      }
      const delays = parseDelayText(sc["Delay Entered"], model);
      const res = analyze(model, delays, opts);
      const got = new Map(res.alerts.map((a) => [a.id, a]));
      const rows = [];
      let hits = 0, misses = 0, expMiss = 0, slipOk = 0, slipTotal = 0, extraCaught = 0;
      for (const r of key) {
        const k = r["Affected Task"], a = got.get(k), expSlip = Number(r["Expected Slip (workdays)"]) || 0;
        const expectedCaught = String(r["Caught by ID-only tool?"] || "Yes").startsWith("Yes");
        if (a) {
          if (expectedCaught) hits++; else extraCaught++;
          slipTotal++; if (a.slip === expSlip) slipOk++;
          rows.push({ task: k, expectedSlip: expSlip, slip: a.slip, ok: a.slip === expSlip, kind: expectedCaught ? "hit" : "bonus", note: r["Note"] || "", a });
        } else {
          if (expectedCaught) misses++; else expMiss++;
          rows.push({ task: k, expectedSlip: expSlip, slip: null, ok: false, kind: expectedCaught ? "miss" : "expected-miss", note: r["Note"] || "" });
        }
      }
      const keyIds = new Set(key.map((r) => r["Affected Task"]));
      const falseAlerts = res.alerts.filter((a) => !keyIds.has(a.id));
      for (const a of falseAlerts) rows.push({ task: a.id, expectedSlip: null, slip: a.slip, ok: false, kind: "false", a });
      const expected = key.filter((r) => String(r["Caught by ID-only tool?"] || "Yes").startsWith("Yes")).length;
      const pass = misses === 0 && falseAlerts.length === 0;
      const verdict = !pass ? "Fail" : (expMiss || slipOk < slipTotal) ? "Partial" : "Pass";
      results.push({ id, sc, delays, res, rows, hits, expected, misses, expectedMisses: expMiss, extraCaught,
        falseAlerts: falseAlerts.length, slipOk, slipTotal, pass, verdict });
    }
    return results;
  }

  const api = { label: L, isNum, toDate, iso, addWd, wdBetween, buildModel, forecast, analyze, dataChecks, noteDependencies, reportedDelays, delaySets, parseDelayText, scoreScenarios };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.DR = api;
})(typeof window !== "undefined" ? window : globalThis);
