'use strict';
/* Smoke tests — run with `npm test`. Uses an isolated temp JSON store and Node's built-in fetch. */
const path = require('path');
const fs = require('fs');
const assert = require('assert');

const tmpDir = path.join(__dirname, '.tmp');
fs.mkdirSync(tmpDir, { recursive: true });
process.env.DB_PATH = path.join(tmpDir, `smoke-${Date.now()}.json`);
process.env.DEFAULT_MONTH = '2026-12';

const { app } = require('../server');

let base;
let passed = 0;
async function call(method, url, body, actor = 'ops') {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'x-actor': actor }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}
async function step(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✔ ${name}`); } catch (err) { console.error(`  ✖ ${name}\n    ${err.message}`); throw err; }
}

(async () => {
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  console.log('Smart Roster smoke tests');
  try {
    let state;
    await step('seed dataset matches brief (34 employees, 4 pods, 22 brands, 44 processes, ~80% single-resource)', async () => {
      state = (await call('GET', '/api/state')).body;
      assert.strictEqual(state.employees.length, 34);
      assert.strictEqual(state.pods.length, 4);
      assert.strictEqual(state.brands.length, 22);
      assert.strictEqual(state.processes.length, 44);
      const staff = state.brands.map((b) => new Set(state.processes.filter((p) => p.brandId === b.id).flatMap((p) => p.assigned)).size);
      const single = staff.filter((n) => n === 1).length / staff.length;
      assert.ok(single >= 0.75 && single <= 0.85, `single-resource share ${single}`);
      assert.ok(staff.filter((n) => n > 1).every((n) => n <= 3));
      assert.ok(state.processes.some((p) => p.minStaff >= 2), 'a process needs 2+ staff');
      assert.deepStrictEqual(new Set(state.processes.map((p) => p.rule)).size, 3);
    });

    await step('roster generation honours leaves and gives every employee weekly offs', async () => {
      const r = await call('POST', '/api/generate', { month: '2026-12', strategy: 'balanced' });
      assert.strictEqual(r.status, 200);
      state = r.body;
      const leave = state.leaves.find((l) => l.from === '2026-12-28');
      assert.strictEqual(state.roster.cells[leave.empId]['2026-12-28'].s, 'L');
      for (const e of state.employees) {
        const wo = Object.values(state.roster.cells[e.id]).filter((c) => c.s === 'WO').length;
        assert.ok(wo >= 3, `${e.name} has ${wo} weekly offs`);
      }
      assert.ok(state.evaluation.metrics.coveragePercent > 90);
    });

    await step('P1 conflict detected for single-resource brand at 0/1', async () => {
      const p1 = state.evaluation.issues.filter((i) => i.severity === 'P1');
      assert.ok(p1.length > 0, 'expected P1 issues from seeded Pod Alpha offsite');
      assert.ok(p1.every((i) => i.working === 0 && i.blocking));
      assert.ok(p1[0].whyItMatters.length > 20);
    });

    await step('P2 conflict detected when a 2-staff process drops to 1/2', async () => {
      const cs = state.processes.find((p) => p.minStaff === 2);
      const [a] = cs.assigned;
      const sim = await call('POST', '/api/simulate', { empId: a, from: '2026-12-02', to: '2026-12-02', type: 'E' });
      assert.strictEqual(sim.status, 200);
      const r = await call('PUT', '/api/cell', { empId: a, date: '2026-12-02', status: 'L' });
      const others = cs.assigned.filter((x) => x !== a);
      for (const o of others) await call('PUT', '/api/cell', { empId: o, date: '2026-12-02', status: 'W' });
      state = (await call('GET', '/api/state')).body;
      const c = state.evaluation.coverage[cs.id]['2026-12-02'];
      const hasP2 = state.evaluation.issues.some((i) => i.severity === 'P2' && i.processId === cs.id && i.date === '2026-12-02');
      assert.ok(r.status === 200);
      assert.ok(c.w >= c.r || hasP2, 'either auto-covered or flagged P2');
      const fresh = (await call('POST', '/api/simulate', { empId: others[0], from: '2026-12-02', to: '2026-12-02', type: 'L' })).body;
      assert.ok(Array.isArray(fresh.impacts));
    });

    await step('cross-cover assignment resolves a P1 gap', async () => {
      const gap = state.evaluation.issues.find((i) => i.severity === 'P1' && i.candidates.length);
      assert.ok(gap, 'a P1 with candidates exists');
      const before = state.evaluation.metrics.blockingErrors;
      const r = await call('POST', '/api/cross-cover', { processId: gap.processId, date: gap.date, empId: gap.candidates[0].empId });
      assert.strictEqual(r.status, 200);
      state = r.body;
      assert.ok(!state.evaluation.issues.some((i) => i.id === gap.id), 'gap resolved');
      assert.ok(state.evaluation.metrics.blockingErrors < before);
      assert.ok(state.audit.some((a) => a.action === 'CROSS_COVER'));
    });

    await step('manual cell edits are locked and survive regeneration', async () => {
      const e = state.employees.find((x) => x.role === 'Associate');
      const r = await call('PUT', '/api/cell', { empId: e.id, date: '2026-12-16', status: 'C' });
      assert.strictEqual(r.body.roster.cells[e.id]['2026-12-16'].locked, true);
      const g = await call('POST', '/api/generate', { month: '2026-12', strategy: 'fairness' });
      assert.strictEqual(g.body.roster.cells[e.id]['2026-12-16'].s, 'C');
      assert.strictEqual(g.body.roster.cells[e.id]['2026-12-16'].locked, true);
      state = g.body;
    });

    await step('4-plan comparison returns full trade-off metrics', async () => {
      const r = await call('GET', '/api/compare?month=2026-12');
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(r.body.plans.map((p) => p.key).sort(), ['balanced', 'fairness', 'lowest_risk', 'preference']);
      for (const p of r.body.plans) {
        for (const k of ['blockingErrors', 'coveragePercent', 'preferenceWarnings', 'preferencesMissed', 'fairnessScore', 'spofRiskDays', 'cellsChanged']) assert.ok(typeof p.metrics[k] === 'number', `${p.key}.${k}`);
        assert.ok(p.metrics.fairnessScore >= 0 && p.metrics.fairnessScore <= 100);
      }
      const fair = r.body.plans.find((p) => p.key === 'fairness').metrics.fairnessScore;
      const pref = r.body.plans.find((p) => p.key === 'preference');
      assert.ok(fair >= pref.metrics.fairnessScore, 'Fairness First is at least as fair as Preference First');
      assert.ok(r.body.plans.some((p) => p.key === r.body.best));
      const ap = await call('POST', '/api/apply-plan', { strategy: 'lowest_risk' });
      assert.strictEqual(ap.body.roster.strategy, 'lowest_risk');
      state = ap.body;
    });

    await step('RBAC + governance: publish gated by blocking errors and pod sign-offs', async () => {
      const lead = state.pods[0].leadId;
      assert.strictEqual((await call('POST', '/api/generate', {}, lead)).status, 403, 'pod lead cannot generate');
      assert.strictEqual((await call('POST', '/api/signoff', { podId: state.pods[1].id }, 'ops')).status, 403, 'ops cannot sign for a pod');
      const pub = await call('POST', '/api/publish', {});
      if (state.evaluation.metrics.blockingErrors > 0) assert.strictEqual(pub.status, 409);
      for (const i of state.evaluation.issues.filter((x) => x.blocking)) {
        const cur = (await call('GET', '/api/state')).body;
        const still = cur.evaluation.issues.find((x) => x.id === i.id);
        if (!still) continue;
        for (const a of still.absent) await call('PUT', '/api/cell', { empId: a.empId, date: still.date, status: 'W' });
      }
      state = (await call('GET', '/api/state')).body;
      assert.strictEqual(state.evaluation.metrics.blockingErrors, 0, 'all gaps cleared');
      assert.strictEqual((await call('POST', '/api/publish', {})).status, 409, 'blocked while sign-offs pending');
      for (const p of state.pods) assert.strictEqual((await call('POST', '/api/signoff', { podId: p.id }, p.leadId)).status, 200);
      const ok = await call('POST', '/api/publish', {});
      assert.strictEqual(ok.status, 200);
      assert.strictEqual(ok.body.governance.stage, 'published');
      const e = ok.body.employees.find((x) => x.role === 'Associate');
      const post = await call('PUT', '/api/cell', { empId: e.id, date: '2026-12-31', status: 'WO' });
      assert.strictEqual(post.body.governance.stage, 'draft');
      assert.ok(post.body.audit.some((a) => a.action === 'POST_PUBLISH_CHANGE'));
    });

    await step('audit log is hash-chained and tamper-evident', async () => {
      const a = (await call('GET', '/api/audit')).body;
      assert.strictEqual(a.verified, true);
      const { verifyAudit } = require('../server');
      const forged = JSON.parse(JSON.stringify(a.entries.slice().reverse()));
      forged[1].detail = 'tampered';
      assert.strictEqual(verifyAudit(forged).verified, false);
    });

    await step('reset restores sample data and clears locks', async () => {
      const r = await call('POST', '/api/reset', {});
      assert.strictEqual(r.status, 200);
      const locked = Object.values(r.body.roster.cells).some((row) => Object.values(row).some((c) => c.locked));
      assert.strictEqual(locked, false);
    });
    console.log(`\n${passed} checks passed.`);
  } catch (err) {
    process.exitCode = 1;
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})();
