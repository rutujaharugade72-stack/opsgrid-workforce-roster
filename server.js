'use strict';
/**
 * Smart Roster — Governance & SLA-Driven Workforce Operations Platform
 * Author: Rutuja Tanaji Harugade
 *
 * Single-process Express server with a deterministic constraint solver,
 * SLA risk scoring, ranked cross-cover engine, what-if simulator,
 * RBAC approval pipeline and a hash-chained (tamper-evident) audit log.
 * Persistence: one local JSON document (./data/db.json), auto-seeded.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = path.resolve(process.env.DB_PATH || path.join(__dirname, 'data', 'db.json'));
const DEFAULT_MONTH = process.env.DEFAULT_MONTH || '2026-12';

const STRATEGIES = {
  balanced: { key: 'balanced', label: 'Balanced SLA', blurb: 'Mandatory coverage first, then weekend balance and preferences where slack exists.', wPref: 10, wFair: 6, wRisk: 4, autoMin: 60 },
  preference: { key: 'preference', label: 'Preference First', blurb: 'Grants preferred weekly-offs whenever minimum client coverage allows.', wPref: 60, wFair: 0, wRisk: 1, autoMin: 60 },
  fairness: { key: 'fairness', label: 'Fairness First', blurb: 'Spreads Saturday/Sunday offs equally across all staff.', wPref: 3, wFair: 40, wRisk: 2, autoMin: 60 },
  lowest_risk: { key: 'lowest_risk', label: 'Lowest Risk', blurb: 'Staggers offs among brand-mates and pod-mates and uses cross-pod buffers to remove SPOFs.', wPref: 3, wFair: 2, wRisk: 40, autoMin: 50 }
};
const STATUSES = ['W', 'WO', 'L', 'C', 'H'];
const RULES = {
  '365_days': '365 days (incl. Sundays & public holidays)',
  skip_holidays: 'Every day except public holidays',
  skip_sundays_and_holidays: 'Sundays & public holidays off'
};
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const OPS_ACTOR = { id: 'ops', name: 'Operations Manager', role: 'Operations Manager', podId: null };

/* ------------------------------------------------------------------ */
/* Date helpers                                                        */
/* ------------------------------------------------------------------ */
const pad = (n) => String(n).padStart(2, '0');
function daysOf(month) {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${y}-${pad(m)}-${pad(i + 1)}`);
}
const dow = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
function weeksOf(days) {
  const weeks = [];
  let cur = [];
  for (const d of days) {
    cur.push(d);
    if (dow(d) === 0) { weeks.push(cur); cur = []; }
  }
  if (cur.length) weeks.push(cur);
  return weeks;
}
const fmt = (d) => { const dt = new Date(d + 'T00:00:00Z'); return `${DOW[dt.getUTCDay()]} ${dt.getUTCDate()} ${dt.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })}`; };
const validMonth = (m) => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const validDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const clone = (o) => JSON.parse(JSON.stringify(o));
const uid = (p) => `${p}_${crypto.randomBytes(4).toString('hex')}`;

/* ------------------------------------------------------------------ */
/* Seed dataset: 34 employees, 4 pods, 22 brands, 44 processes          */
/* ------------------------------------------------------------------ */
function seed() {
  const names = [
    'Aarav Mehta', 'Ishita Rao', 'Kabir Shah', 'Meera Iyer', 'Rohan Kulkarni', 'Sneha Pillai', 'Vikram Desai', 'Ananya Joshi', 'Dev Malhotra',
    'Priya Nair', 'Arjun Reddy', 'Kavya Menon', 'Siddharth Bose', 'Tanvi Gupta', 'Nikhil Verma', 'Pooja Sharma',
    'Rahul Chatterjee', 'Divya Krishnan', 'Aditya Singh', 'Neha Kapoor', 'Varun Patel', 'Ritika Saxena', 'Manish Yadav', 'Shruti Pandey', 'Harsh Agarwal',
    'Sanjana Bhat', 'Karan Thakur', 'Isha Banerjee', 'Yash Jain', 'Aditi Mishra', 'Omkar Pawar', 'Simran Kaur', 'Tejas Naik', 'Zoya Qureshi'
  ];
  const prefCycle = [[0], [6], [1], [0, 6], [3], [5], [2], [0], [4], [6]];
  const PROC = { CS: 'Customer Support', ACC: 'Abandoned Cart Conversions', NDR: 'NDR Management', RET: 'Retention' };
  const pods = [
    { id: 'POD_A', name: 'Pod Alpha', leadId: null },
    { id: 'POD_B', name: 'Pod Bravo', leadId: null },
    { id: 'POD_C', name: 'Pod Charlie', leadId: null },
    { id: 'POD_D', name: 'Pod Delta', leadId: null }
  ];
  const plan = [
    { pod: 'POD_A', multi: { name: 'Velvet Vogue', staff: 3, procs: [['CS', '365_days', 2, [0, 1, 2]], ['NDR', 'skip_holidays', 1, [2]]] }, singles: ['Nimbus Naturals', 'Kora Kitchen', 'BrewBox', 'Saffron Skin', 'Loom & Lace'] },
    { pod: 'POD_B', multi: { name: 'UrbanBrew', staff: 2, procs: [['CS', '365_days', 1, [0]], ['ACC', 'skip_sundays_and_holidays', 1, [1]]] }, singles: ['PetPal', 'Zing Snacks', 'AquaPure', 'Trail Theory'] },
    { pod: 'POD_C', multi: { name: 'PeakFuel', staff: 3, procs: [['CS', '365_days', 2, [0, 1]], ['RET', 'skip_holidays', 1, [2]]] }, singles: ['Minty Oral', 'Hearth Home', 'Bloom Basics', 'Pulse Fit', 'Craft Cocoa'] },
    { pod: 'POD_D', multi: { name: 'GlowTheory', staff: 3, procs: [['ACC', '365_days', 1, [0, 1]], ['NDR', 'skip_holidays', 1, [2]]] }, singles: ['Little Sprout', 'Ember Candles', 'Nomad Bags', 'Verde Greens'] }
  ];
  const singlePatterns = [
    [['CS', '365_days'], ['ACC', 'skip_sundays_and_holidays']],
    [['CS', 'skip_holidays'], ['NDR', 'skip_holidays']],
    [['CS', '365_days'], ['RET', 'skip_sundays_and_holidays']],
    [['ACC', 'skip_holidays'], ['NDR', '365_days']],
    [['CS', 'skip_sundays_and_holidays'], ['RET', 'skip_sundays_and_holidays']]
  ];
  const employees = [], brands = [], processes = [];
  let n = 0, b = 0, p = 0, sp = 0;
  const mkEmp = (podId, role) => {
    const id = `E${pad(n + 1)}`;
    employees.push({ id, name: names[n], podId, role, preferredOff: prefCycle[n % prefCycle.length].slice() });
    n += 1;
    return id;
  };
  const mkProc = (brandId, code, rule, minStaff, assigned) => {
    p += 1;
    processes.push({ id: `PR${pad(p)}`, brandId, name: PROC[code], code, rule, minStaff, assigned });
  };
  for (const pl of plan) {
    const pod = pods.find((x) => x.id === pl.pod);
    pod.leadId = mkEmp(pl.pod, 'Pod Lead');
    b += 1;
    const mb = { id: `B${pad(b)}`, name: pl.multi.name, podId: pl.pod };
    brands.push(mb);
    const staff = Array.from({ length: pl.multi.staff }, () => mkEmp(pl.pod, 'Associate'));
    for (const [code, rule, min, idxs] of pl.multi.procs) mkProc(mb.id, code, rule, min, idxs.map((i) => staff[i]));
    for (const sname of pl.singles) {
      b += 1;
      const sb = { id: `B${pad(b)}`, name: sname, podId: pl.pod };
      brands.push(sb);
      const owner = mkEmp(pl.pod, 'Associate');
      for (const [code, rule] of singlePatterns[sp % singlePatterns.length]) mkProc(sb.id, code, rule, 1, [owner]);
      sp += 1;
    }
  }
  const floater = mkEmp(null, 'Floater');
  const holidays = [
    { date: '2026-01-26', name: 'Republic Day' }, { date: '2026-03-04', name: 'Holi' }, { date: '2026-08-15', name: 'Independence Day' },
    { date: '2026-10-02', name: 'Gandhi Jayanti' }, { date: '2026-11-08', name: 'Diwali' }, { date: '2026-12-25', name: 'Christmas' },
    { date: '2027-01-01', name: "New Year's Day" }, { date: '2027-01-26', name: 'Republic Day' }
  ];
  const byBrand = (name) => brands.find((x) => x.name === name).id;
  const ownerOf = (name) => processes.find((x) => x.brandId === byBrand(name)).assigned[0];
  const vv = processes.find((x) => x.brandId === byBrand('Velvet Vogue') && x.code === 'CS').assigned;
  const leaves = [
    ...['Nimbus Naturals', 'Kora Kitchen', 'BrewBox', 'Saffron Skin'].map((bn) => ({ id: uid('LV'), empId: ownerOf(bn), from: '2026-12-14', to: '2026-12-14', type: 'L', note: 'Pod Alpha offsite training' })),
    { id: uid('LV'), empId: pods[0].leadId, from: '2026-12-14', to: '2026-12-15', type: 'L', note: 'Pod lead offsite' },
    { id: uid('LV'), empId: vv[0], from: '2026-12-21', to: '2026-12-21', type: 'L', note: 'Planned leave' },
    { id: uid('LV'), empId: vv[1], from: '2026-12-21', to: '2026-12-21', type: 'L', note: 'Planned leave' },
    { id: uid('LV'), empId: floater, from: '2026-12-21', to: '2026-12-21', type: 'C', note: 'Comp-off for Diwali shift' },
    { id: uid('LV'), empId: ownerOf('Zing Snacks'), from: '2026-12-03', to: '2026-12-05', type: 'L', note: 'Family function' },
    { id: uid('LV'), empId: ownerOf('Ember Candles'), from: '2026-12-28', to: '2026-12-30', type: 'L', note: 'Year-end vacation' },
    { id: uid('LV'), empId: ownerOf('Minty Oral'), from: '2026-12-08', to: '2026-12-08', type: 'C', note: 'Comp-off' }
  ];
  return {
    version: 2,
    meta: { seededAt: new Date().toISOString(), author: 'Rutuja Tanaji Harugade', demo: { empId: ownerOf('PetPal'), from: '2026-12-09', to: '2026-12-10', type: 'L' } },
    pods, employees, brands, processes, holidays, leaves,
    locks: {},
    roster: null,
    governance: { stage: 'draft', signoffs: {}, publishedAt: null, publishedBy: null },
    audit: []
  };
}

/* ------------------------------------------------------------------ */
/* Persistence + tamper-evident audit                                 */
/* ------------------------------------------------------------------ */
let db = null;
function save() {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_PATH);
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function entryHash(e) {
  return sha(e.prevHash + JSON.stringify({ seq: e.seq, ts: e.ts, actor: e.actor, role: e.role, action: e.action, category: e.category, detail: e.detail }));
}
function audit(actor, action, detail, category = 'governance') {
  const prevHash = db.audit.length ? db.audit[db.audit.length - 1].hash : 'GENESIS';
  const e = { seq: db.audit.length + 1, ts: new Date().toISOString(), actor: actor.name, role: actor.role, action, category, detail, prevHash };
  e.hash = entryHash(e);
  db.audit.push(e);
  return e;
}
function verifyAudit(list) {
  let prev = 'GENESIS';
  for (const e of list) {
    if (e.prevHash !== prev || entryHash(e) !== e.hash) return { verified: false, brokenAt: e.seq };
    prev = e.hash;
  }
  return { verified: true, brokenAt: null, head: prev };
}

/* ------------------------------------------------------------------ */
/* Index helpers                                                       */
/* ------------------------------------------------------------------ */
function index(d) {
  const I = { emp: {}, brand: {}, proc: {}, pod: {}, procsByEmp: {}, procsByBrand: {}, brandStaff: {}, brandsByEmp: {}, holiday: new Set(d.holidays.map((h) => h.date)) };
  d.pods.forEach((x) => { I.pod[x.id] = x; });
  d.employees.forEach((e) => { I.emp[e.id] = e; I.procsByEmp[e.id] = []; I.brandsByEmp[e.id] = new Set(); });
  d.brands.forEach((x) => { I.brand[x.id] = x; I.procsByBrand[x.id] = []; I.brandStaff[x.id] = new Set(); });
  d.processes.forEach((p) => {
    I.proc[p.id] = p;
    if (I.procsByBrand[p.brandId]) I.procsByBrand[p.brandId].push(p);
    p.assigned.forEach((eid) => {
      if (!I.emp[eid]) return;
      I.procsByEmp[eid].push(p);
      I.brandsByEmp[eid].add(p.brandId);
      if (I.brandStaff[p.brandId]) I.brandStaff[p.brandId].add(eid);
    });
  });
  return I;
}
function operates(rule, d, hol) {
  if (rule === '365_days') return true;
  if (hol) return false;
  if (rule === 'skip_sundays_and_holidays') return dow(d) !== 0;
  return true;
}
const leaveStatus = (t) => (t === 'C' ? 'C' : 'L');
function leaveOn(d, eid, date) { return d.leaves.find((l) => l.empId === eid && l.from <= date && l.to >= date); }

function buildBase(d, I, month) {
  const cells = {};
  for (const e of d.employees) {
    cells[e.id] = {};
    for (const day of daysOf(month)) {
      const lock = d.locks[e.id] && d.locks[e.id][day];
      if (lock) { cells[e.id][day] = { s: lock, locked: true }; continue; }
      const lv = leaveOn(d, e.id, day);
      if (lv) { cells[e.id][day] = { s: leaveStatus(lv.type), locked: false }; continue; }
      const procs = I.procsByEmp[e.id];
      if (I.holiday.has(day) && procs.length && procs.every((p) => !operates(p.rule, day, true))) { cells[e.id][day] = { s: 'H', locked: false }; continue; }
      cells[e.id][day] = { s: 'W', locked: false };
    }
  }
  return cells;
}

/* ------------------------------------------------------------------ */
/* Coverage + cross-cover candidate ranking                            */
/* ------------------------------------------------------------------ */
const isW = (cells, e, day) => !!(cells[e] && cells[e][day] && cells[e][day].s === 'W');

function computeCoverage(d, I, cells, covers, days) {
  const cov = {};
  for (const p of d.processes) {
    cov[p.id] = {};
    for (const day of days) {
      if (!operates(p.rule, day, I.holiday.has(day))) continue;
      const working = p.assigned.filter((e) => isW(cells, e, day));
      const coverIds = covers.filter((c) => c.processId === p.id && c.date === day && isW(cells, c.empId, day)).map((c) => c.empId);
      cov[p.id][day] = { w: working.length + coverIds.length, r: p.minStaff, working, covers: coverIds };
    }
  }
  return cov;
}

function candidatesFor(d, I, cells, covers, pid, day) {
  const p = I.proc[pid];
  if (!p) return [];
  const b = I.brand[p.brandId];
  const out = [];
  for (const e of d.employees) {
    if (!isW(cells, e.id, day) || p.assigned.includes(e.id)) continue;
    if (covers.some((c) => c.date === day && c.processId === pid && c.empId === e.id)) continue;
    const sameBrand = I.brandStaff[b.id].has(e.id);
    const ext = new Set(covers.filter((c) => c.date === day && c.empId === e.id && !(I.brandStaff[c.brandId] && I.brandStaff[c.brandId].has(e.id))).map((c) => c.brandId));
    const already = ext.has(b.id);
    if (!sameBrand && ext.size > 0 && !already) continue;
    let score, tier, tags;
    const podName = e.podId && I.pod[e.podId] ? I.pod[e.podId].name : 'Cross-Pod';
    if (sameBrand) { score = 90; tier = 'Same Brand & Free'; tags = ['Knows brand SOPs', 'Already on shift']; }
    else if (e.role === 'Pod Lead' && e.podId === b.podId) { score = 75; tier = 'Same Pod & Idle'; tags = ['Pod Lead', 'No own queue', 'Owns escalation']; }
    else if (e.role === 'Floater') { score = 62; tier = 'Cross-Pod Floater'; tags = ['Dedicated floater', 'Multi-brand trained']; }
    else if (e.role === 'Pod Lead') { score = 52; tier = 'Cross-Pod Floater'; tags = [`Lead of ${podName}`, 'Cross-pod buffer']; }
    else if (e.podId === b.podId) { score = 40; tier = 'Same Pod (Dual Load)'; tags = ['Same pod', 'Carries own brand too']; }
    else continue;
    if (already) { score += 8; tags.push('Already covering this brand today'); }
    out.push({ empId: e.id, name: e.name, podName, role: e.role, score, tier, tags });
  }
  return out.sort((a, b2) => b2.score - a.score || a.name.localeCompare(b2.name));
}

function autoCover(d, I, cells, covers, days, minScore, mode) {
  const added = [];
  const procs = d.processes.slice().sort((a, b) => a.brandId.localeCompare(b.brandId) || a.id.localeCompare(b.id));
  for (const day of days) {
    for (const p of procs) {
      if (!operates(p.rule, day, I.holiday.has(day))) continue;
      let guard = 0;
      for (;;) {
        const w = p.assigned.filter((e) => isW(cells, e, day)).length + covers.filter((c) => c.processId === p.id && c.date === day && isW(cells, c.empId, day)).length;
        if (w >= p.minStaff || guard++ > 5) break;
        const cand = candidatesFor(d, I, cells, covers, p.id, day).filter((c) => c.score >= minScore)[0];
        if (!cand) break;
        const cv = { id: uid('CV'), date: day, processId: p.id, brandId: p.brandId, empId: cand.empId, mode, tier: cand.tier, createdAt: new Date().toISOString() };
        covers.push(cv);
        added.push(cv);
      }
    }
  }
  return added;
}

/* ------------------------------------------------------------------ */
/* Deterministic solver                                                */
/* ------------------------------------------------------------------ */
function solve(d, month, strategyKey) {
  const S = STRATEGIES[strategyKey] || STRATEGIES.balanced;
  const I = index(d);
  const days = daysOf(month);
  const cells = buildBase(d, I, month);
  const weeks = weeksOf(days);
  const floater = d.employees.find((e) => e.role === 'Floater');
  const podOff = {}, demand = {}, weekendOffs = {};
  const rank = (e) => (e.role === 'Associate' ? 0 : e.role === 'Pod Lead' ? 1 : 2);
  const order = d.employees.slice().sort((a, b) => rank(a) - rank(b) || String(a.podId).localeCompare(String(b.podId)) || a.id.localeCompare(b.id));

  order.forEach((e, ei) => {
    const pod = e.podId || 'FLOAT';
    for (const week of weeks) {
      if (week.length < 5) continue;
      if (week.some((day) => cells[e.id][day].s === 'WO')) continue;
      const cand = week.filter((day) => cells[e.id][day].s === 'W' && !cells[e.id][day].locked);
      if (!cand.length) continue;
      let best = null;
      cand.forEach((day) => {
        const di = days.indexOf(day);
        const dw = dow(day);
        const hol = I.holiday.has(day);
        let cost = 0;
        const gapBrands = [];
        for (const bid of I.brandsByEmp[e.id]) {
          let gap = false, spare = false;
          for (const p of I.procsByBrand[bid]) {
            if (!p.assigned.includes(e.id) || !operates(p.rule, day, hol)) continue;
            const others = p.assigned.filter((x) => x !== e.id && isW(cells, x, day)).length;
            if (others < p.minStaff) {
              gap = true;
              if ([...I.brandStaff[bid]].some((x) => x !== e.id && !p.assigned.includes(x) && isW(cells, x, day))) spare = true;
            }
          }
          if (gap && spare) cost += 60;
          else if (gap) {
            const lead = I.pod[pod] && I.pod[pod].leadId;
            const cap = lead && isW(cells, lead, day) ? 1 : 0;
            const dem = demand[pod + day] || 0;
            const floatFree = floater && isW(cells, floater.id, day) && (demand['FLOAT' + day] || 0) < 1;
            if (dem < cap) { cost += 120; gapBrands.push('pod'); }
            else if (floatFree) { cost += 260; gapBrands.push('float'); }
            else cost += 1000;
          }
        }
        if (e.role === 'Pod Lead') cost += (demand[pod + day] || 0) * 300;
        if (e.role === 'Floater') cost += (demand['FLOAT' + day] || 0) * 300;
        if (e.preferredOff.length && !e.preferredOff.includes(dw)) cost += S.wPref;
        if (dw === 0 || dw === 6) cost += S.wFair * ((weekendOffs[e.id] || 0) - 1);
        const brandMatesOff = [...I.brandsByEmp[e.id]].reduce((acc, bid) => acc + [...I.brandStaff[bid]].filter((x) => x !== e.id && !isW(cells, x, day)).length, 0);
        cost += S.wRisk * (podOff[pod + day] || 0) + S.wRisk * 2 * brandMatesOff;
        cost += ((ei * 3 + di) % 7) * 0.01;
        if (!best || cost < best.cost) best = { day, cost, gapBrands };
      });
      cells[e.id][best.day] = { s: 'WO', locked: false };
      podOff[pod + best.day] = (podOff[pod + best.day] || 0) + 1;
      for (const g of best.gapBrands) {
        const k = (g === 'pod' ? pod : 'FLOAT') + best.day;
        demand[k] = (demand[k] || 0) + 1;
      }
      const dw = dow(best.day);
      if (dw === 0 || dw === 6) weekendOffs[e.id] = (weekendOffs[e.id] || 0) + 1;
    }
  });
  const crossCovers = [];
  autoCover(d, I, cells, crossCovers, days, S.autoMin, 'auto');
  return { month, strategy: S.key, cells, crossCovers, generatedAt: new Date().toISOString() };
}

/* ------------------------------------------------------------------ */
/* Evaluation: P1 / P2 / P3 risk scoring + metrics                     */
/* ------------------------------------------------------------------ */
function evaluate(d, roster, baseline) {
  const I = index(d);
  const days = daysOf(roster.month);
  const { cells, crossCovers } = roster;
  const cov = computeCoverage(d, I, cells, crossCovers, days);
  const issues = [];
  let total = 0, covered = 0;
  for (const p of d.processes) {
    const b = I.brand[p.brandId];
    if (!b) continue;
    const single = I.brandStaff[b.id].size === 1;
    for (const day of Object.keys(cov[p.id])) {
      const c = cov[p.id][day];
      total += 1;
      if (c.w >= c.r) { covered += 1; continue; }
      const sev = c.w === 0 ? 'P1' : 'P2';
      const absent = p.assigned.filter((e) => !isW(cells, e, day)).map((e) => ({ empId: e, name: I.emp[e] ? I.emp[e].name : e, status: cells[e] && cells[e][day] ? cells[e][day].s : '?' }));
      const ownerTouch = absent.map((a) => `${a.name} (${a.status})`).join(', ') || 'no assigned staff';
      issues.push({
        id: `gap:${p.id}:${day}`, severity: sev, blocking: true, type: sev === 'P1' ? 'SLA Breach — Zero Coverage' : 'Under-Staffed Process',
        date: day, processId: p.id, brandId: b.id, podId: b.podId, working: c.w, required: c.r, absent,
        title: `${b.name} · ${p.name} at ${c.w}/${c.r} on ${fmt(day)}`,
        message: sev === 'P1'
          ? `${single ? 'Single-resource brand' : 'Process'} ${b.name} has no one working ${p.name} on ${fmt(day)}. Off: ${ownerTouch}.`
          : `${p.name} for ${b.name} needs ${c.r} staff but only ${c.w} are working on ${fmt(day)}. Off: ${ownerTouch}.`,
        whyItMatters: sev === 'P1'
          ? `${b.name} operates under the "${RULES[p.rule]}" rule, so ${fmt(day)} is a contractual working day. With 0/${c.r} coverage the client's ${p.name} queue is unattended: tickets breach first-response SLA, ${p.code === 'ACC' ? 'abandoned carts go cold and revenue is lost' : p.code === 'NDR' ? 'undelivered shipments are returned to origin (RTO cost)' : p.code === 'RET' ? 'at-risk customers churn without a save attempt' : 'customers wait without any response'}. This must be resolved before the roster can be published.`
          : `${p.name} for ${b.name} is configured with a minimum of ${c.r} people because of its volume. Running at ${c.w}/${c.r} doubles queue load on the remaining agent and creates a single point of failure for the day. Publishing is blocked until headcount is restored.`,
        candidates: candidatesFor(d, I, cells, crossCovers, p.id, day).slice(0, 5)
      });
    }
  }
  const weeks = weeksOf(days);
  for (const e of d.employees) {
    for (const week of weeks) {
      if (week.length < 5) continue;
      const offs = week.filter((day) => cells[e.id][day].s === 'WO');
      if (offs.length && e.preferredOff.length && !offs.some((day) => e.preferredOff.includes(dow(day)))) {
        const protectedBrands = [...I.brandsByEmp[e.id]].map((bid) => I.brand[bid].name);
        issues.push({
          id: `pref:${e.id}:${week[0]}`, severity: 'P3', blocking: false, type: 'Preference Overridden', date: offs[0], empId: e.id, podId: e.podId,
          title: `${e.name}: preferred ${e.preferredOff.map((x) => DOW[x]).join('/')} off not granted`,
          message: `Scheduled weekly-off on ${fmt(offs[0])} instead of preferred ${e.preferredOff.map((x) => DOW[x]).join('/')} to protect mandatory coverage${protectedBrands.length ? ` for ${protectedBrands.join(', ')}` : ''}.`,
          whyItMatters: 'Client coverage is a hard constraint; weekly-off preferences are soft. The solver only overrides a preference when granting it would leave a required process under-staffed or would stack too many offs in the same pod on one day.'
        });
      }
      if (week.length === 7 && week.every((day) => cells[e.id][day].s === 'W')) {
        issues.push({
          id: `rest:${e.id}:${week[0]}`, severity: 'P3', blocking: false, type: 'No Weekly Off', date: week[0], empId: e.id, podId: e.podId,
          title: `${e.name} works 7 straight days from ${fmt(week[0])}`,
          message: `${e.name} has no weekly-off in the week starting ${fmt(week[0])}, usually caused by a manual override.`,
          whyItMatters: 'Seven-day stretches raise attrition and error rates. Add a weekly-off or record a comp-off for a later date.'
        });
      }
    }
    for (const day of days) {
      const ext = new Set(crossCovers.filter((c) => c.date === day && c.empId === e.id && !I.brandStaff[c.brandId].has(e.id)).map((c) => c.brandId));
      if (ext.size > 1) {
        issues.push({
          id: `load:${e.id}:${day}`, severity: 'P3', blocking: false, type: 'Overlapping Responsibilities', date: day, empId: e.id, podId: e.podId,
          title: `${e.name} covers ${ext.size} external brands on ${fmt(day)}`,
          message: `${e.name} is cross-covering ${[...ext].map((x) => I.brand[x].name).join(', ')} on the same day.`,
          whyItMatters: 'One person on several unfamiliar queues is a hidden SPOF; consider moving one cover to another floater.'
        });
      }
    }
  }
  const weekendCounts = d.employees.map((e) => days.filter((day) => cells[e.id][day].s === 'WO' && [0, 6].includes(dow(day))).length);
  const sum = weekendCounts.reduce((a, b) => a + b, 0);
  const sq = weekendCounts.reduce((a, b) => a + b * b, 0);
  const fairnessScore = sq === 0 ? 100 : Math.round((100 * sum * sum) / (weekendCounts.length * sq));
  let spofRiskDays = 0;
  const daily = days.map((day) => {
    const off = d.employees.filter((e) => !isW(cells, e.id, day)).length;
    const blocking = issues.filter((i) => i.blocking && i.date === day).length;
    let risk = false;
    for (const p of d.processes) {
      const c = cov[p.id] && cov[p.id][day];
      if (!c || c.w !== c.r) continue;
      if (!candidatesFor(d, I, cells, crossCovers, p.id, day).some((x) => x.score >= 50)) { risk = true; break; }
    }
    if (risk || blocking) spofRiskDays += 1;
    return { date: day, off, working: d.employees.length - off, blocking, spofRisk: risk };
  });
  let cellsChanged = 0;
  if (baseline && baseline.cells && baseline.month === roster.month) {
    for (const e of d.employees) for (const day of days) {
      const a = baseline.cells[e.id] && baseline.cells[e.id][day];
      if (!a || a.s !== cells[e.id][day].s) cellsChanged += 1;
    }
  }
  const p1 = issues.filter((i) => i.severity === 'P1').length;
  const p2 = issues.filter((i) => i.severity === 'P2').length;
  const prefs = issues.filter((i) => i.type === 'Preference Overridden').length;
  const coverage = {};
  for (const pid of Object.keys(cov)) {
    coverage[pid] = {};
    for (const day of Object.keys(cov[pid])) coverage[pid][day] = { w: cov[pid][day].w, r: cov[pid][day].r, covers: cov[pid][day].covers };
  }
  return {
    issues: issues.sort((a, b) => a.severity.localeCompare(b.severity) || a.date.localeCompare(b.date)),
    coverage, daily,
    metrics: {
      blockingErrors: p1 + p2, p1, p2,
      preferenceWarnings: issues.filter((i) => i.severity === 'P3').length,
      preferencesMissed: prefs,
      coveredProcessDays: covered, totalProcessDays: total,
      coveragePercent: total ? Math.round((covered / total) * 1000) / 10 : 100,
      fairnessScore, spofRiskDays, cellsChanged,
      crossCovers: crossCovers.length
    }
  };
}

/* ------------------------------------------------------------------ */
/* Governance helpers                                                  */
/* ------------------------------------------------------------------ */
function resolveActor(req) {
  const raw = String(req.get('x-actor') || 'ops');
  if (raw === 'ops') return OPS_ACTOR;
  const e = db.employees.find((x) => x.id === raw && x.role === 'Pod Lead');
  if (!e) return null;
  return { id: e.id, name: e.name, role: `Pod Lead · ${(db.pods.find((p) => p.id === e.podId) || {}).name || ''}`.trim(), podId: e.podId, isLead: true };
}
function stageOf() {
  const g = db.governance;
  if (g.stage === 'published') return 'published';
  return Object.keys(g.signoffs).length ? 'signoff' : 'draft';
}
function touchGovernance(actor, reason, podIds) {
  const g = db.governance;
  if (g.stage === 'published') {
    g.stage = 'draft';
    g.signoffs = {};
    g.publishedAt = null;
    audit(actor, 'POST_PUBLISH_CHANGE', `Published roster modified (${reason}). Roster returned to Draft; all pods must re-sign.`, 'alert');
    return;
  }
  const targets = podIds && podIds.length ? podIds : Object.keys(g.signoffs);
  for (const pid of targets) {
    if (g.signoffs[pid]) {
      delete g.signoffs[pid];
      const pod = db.pods.find((x) => x.id === pid);
      audit(actor, 'SIGNOFF_REVOKED', `${pod ? pod.name : pid} sign-off revoked because of ${reason}.`, 'alert');
    }
  }
  g.stage = stageOf();
}
function governanceView(ev) {
  const g = db.governance;
  const pending = db.pods.filter((p) => !g.signoffs[p.id]).map((p) => p.id);
  const reasons = [];
  if (ev.metrics.blockingErrors > 0) reasons.push(`${ev.metrics.blockingErrors} blocking SLA error(s) must be resolved`);
  if (pending.length) reasons.push(`${pending.length} pod sign-off(s) pending`);
  return { stage: stageOf(), signoffs: g.signoffs, pendingPods: pending, publishedAt: g.publishedAt, publishedBy: g.publishedBy, canPublish: g.stage !== 'published' && reasons.length === 0, blockers: reasons };
}

function load() {
  if (fs.existsSync(DB_PATH)) {
    try { db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); } catch (err) { db = null; }
  }
  if (!db || !db.employees || db.version !== 2) {
    db = seed();
    db.roster = solve(db, DEFAULT_MONTH, 'balanced');
    audit(OPS_ACTOR, 'SEED', `Sample workspace seeded: ${db.employees.length} employees, ${db.brands.length} brands, ${db.processes.length} processes.`, 'system');
    audit(OPS_ACTOR, 'GENERATE', `Roster ${DEFAULT_MONTH} generated with Balanced SLA strategy.`, 'roster');
    save();
  }
}

/* ------------------------------------------------------------------ */
/* HTTP API                                                            */
/* ------------------------------------------------------------------ */
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', (req, res, next) => {
  const actor = resolveActor(req);
  if (!actor) return res.status(400).json({ error: 'Unknown acting role' });
  req.actor = actor;
  next();
});
const opsOnly = (req, res, next) => (req.actor.id === 'ops' ? next() : res.status(403).json({ error: 'Only the Operations Manager can perform this action.' }));
const bad = (res, msg) => res.status(400).json({ error: msg });

function statePayload() {
  const ev = evaluate(db, db.roster);
  const av = verifyAudit(db.audit);
  return {
    pods: db.pods, employees: db.employees, brands: db.brands, processes: db.processes, holidays: db.holidays, leaves: db.leaves, meta: db.meta,
    roster: db.roster, evaluation: ev, governance: governanceView(ev),
    audit: db.audit.slice(-60).reverse(), auditVerified: av.verified, auditCount: db.audit.length,
    strategies: Object.values(STRATEGIES).map(({ key, label, blurb }) => ({ key, label, blurb })), rules: RULES,
    actors: [{ id: 'ops', name: 'Operations Manager' }, ...db.pods.map((p) => ({ id: p.leadId, name: `${(db.employees.find((e) => e.id === p.leadId) || {}).name} (${p.name} Lead)` }))]
  };
}

app.get('/api/health', (req, res) => res.json({ ok: true, store: 'json', path: path.relative(__dirname, DB_PATH) }));
app.get('/api/state', (req, res) => res.json(statePayload()));

/* OpsGrid: per-employee workload & burnout analytics (read-only, derived from the roster) */
app.get('/api/workload', (req, res) => {
  const cells = db.roster.cells;
  const rows = db.employees.map((e) => {
    const row = cells[e.id] || {};
    const ds = Object.keys(row);
    let working = 0, weeklyOff = 0, weekendOff = 0, other = 0;
    for (const d of ds) {
      const st = row[d].s, dow = new Date(d + 'T00:00:00Z').getUTCDay();
      if (st === 'W') working++;
      else if (st === 'WO') { weeklyOff++; if (dow === 0 || dow === 6) weekendOff++; }
      else other++;
    }
    const procs = db.processes.filter((p) => p.assigned.includes(e.id));
    const noBackup = procs.filter((p) => p.assigned.length === 1).length;
    const flags = [];
    if (working > 26) flags.push(`Works ${working} days`);
    if (procs.length >= 3 && noBackup >= 3) flags.push(`${procs.length} processes, no backup`);
    return { id: e.id, name: e.name, podId: e.podId, role: e.role, working, weeklyOff, weekendOff, otherAbsence: other,
      brands: new Set(procs.map((p) => p.brandId)).size, processes: procs.length, noBackup, risk: flags.length ? 'HIGH' : 'OK', flags };
  });
  res.json({ month: db.roster.month, rows });
});

/* OpsGrid: Slack/Teams-ready daily standup briefing */
app.get('/api/briefing', (req, res) => {
  const cells = db.roster.cells;
  const ds = Object.keys(cells[db.employees[0].id] || {}).sort();
  const date = (req.query.date && ds.includes(req.query.date)) ? req.query.date : (ds.find((d) => d >= new Date().toISOString().slice(0, 10)) || ds[0]);
  const names = (st) => db.employees.filter((e) => cells[e.id][date].s === st).map((e) => e.name);
  const off = db.employees.filter((e) => cells[e.id][date].s !== 'W').map((e) => `${e.name} (${cells[e.id][date].s})`);
  const gaps = evaluate(db, db.roster).issues.filter((i) => i.blocking && i.date === date).length;
  const covers = (db.roster.crossCovers || []).filter((c) => c.date === date).length;
  const text = [`*OpsGrid Daily Briefing — ${date}*`, `Working: ${names('W').length}/${db.employees.length}`,
    `Off / Away: ${off.length ? off.join(', ') : 'none'}`, `Cross-covers today: ${covers}`,
    gaps ? `:rotating_light: ${gaps} blocking SLA gap(s) open` : ':white_check_mark: No blocking SLA gaps'].join('\n');
  res.json({ date, text });
});

app.post('/api/generate', opsOnly, (req, res) => {
  const month = req.body.month || db.roster.month;
  const strategy = req.body.strategy || 'balanced';
  if (!validMonth(month)) return bad(res, 'month must be YYYY-MM');
  if (!STRATEGIES[strategy]) return bad(res, 'unknown strategy');
  const prevManual = db.roster && db.roster.month === month ? db.roster.crossCovers.filter((c) => c.mode === 'manual') : [];
  const r = solve(db, month, strategy);
  const I = index(db);
  for (const c of prevManual) {
    if (isW(r.cells, c.empId, c.date) && I.proc[c.processId] && !r.crossCovers.some((x) => x.processId === c.processId && x.date === c.date && x.empId === c.empId)) r.crossCovers.push(c);
  }
  db.roster = r;
  db.governance = { stage: 'draft', signoffs: {}, publishedAt: null, publishedBy: null };
  const ev = evaluate(db, r);
  audit(req.actor, 'GENERATE', `Roster ${month} generated with ${STRATEGIES[strategy].label}: ${ev.metrics.blockingErrors} blocking, ${ev.metrics.coveragePercent}% coverage, ${Object.keys(db.locks).length ? 'manual locks preserved' : 'no manual locks'}.`, 'roster');
  save();
  res.json(statePayload());
});

app.get('/api/compare', (req, res) => {
  const month = req.query.month || db.roster.month;
  if (!validMonth(month)) return bad(res, 'month must be YYYY-MM');
  const plans = Object.values(STRATEGIES).map((S) => {
    const r = solve(db, month, S.key);
    const ev = evaluate(db, r, db.roster);
    return { key: S.key, label: S.label, blurb: S.blurb, metrics: ev.metrics };
  });
  const score = (m) => -m.blockingErrors * 1000 + m.coveragePercent * 10 - m.spofRiskDays * 5 + m.fairnessScore * 0.5 - m.preferencesMissed * 0.5;
  const best = plans.slice().sort((a, b) => score(b.metrics) - score(a.metrics))[0];
  res.json({ month, current: db.roster.strategy, best: best.key, plans });
});

app.post('/api/apply-plan', opsOnly, (req, res) => {
  const strategy = req.body.strategy;
  if (!STRATEGIES[strategy]) return bad(res, 'unknown strategy');
  db.roster = solve(db, db.roster.month, strategy);
  db.governance = { stage: 'draft', signoffs: {}, publishedAt: null, publishedBy: null };
  audit(req.actor, 'APPLY_PLAN', `Applied ${STRATEGIES[strategy].label} plan from the trade-off comparison.`, 'roster');
  save();
  res.json(statePayload());
});

app.put('/api/cell', (req, res) => {
  const { empId, date, status, unlock } = req.body;
  const emp = db.employees.find((e) => e.id === empId);
  if (!emp) return bad(res, 'unknown employee');
  if (!db.roster.cells[empId] || !db.roster.cells[empId][date]) return bad(res, 'date not in current roster month');
  if (req.actor.id !== 'ops' && req.actor.podId !== emp.podId) return res.status(403).json({ error: 'Pod Leads can only edit employees in their own pod.' });
  const prev = db.roster.cells[empId][date].s;
  if (unlock) {
    if (db.locks[empId]) delete db.locks[empId][date];
    db.roster.cells[empId][date].locked = false;
    audit(req.actor, 'UNLOCK', `${emp.name} · ${fmt(date)} unlocked; solver may change it on next generation.`, 'override');
  } else {
    if (!STATUSES.includes(status)) return bad(res, 'status must be one of W, WO, L, C, H');
    db.roster.cells[empId][date] = { s: status, locked: true };
    db.locks[empId] = db.locks[empId] || {};
    db.locks[empId][date] = status;
    if (status !== 'W') db.roster.crossCovers = db.roster.crossCovers.filter((c) => !(c.empId === empId && c.date === date));
    audit(req.actor, 'MANUAL_OVERRIDE', `${emp.name} · ${fmt(date)}: ${prev} → ${status} (locked).`, 'override');
  }
  const I = index(db);
  touchGovernance(req.actor, `manual edit of ${emp.name}`, [emp.podId, ...[...I.brandsByEmp[empId]].map((b) => I.brand[b].podId)].filter(Boolean));
  save();
  res.json(statePayload());
});

app.post('/api/cross-cover', (req, res) => {
  const { processId, date, empId } = req.body;
  const I = index(db);
  const p = I.proc[processId];
  const emp = I.emp[empId];
  if (!p || !emp) return bad(res, 'unknown process or employee');
  const b = I.brand[p.brandId];
  if (req.actor.id !== 'ops' && req.actor.podId !== b.podId) return res.status(403).json({ error: 'Pod Leads can only assign covers for their own pod brands.' });
  const cand = candidatesFor(db, I, db.roster.cells, db.roster.crossCovers, processId, date).find((c) => c.empId === empId);
  if (!cand) return bad(res, `${emp.name} is not an eligible cover for this slot.`);
  const covers = [];
  for (const sib of I.procsByBrand[b.id]) {
    const c = computeCoverage(db, I, db.roster.cells, db.roster.crossCovers, [date])[sib.id][date];
    if (sib.id !== processId && (!c || c.w >= c.r || !p.assigned.every((x) => sib.assigned.includes(x)))) continue;
    if (sib.id === processId || candidatesFor(db, I, db.roster.cells, db.roster.crossCovers, sib.id, date).some((x) => x.empId === empId)) {
      const cv = { id: uid('CV'), date, processId: sib.id, brandId: b.id, empId, mode: 'manual', tier: cand.tier, createdAt: new Date().toISOString() };
      db.roster.crossCovers.push(cv);
      covers.push(cv);
    }
  }
  audit(req.actor, 'CROSS_COVER', `${emp.name} (${cand.tier}) assigned to ${b.name} · ${covers.map((c) => I.proc[c.processId].name).join(' + ')} on ${fmt(date)}.`, 'cover');
  audit(req.actor, 'POD_ALERT', `${(I.pod[b.podId] || {}).name}: ${emp.name} is covering ${b.name} on ${fmt(date)}.`, 'alert');
  touchGovernance(req.actor, 'a new cross-cover', [b.podId]);
  save();
  res.json(statePayload());
});

app.delete('/api/cross-cover/:id', (req, res) => {
  const cv = db.roster.crossCovers.find((c) => c.id === req.params.id);
  if (!cv) return res.status(404).json({ error: 'not found' });
  const b = db.brands.find((x) => x.id === cv.brandId);
  if (req.actor.id !== 'ops' && req.actor.podId !== b.podId) return res.status(403).json({ error: 'Not allowed for this pod.' });
  db.roster.crossCovers = db.roster.crossCovers.filter((c) => c.id !== cv.id);
  const emp = db.employees.find((e) => e.id === cv.empId);
  audit(req.actor, 'CROSS_COVER_REMOVED', `${emp ? emp.name : cv.empId} removed from ${b.name} on ${fmt(cv.date)}.`, 'cover');
  touchGovernance(req.actor, 'cross-cover removal', [b.podId]);
  save();
  res.json(statePayload());
});

function simulateChange(body) {
  const { empId, from, to, type } = body;
  const emp = db.employees.find((e) => e.id === empId);
  if (!emp) throw new Error('unknown employee');
  if (!validDate(from) || !validDate(to) || from > to) throw new Error('invalid date range');
  const status = type === 'C' ? 'C' : 'L';
  const r = clone(db.roster);
  const days = daysOf(r.month).filter((d) => d >= from && d <= to);
  if (!days.length) throw new Error('date range is outside the current roster month');
  for (const d of days) r.cells[empId][d] = { s: status, locked: r.cells[empId][d].locked };
  const droppedCovers = r.crossCovers.filter((c) => c.empId === empId && days.includes(c.date));
  r.crossCovers = r.crossCovers.filter((c) => !(c.empId === empId && days.includes(c.date)));
  return { emp, days, status, r, droppedCovers };
}

app.post('/api/simulate', (req, res) => {
  try {
    const { emp, days, r, droppedCovers } = simulateChange(req.body);
    const before = evaluate(db, db.roster);
    const after = evaluate(db, r);
    const beforeIds = new Set(before.issues.filter((i) => i.blocking).map((i) => i.id));
    const newIssues = after.issues.filter((i) => i.blocking && !beforeIds.has(i.id));
    const I = index(db);
    const touched = I.procsByEmp[emp.id].map((p) => ({ processId: p.id, process: p.name, brand: I.brand[p.brandId].name, rule: RULES[p.rule], minStaff: p.minStaff, teamSize: p.assigned.length }));
    const preview = clone(r);
    const resolvable = autoCover(db, I, preview.cells, preview.crossCovers, days, 50, 'auto');
    const afterResolve = evaluate(db, preview);
    res.json({
      employee: { id: emp.id, name: emp.name, pod: (I.pod[emp.podId] || {}).name || 'Cross-Pod', role: emp.role },
      days, touched, droppedCovers: droppedCovers.length,
      impacts: newIssues.map((i) => ({ id: i.id, severity: i.severity, title: i.title, date: i.date, brand: I.brand[i.brandId].name, process: I.proc[i.processId].name, working: i.working, required: i.required, whyItMatters: i.whyItMatters, candidates: i.candidates.slice(0, 3) })),
      summary: {
        newBlocking: newIssues.length, p1: newIssues.filter((i) => i.severity === 'P1').length, p2: newIssues.filter((i) => i.severity === 'P2').length,
        brandsAffected: new Set(newIssues.map((i) => i.brandId)).size, autoResolvable: resolvable.length,
        remainingAfterAutoResolve: afterResolve.metrics.blockingErrors - before.metrics.blockingErrors
      }
    });
  } catch (err) { bad(res, err.message); }
});

app.post('/api/simulate/apply', (req, res) => {
  try {
    const { emp, days, status, r } = simulateChange(req.body);
    if (req.actor.id !== 'ops' && req.actor.podId !== emp.podId) return res.status(403).json({ error: 'Pod Leads can only change availability for their own pod.' });
    const I = index(db);
    const typeLabel = req.body.type === 'C' ? 'Comp-Off' : req.body.type === 'E' ? 'Emergency Absence' : 'Leave';
    db.leaves.push({ id: uid('LV'), empId: emp.id, from: days[0], to: days[days.length - 1], type: req.body.type === 'C' ? 'C' : req.body.type === 'E' ? 'E' : 'L', note: `${typeLabel} via simulator` });
    for (const d of days) r.cells[emp.id][d] = { s: status, locked: false };
    const added = autoCover(db, I, r.cells, r.crossCovers, days, 50, 'auto');
    db.roster = r;
    const ev = evaluate(db, r);
    audit(req.actor, 'AVAILABILITY_CHANGE', `${typeLabel} applied for ${emp.name} (${fmt(days[0])} – ${fmt(days[days.length - 1])}). ${added.length} cross-cover slot(s) auto-assigned; ${ev.metrics.blockingErrors} blocking error(s) remain roster-wide.`, 'override');
    if (added.length) audit(req.actor, 'POD_ALERT', `Auto-resolve assigned ${[...new Set(added.map((c) => I.emp[c.empId].name))].join(', ')} as cover for ${[...new Set(added.map((c) => I.brand[c.brandId].name))].join(', ')}.`, 'alert');
    touchGovernance(req.actor, `availability change for ${emp.name}`, [emp.podId, ...added.map((c) => I.brand[c.brandId].podId)].filter(Boolean));
    save();
    res.json(statePayload());
  } catch (err) { bad(res, err.message); }
});

app.post('/api/signoff', (req, res) => {
  const pod = db.pods.find((p) => p.id === req.body.podId);
  if (!pod) return bad(res, 'unknown pod');
  if (req.actor.id !== pod.leadId) return res.status(403).json({ error: `Only the ${pod.name} lead can sign off this pod. Switch "Acting As".` });
  if (db.governance.stage === 'published') return bad(res, 'Roster already published.');
  const ev = evaluate(db, db.roster);
  const podBlocking = ev.issues.filter((i) => i.blocking && i.podId === pod.id).length;
  if (podBlocking) return bad(res, `${pod.name} still has ${podBlocking} blocking SLA error(s). Resolve them before signing off.`);
  db.governance.signoffs[pod.id] = { by: req.actor.name, ts: new Date().toISOString() };
  db.governance.stage = stageOf();
  audit(req.actor, 'POD_SIGNOFF', `${pod.name} roster signed off by ${req.actor.name}.`, 'approval');
  save();
  res.json(statePayload());
});

app.post('/api/publish', opsOnly, (req, res) => {
  const ev = evaluate(db, db.roster);
  const gv = governanceView(ev);
  if (!gv.canPublish) {
    audit(req.actor, 'PUBLISH_BLOCKED', `Publish attempt blocked: ${gv.blockers.join('; ') || 'already published'}.`, 'alert');
    save();
    return res.status(409).json({ error: `Publish blocked: ${gv.blockers.join('; ') || 'already published'}.`, blockers: gv.blockers });
  }
  db.governance.stage = 'published';
  db.governance.publishedAt = new Date().toISOString();
  db.governance.publishedBy = req.actor.name;
  audit(req.actor, 'PUBLISH', `Roster ${db.roster.month} published (${ev.metrics.coveragePercent}% coverage, fairness ${ev.metrics.fairnessScore}/100).`, 'approval');
  save();
  res.json(statePayload());
});

app.post('/api/reset', opsOnly, (req, res) => {
  const month = validMonth(req.body && req.body.month) ? req.body.month : DEFAULT_MONTH;
  db = seed();
  db.roster = solve(db, month, 'balanced');
  audit(req.actor, 'RESET', 'Sample data reset. All manual locks cleared and roster regenerated with Balanced SLA.', 'system');
  save();
  res.json(statePayload());
});

app.get('/api/audit', (req, res) => res.json({ ...verifyAudit(db.audit), entries: db.audit.slice().reverse() }));

/* ---------------------------- Setup CRUD ---------------------------- */
const afterSetup = (req, res, action, detail) => {
  audit(req.actor, action, detail, 'setup');
  touchGovernance(req.actor, 'setup change');
  for (const e of db.employees) {
    if (!db.roster.cells[e.id]) {
      db.roster.cells[e.id] = {};
      for (const d of daysOf(db.roster.month)) db.roster.cells[e.id][d] = { s: 'W', locked: false };
    }
  }
  save();
  res.json(statePayload());
};
const prefList = (v) => (Array.isArray(v) ? v.map(Number).filter((x) => x >= 0 && x <= 6) : []);

app.post('/api/employees', opsOnly, (req, res) => {
  const { name, podId, role } = req.body;
  if (!name || typeof name !== 'string') return bad(res, 'name required');
  if (podId && !db.pods.some((p) => p.id === podId)) return bad(res, 'unknown pod');
  const id = `E${pad(db.employees.reduce((m, e) => Math.max(m, Number(e.id.slice(1)) || 0), 0) + 1)}`;
  db.employees.push({ id, name: name.trim(), podId: podId || null, role: ['Associate', 'Floater'].includes(role) ? role : 'Associate', preferredOff: prefList(req.body.preferredOff) });
  afterSetup(req, res, 'EMPLOYEE_ADDED', `${name.trim()} added (${id}).`);
});
app.put('/api/employees/:id', opsOnly, (req, res) => {
  const e = db.employees.find((x) => x.id === req.params.id);
  if (!e) return res.status(404).json({ error: 'not found' });
  if (req.body.name) e.name = String(req.body.name).trim();
  if (req.body.preferredOff) e.preferredOff = prefList(req.body.preferredOff);
  if (req.body.podId !== undefined && e.role !== 'Pod Lead') e.podId = req.body.podId || null;
  afterSetup(req, res, 'EMPLOYEE_UPDATED', `${e.name} updated.`);
});
app.delete('/api/employees/:id', opsOnly, (req, res) => {
  const e = db.employees.find((x) => x.id === req.params.id);
  if (!e) return res.status(404).json({ error: 'not found' });
  if (e.role === 'Pod Lead') return bad(res, 'Reassign the pod lead before removing them.');
  db.employees = db.employees.filter((x) => x.id !== e.id);
  db.processes.forEach((p) => { p.assigned = p.assigned.filter((x) => x !== e.id); });
  db.leaves = db.leaves.filter((l) => l.empId !== e.id);
  delete db.locks[e.id];
  delete db.roster.cells[e.id];
  db.roster.crossCovers = db.roster.crossCovers.filter((c) => c.empId !== e.id);
  afterSetup(req, res, 'EMPLOYEE_REMOVED', `${e.name} removed; their assignments are now open.`);
});
app.post('/api/pods', opsOnly, (req, res) => {
  const { name, leadName } = req.body;
  if (!name || !leadName) return bad(res, 'pod name and lead name required');
  const pid = `POD_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const eid = `E${pad(db.employees.reduce((m, e) => Math.max(m, Number(e.id.slice(1)) || 0), 0) + 1)}`;
  db.pods.push({ id: pid, name: String(name).trim(), leadId: eid });
  db.employees.push({ id: eid, name: String(leadName).trim(), podId: pid, role: 'Pod Lead', preferredOff: [0] });
  afterSetup(req, res, 'POD_ADDED', `${name} created with lead ${leadName}.`);
});
app.post('/api/brands', opsOnly, (req, res) => {
  const { name, podId } = req.body;
  if (!name || !db.pods.some((p) => p.id === podId)) return bad(res, 'brand name and valid pod required');
  const id = `B${pad(db.brands.reduce((m, b) => Math.max(m, Number(b.id.slice(1)) || 0), 0) + 1)}`;
  db.brands.push({ id, name: String(name).trim(), podId });
  afterSetup(req, res, 'BRAND_ADDED', `${name} onboarded.`);
});
app.delete('/api/brands/:id', opsOnly, (req, res) => {
  const b = db.brands.find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ error: 'not found' });
  db.brands = db.brands.filter((x) => x.id !== b.id);
  db.processes = db.processes.filter((p) => p.brandId !== b.id);
  db.roster.crossCovers = db.roster.crossCovers.filter((c) => c.brandId !== b.id);
  afterSetup(req, res, 'BRAND_REMOVED', `${b.name} offboarded with its processes.`);
});
const validAssigned = (a) => Array.isArray(a) && a.every((x) => db.employees.some((e) => e.id === x));
app.post('/api/processes', opsOnly, (req, res) => {
  const { brandId, name, rule, minStaff, assigned } = req.body;
  if (!db.brands.some((b) => b.id === brandId)) return bad(res, 'unknown brand');
  if (!name || !RULES[rule]) return bad(res, 'name and valid rule required');
  const m = Number(minStaff) || 1;
  if (m < 1 || m > 10) return bad(res, 'minStaff must be 1-10');
  if (!validAssigned(assigned || [])) return bad(res, 'unknown employee in assignment');
  const id = `PR${pad(db.processes.reduce((mx, p) => Math.max(mx, Number(p.id.slice(2)) || 0), 0) + 1)}`;
  db.processes.push({ id, brandId, name: String(name).trim(), code: String(name).trim().slice(0, 3).toUpperCase(), rule, minStaff: m, assigned: assigned || [] });
  afterSetup(req, res, 'PROCESS_ADDED', `${name} added to ${db.brands.find((b) => b.id === brandId).name} (${RULES[rule]}, min ${m}).`);
});
app.put('/api/processes/:id', opsOnly, (req, res) => {
  const p = db.processes.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  if (req.body.rule !== undefined) { if (!RULES[req.body.rule]) return bad(res, 'invalid rule'); p.rule = req.body.rule; }
  if (req.body.minStaff !== undefined) { const m = Number(req.body.minStaff); if (!(m >= 1 && m <= 10)) return bad(res, 'minStaff must be 1-10'); p.minStaff = m; }
  if (req.body.assigned !== undefined) { if (!validAssigned(req.body.assigned)) return bad(res, 'unknown employee in assignment'); p.assigned = req.body.assigned; }
  afterSetup(req, res, 'PROCESS_UPDATED', `${p.name} (${db.brands.find((b) => b.id === p.brandId).name}) updated: ${RULES[p.rule]}, min ${p.minStaff}, ${p.assigned.length} assigned.`);
});
app.delete('/api/processes/:id', opsOnly, (req, res) => {
  const p = db.processes.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  db.processes = db.processes.filter((x) => x.id !== p.id);
  db.roster.crossCovers = db.roster.crossCovers.filter((c) => c.processId !== p.id);
  afterSetup(req, res, 'PROCESS_REMOVED', `${p.name} removed.`);
});
app.post('/api/holidays', opsOnly, (req, res) => {
  const { date, name } = req.body;
  if (!validDate(date) || !name) return bad(res, 'valid date and name required');
  if (db.holidays.some((h) => h.date === date)) return bad(res, 'holiday already exists');
  db.holidays.push({ date, name: String(name).trim() });
  db.holidays.sort((a, b) => a.date.localeCompare(b.date));
  afterSetup(req, res, 'HOLIDAY_ADDED', `${name} on ${date} added. Regenerate to apply holiday offs.`);
});
app.delete('/api/holidays/:date', opsOnly, (req, res) => {
  db.holidays = db.holidays.filter((h) => h.date !== req.params.date);
  afterSetup(req, res, 'HOLIDAY_REMOVED', `Holiday ${req.params.date} removed.`);
});
app.post('/api/leaves', (req, res) => {
  const { empId, from, to, type, note } = req.body;
  const emp = db.employees.find((e) => e.id === empId);
  if (!emp || !validDate(from) || !validDate(to) || from > to) return bad(res, 'valid employee and date range required');
  if (req.actor.id !== 'ops' && req.actor.podId !== emp.podId) return res.status(403).json({ error: 'Pod Leads can only add leave for their own pod.' });
  const t = ['L', 'C', 'E'].includes(type) ? type : 'L';
  db.leaves.push({ id: uid('LV'), empId, from, to, type: t, note: note || '' });
  for (const d of daysOf(db.roster.month)) {
    if (d >= from && d <= to && !db.roster.cells[empId][d].locked) db.roster.cells[empId][d] = { s: leaveStatus(t), locked: false };
  }
  db.roster.crossCovers = db.roster.crossCovers.filter((c) => !(c.empId === empId && c.date >= from && c.date <= to));
  afterSetup(req, res, 'LEAVE_ADDED', `${t === 'C' ? 'Comp-off' : t === 'E' ? 'Emergency absence' : 'Leave'} for ${emp.name}: ${from} → ${to}.`);
});
app.delete('/api/leaves/:id', opsOnly, (req, res) => {
  const l = db.leaves.find((x) => x.id === req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  db.leaves = db.leaves.filter((x) => x.id !== l.id);
  for (const d of daysOf(db.roster.month)) {
    const c = db.roster.cells[l.empId] && db.roster.cells[l.empId][d];
    if (c && d >= l.from && d <= l.to && !c.locked && ['L', 'C'].includes(c.s)) db.roster.cells[l.empId][d] = { s: 'W', locked: false };
  }
  const emp = db.employees.find((e) => e.id === l.empId);
  afterSetup(req, res, 'LEAVE_REMOVED', `Leave for ${emp ? emp.name : l.empId} (${l.from} → ${l.to}) cancelled.`);
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

load();
if (require.main === module) {
  app.listen(PORT, () => console.log(`Smart Roster running on http://localhost:${PORT}  (store: ${DB_PATH})`));
}
module.exports = { app, solve, evaluate, seed, STRATEGIES, daysOf, verifyAudit };
