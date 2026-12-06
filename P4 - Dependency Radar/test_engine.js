// Run: node test_engine.js  — scores the engine against the workbook's answer key.
global.window = {}; require("./data.js"); const data = window.DR_DATA;
const DR = require("./engine.js");
const model = DR.buildModel(data);
console.log("as of", DR.iso(model.asOf), "project", model.project, "tasks", model.tasks.size);
console.log("Reported delays:", JSON.stringify(DR.reportedDelays(model)));
for (const set of DR.delaySets(data, model)) {
  const r = DR.analyze(model, set.delays);
  console.log(`Delay set ${set.id} (${set.name}): ${set.delays.map(d => `${d.id} ${d.type} +${d.days}`).join(", ")} -> ${r.alerts.length} affected, ${r.alerts.filter(a => a.level === "will").length} will slip, finish +${r.finishSlip}`);
}
console.log("\nData checks:"); for (const c of DR.dataChecks(model)) console.log(" -", c.type, "|", c.msg.slice(0, 110));
for (const notes of [false, true]) {
  const extra = notes ? DR.noteDependencies(model).map(e => ({ from: e.from, to: e.to })) : [];
  console.log(`\n=== Scoring (${notes ? "with" : "without"} Notes dependencies) ===`);
  for (const r of DR.scoreScenarios(model, data, { extraEdges: extra }))
    console.log(r.id, r.verdict.padEnd(7), `hits ${r.hits}/${r.expected}`, `miss ${r.misses}`, `expMiss ${r.expectedMisses}`, `false ${r.falseAlerts}`, `slipOK ${r.slipOk}/${r.slipTotal}`,
      r.rows.filter(x => !x.ok).map(x => `${x.task}:${x.kind}(${x.slip}/${x.expectedSlip})`).join(" "));
}
// chain check: engine's explanation chain vs answer key "Dependency Chain"
let same = 0, diff = [];
for (const r of DR.scoreScenarios(model, data, {})) for (const row of r.rows) if (row.a) {
  const k = data.detail.find(d => String(d["Scenario ID"]) === r.id && String(d["Affected Task"]) === row.task);
  const chain = row.a.chain.join(" → ");
  if (k && k["Dependency Chain"] === chain) same++; else diff.push(`${r.id} ${row.task}: ${chain}  ||  ${k && k["Dependency Chain"]}`);
}
console.log(`\nChains matching key: ${same}; differing: ${diff.length}`); diff.forEach(d => console.log("  " + d));
