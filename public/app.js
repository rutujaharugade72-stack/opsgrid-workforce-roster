/* OpsGrid — client (vanilla JS, no build step). Author: Rutuja Tanaji Harugade */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const STATUS_LABEL = { W: 'Working', WO: 'Weekly Off', L: 'Leave', C: 'Comp-Off', H: 'Holiday' };
  const SHOW = { W: 'W', WO: 'O', L: 'L', C: 'C', H: 'H' };
  const CYCLE = ['W', 'WO', 'L', 'C', 'H'];
  const LEAVE_LABEL = { L: 'Leave', C: 'Comp-Off', E: 'Emergency Absence' };

  let S = null;
  const ui = {
    view: 'dashboard', actor: localStorage.getItem('sr-actor') || 'ops',
    rosterTab: 'company', filter: '', search: '',
    conflictTab: 'blocking', dateFilter: null, setupTab: 'employees',
    sim: null, simForm: null, compare: null
  };

  /* ---------------- API ---------------- */
  async function api(method, url, body) {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'x-actor': ui.actor }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }
  async function mutate(method, url, body, okMsg) {
    try {
      const data = await api(method, url, body);
      if (data && data.roster) { S = data; ui.compare = null; }
      render();
      if (okMsg) toast(okMsg);
      return data;
    } catch (err) { toast(err.message, true); return null; }
  }
  let toastTimer;
  function toast(msg, err) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (err ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3800);
  }

  /* ---------------- Lookups ---------------- */
  const emp = (id) => S.employees.find((e) => e.id === id);
  const brand = (id) => S.brands.find((b) => b.id === id);
  const proc = (id) => S.processes.find((p) => p.id === id);
  const pod = (id) => S.pods.find((p) => p.id === id);
  const podName = (id) => (pod(id) || {}).name || 'Cross-Pod';
  const days = () => Object.keys(S.roster.cells[S.employees[0].id] || {}).sort();
  const dowOf = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
  const dayNum = (d) => Number(d.slice(8));
  const fmt = (d) => `${DOW[dowOf(d)]} ${dayNum(d)}`;
  const procsOf = (eid) => S.processes.filter((p) => p.assigned.includes(eid));
  const brandsOf = (eid) => [...new Set(procsOf(eid).map((p) => p.brandId))].map(brand);
  const isHol = (d) => S.holidays.some((h) => h.date === d);
  const blocking = () => S.evaluation.issues.filter((i) => i.blocking);
  const advisory = () => S.evaluation.issues.filter((i) => !i.blocking);
  const ruleCls = (r) => (r === '365_days' ? 'r365' : r === 'skip_holidays' ? 'rsh' : 'rssh');
  const ruleShort = (r) => (r === '365_days' ? '365 days' : r === 'skip_holidays' ? 'Holidays off' : 'Sun + holidays off');
  const actorObj = () => (ui.actor === 'ops' ? { id: 'ops', podId: null } : { id: ui.actor, podId: (emp(ui.actor) || {}).podId });
  function subtitle(e) {
    const bs = brandsOf(e.id).map((b) => b.name);
    return `${podName(e.podId)} · ${e.role}${bs.length ? ' · ' + bs.join(', ') : ''}`;
  }

  const legendHtml = () => `<span><i style="background:#fff;border:1px solid #CBD5E1"></i>W Working</span><span><i style="background:var(--s-wo-bg)"></i>O Weekly Off</span><span><i style="background:var(--s-l-bg)"></i>L Leave</span><span><i style="background:var(--s-c-bg)"></i>C Comp-Off</span><span><i style="background:var(--s-h-bg)"></i>H Holiday</span>`;

  /* ---------------- Shell ---------------- */
  function renderShell() {
    const b = S.evaluation.metrics.blockingErrors;
    const badge = $('#conflict-badge');
    badge.textContent = b;
    badge.className = 'badge-red' + (b ? '' : ' zero');
    $('#audit-count').textContent = S.auditCount;
    $('#audit-badge').textContent = S.auditVerified ? '✔ verified' : '✖ broken';
    $('#audit-badge').className = 'og-verify' + (S.auditVerified ? '' : ' bad');
    const [yy, mm] = S.roster.month.split('-');
    $('#crumb-month').textContent = new Date(Date.UTC(+yy, +mm - 1, 1)).toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    const sel = $('#actor');
    sel.innerHTML = S.actors.map((a) => `<option value="${a.id}" ${a.id === ui.actor ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
    document.querySelectorAll('.nav-item[data-view]').forEach((n) => n.classList.toggle('active', n.dataset.view === ui.view));
    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    $('#view-' + ui.view).classList.remove('hidden');
  }

  function render() {
    if (!S) return;
    renderShell();
    ({ dashboard: renderDashboard, roster: renderRoster, conflicts: renderConflicts, compare: renderCompare, setup: renderSetup, workload: renderWorkload, design: renderDesign })[ui.view]();
    if (!$('#drawer').classList.contains('hidden')) renderAudit();
  }
  function go(view) { ui.view = view; render(); window.scrollTo(0, 0); }

  /* ---------------- Dashboard ---------------- */
  function renderDashboard() {
    const m = S.evaluation.metrics, daily = S.evaluation.daily, g = S.governance, isOps = ui.actor === 'ops';
    const max = Math.max(...daily.map((d) => d.off), 1);
    const bars = daily.map((d) => `
      <div class="bar-wrap ${d.blocking ? 'gap' : d.spofRisk ? 'risk' : ''}" data-day="${d.date}" title="${fmt(d.date)}: ${d.off} off, ${d.working} working${d.blocking ? `, ${d.blocking} blocking gap(s)` : ''}">
        ${d.blocking ? `<span class="bar-badge">${d.blocking}</span>` : ''}<div class="bar" style="height:${Math.max(3, (d.off / max) * 100)}%"></div></div>`).join('');
    const x = daily.map((d) => `<span style="${[0, 6].includes(dowOf(d.date)) ? 'color:var(--ink);font-weight:600' : ''}">${dayNum(d.date)}</span>`).join('');
    const stIdx = g.stage === 'published' ? 3 : g.stage === 'signoff' ? 1 : 0;
    const steps = ['Draft', 'Pod Sign-Off', 'Published'].map((s, i) => `<div class="step ${i < stIdx ? 'done' : i === stIdx ? 'current' : ''}"><div class="bub">${i < stIdx ? '✓' : i + 1}</div>${s}</div>`).join('');
    const pills = S.pods.map((p) => {
      const so = g.signoffs[p.id], mine = ui.actor === p.leadId;
      return `<button class="pill ${so ? 'signed' : ''} ${mine ? 'mine' : ''}" data-signoff="${p.id}" title="${so ? 'Signed by ' + esc(so.by) : mine ? 'Click to sign off' : 'Switch “Acting As” to this pod lead'}">${so ? '✓ ' : ''}${esc(p.name)}</button>`;
    }).join('');
    const podCards = S.pods.map((p) => {
      const gaps = blocking().filter((i) => i.podId === p.id).length;
      const pp = S.processes.filter((q) => (brand(q.brandId) || {}).podId === p.id).length;
      const cov = pp ? Math.max(0, 100 - (gaps / (pp * days().length)) * 100).toFixed(1) : '100.0';
      return `<div class="og-pod ${gaps ? 'gap' : ''}"><div class="muted">${esc(p.name)} · Lead ${esc((emp(p.leadId) || {}).name)}</div><b>${cov}%</b> <span class="muted">coverage · ${gaps} active gap${gaps === 1 ? '' : 's'}</span></div>`;
    }).join('');
    $('#view-dashboard').innerHTML = `
      <div class="card og-strip">
        <input type="month" id="month" class="input" value="${esc(S.roster.month)}" />
        <select id="strategy" class="input">${S.strategies.map((s) => `<option value="${s.key}" ${s.key === S.roster.strategy ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select>
        <button class="btn btn-primary" id="btn-generate" ${isOps ? '' : 'disabled'}>Generate Roster</button>
        <button class="btn btn-outline" id="btn-reset" ${isOps ? '' : 'disabled'}>Reset Data</button>
        <div class="pipeline">${steps}</div><div class="pills">${pills}</div>
        <button class="btn btn-primary" id="btn-publish" style="margin-left:auto" ${g.canPublish && isOps ? '' : 'disabled'} title="${g.blockers.map(esc).join(' · ')}">${g.stage === 'published' ? 'Published ✓' : 'Publish Roster'}</button>
      </div>
      <div class="grid-4" style="margin-bottom:14px">
        <div class="card kpi ${m.blockingErrors ? 'bad' : 'good'}"><div class="lbl">Blocking SLA Gaps</div><div class="val">${m.blockingErrors}</div><div class="sub">${m.p1} P1 · ${m.p2} P2</div></div>
        <div class="card kpi warn"><div class="lbl">Preference Overrides</div><div class="val">${m.preferencesMissed}</div><div class="sub">${m.preferenceWarnings} P3 advisories</div></div>
        <div class="card kpi ${m.coveragePercent === 100 ? 'good' : ''}"><div class="lbl">Process-Day Coverage</div><div class="val">${m.coveragePercent}%</div><div class="sub">${m.coveredProcessDays} / ${m.totalProcessDays} covered</div></div>
        <div class="card kpi"><div class="lbl">Fairness &amp; Burnout Index</div><div class="val">${m.fairnessScore}<span style="font-size:16px;color:var(--muted)">/100</span></div><div class="sub">Jain fairness · ${m.spofRiskDays} SPOF days</div></div>
      </div>
      <div class="og-3col">
        <div class="card"><div class="card-head"><div><h3>Month at a Glance</h3><div class="muted">Staff off per day · red bars = SLA gaps (click to filter conflicts)</div></div></div>
          <div class="chart" id="chart">${bars}</div><div class="chart-x">${x}</div></div>
        <div class="card"><div class="card-head"><h3>Pod SLA Health</h3></div>${podCards}</div>
        <div class="card"><div class="card-head"><h3>Daily Briefing &amp; Audit</h3></div>
          <button class="btn btn-outline" id="btn-brief" style="width:100%;margin-bottom:10px">Copy Daily Standup Briefing</button>
          <div class="feed">${S.audit.slice(0, 10).map(feedItem).join('')}</div></div>
      </div>`;
    $('#btn-generate').onclick = () => {
      const mVal = document.getElementById('month').value || S.roster.month;
      const sVal = document.getElementById('strategy').value || 'balanced';
      mutate('POST', '/api/generate', { month: mVal, strategy: sVal }, `Generated ${mVal} roster (${sVal})`);
    };
    $('#btn-reset').onclick = () => {
      if (confirm('Reset all sample data, clear manual locks and regenerate?')) {
        const mVal = document.getElementById('month').value || S.roster.month;
        mutate('POST', '/api/reset', { month: mVal }, `Sample data reset for ${mVal}`);
      }
    };
    $('#chart').onclick = (ev) => { const w = ev.target.closest('.bar-wrap.gap'); if (!w) return; ui.dateFilter = w.dataset.day; ui.conflictTab = 'blocking'; go('conflicts'); };
    document.querySelectorAll('[data-signoff]').forEach((b) => { b.onclick = () => mutate('POST', '/api/signoff', { podId: b.dataset.signoff }, 'Pod signed off'); });
    $('#btn-publish').onclick = () => mutate('POST', '/api/publish', {}, 'Roster published');
    $('#btn-brief').onclick = async () => {
      try { const r = await api('GET', '/api/briefing'); await navigator.clipboard.writeText(r.text); toast('Standup briefing copied'); }
      catch (e) { toast('Could not copy: ' + e.message, true); }
    };
  }
  function renderWorkload() {
    api('GET', '/api/workload').then((w) => {
      const sort = ui.wlSort || 'working', dir = ui.wlDir || -1;
      const rows = w.rows.slice().sort((a, b) => (typeof a[sort] === 'string' ? a[sort].localeCompare(b[sort]) : a[sort] - b[sort]) * dir);
      const mx = Math.max(...rows.map((r) => r.working), 1);
      const th = (k, l) => `<th data-sort="${k}">${l}${sort === k ? (dir < 0 ? ' ▼' : ' ▲') : ''}</th>`;
      $('#view-workload').innerHTML = `<div class="card"><div class="card-head"><div><h3>Workload &amp; Fairness · ${esc(w.month)}</h3><div class="muted">Flags: working &gt; 26 days, or 3+ processes with no backup. ${rows.filter((r) => r.risk === 'HIGH').length} flagged.</div></div></div>
        <table class="og-tbl"><thead><tr>${th('name', 'Employee')}${th('working', 'Working Days')}${th('weeklyOff', 'Weekly Offs')}${th('weekendOff', 'Weekend Offs')}${th('brands', 'Brands')}${th('processes', 'Processes')}${th('risk', 'Burnout Risk')}</tr></thead><tbody>
        ${rows.map((r) => `<tr><td>${esc(r.name)}<div class="muted">${esc(podName(r.podId))} · ${esc(r.role)}</div></td><td class="mono">${r.working}<div class="og-meter"><i style="width:${(r.working / mx) * 100}%"></i></div></td><td class="mono">${r.weeklyOff}</td><td class="mono">${r.weekendOff}</td><td class="mono">${r.brands}</td><td class="mono">${r.processes}</td><td>${r.risk === 'HIGH' ? `<span class="og-flag">${esc(r.flags.join(' · '))}</span>` : '<span class="og-ok">OK</span>'}</td></tr>`).join('')}</tbody></table></div>`;
      document.querySelectorAll('#view-workload th[data-sort]').forEach((h) => { h.onclick = () => { ui.wlDir = ui.wlSort === h.dataset.sort ? -(ui.wlDir || -1) : -1; ui.wlSort = h.dataset.sort; renderWorkload(); }; });
    }).catch((e) => toast(e.message, true));
  }
  function renderDesign() {
    $('#view-design').innerHTML = `<div class="card og-doc"><h3>System Design</h3><p style="margin-top:8px">OpsGrid by <b>Rutuja Tanaji Harugade</b>. Node.js + Express, one JSON document store, vanilla JS client, no external services.</p>
      <div class="arch" style="margin:12px 0">Browser (index.html · app.js) ──x-actor──▶ Express API (server.js)
  /api/state ◀ evaluate() P1/P2/P3 · /api/generate ▶ solve() ▶ autoCover()
  /api/compare ▶ 4× solve() · /api/simulate ▶ clone → apply → diff
  /api/workload · /api/briefing (read-only analytics)
  /api/signoff · /api/publish (RBAC gates)  ▶  data/db.json (SHA-256 audit chain)</div>
      ${QA.map(([q, a]) => `<h4>${esc(q)}</h4><p>${esc(a)}</p>`).join('')}</div>`;
  }
  function feedItem(a) {
    return `<div class="feed-item"><span class="tag ${esc(a.category)}">${esc(a.action)}</span><div>${esc(a.detail)}<small>${esc(a.actor)} · ${new Date(a.ts).toLocaleString()}</small></div></div>`;
  }

  /* ---------------- Roster ---------------- */
  function rosterScope() {
    const t = ui.rosterTab;
    let emps = S.employees.slice(), procs = S.processes.slice(), groups = null, extraProcRows = false;
    if (t === 'company') {
      groups = [...S.pods.map((p) => ({ label: `${p.name} · Lead ${(emp(p.leadId) || {}).name}`, ids: S.employees.filter((e) => e.podId === p.id).map((e) => e.id) })), { label: 'Cross-Pod Floaters', ids: S.employees.filter((e) => !e.podId).map((e) => e.id) }];
    } else if (t === 'pod') {
      const pid = ui.filter || S.pods[0].id;
      emps = S.employees.filter((e) => e.podId === pid);
      const bids = S.brands.filter((b) => b.podId === pid).map((b) => b.id);
      procs = S.processes.filter((p) => bids.includes(p.brandId));
    } else if (t === 'brand') {
      const bid = ui.filter || S.brands[0].id;
      procs = S.processes.filter((p) => p.brandId === bid);
      const ids = new Set(procs.flatMap((p) => p.assigned));
      S.roster.crossCovers.filter((c) => c.brandId === bid).forEach((c) => ids.add(c.empId));
      emps = S.employees.filter((e) => ids.has(e.id));
      extraProcRows = true;
    } else if (t === 'process') {
      const pid = ui.filter || S.processes[0].id;
      procs = S.processes.filter((p) => p.id === pid);
      const ids = new Set(procs[0] ? procs[0].assigned : []);
      S.roster.crossCovers.filter((c) => c.processId === pid).forEach((c) => ids.add(c.empId));
      emps = S.employees.filter((e) => ids.has(e.id));
      extraProcRows = true;
    } else if (t === 'employee') {
      const eid = ui.filter || S.employees[0].id;
      emps = S.employees.filter((e) => e.id === eid);
      procs = S.processes.filter((p) => p.assigned.includes(eid));
      extraProcRows = true;
    }
    if (ui.search) {
      const q = ui.search.toLowerCase();
      emps = emps.filter((e) => e.name.toLowerCase().includes(q) || subtitle(e).toLowerCase().includes(q));
    }
    return { emps, procs, groups, extraProcRows };
  }
  function filterOptions() {
    const t = ui.rosterTab;
    if (t === 'company') return '';
    let opts = [];
    if (t === 'pod') opts = S.pods.map((p) => [p.id, p.name]);
    if (t === 'brand') opts = S.brands.map((b) => [b.id, `${b.name} (${podName(b.podId)})`]);
    if (t === 'process') opts = S.processes.map((p) => [p.id, `${brand(p.brandId).name} · ${p.name}`]);
    if (t === 'employee') opts = S.employees.map((e) => [e.id, `${e.name} (${podName(e.podId)})`]);
    const cur = ui.filter || opts[0][0];
    return `<select class="input" id="r-filter">${opts.map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  }
  function renderRoster() {
    const ds = days();
    const { emps, procs, groups, extraProcRows } = rosterScope();
    const gapSet = new Set(blocking().map((i) => `${i.processId}|${i.date}`));
    const coverSet = new Set(S.roster.crossCovers.map((c) => `${c.empId}|${c.date}`));
    const head = `<tr><th class="rowhead">Employee / Process</th>${ds.map((d) => `<th class="${[0, 6].includes(dowOf(d)) ? 'we' : ''} ${isHol(d) ? 'hol' : ''}" title="${isHol(d) ? esc(S.holidays.find((h) => h.date === d).name) : ''}">${DOW[dowOf(d)][0]}<br>${dayNum(d)}</th>`).join('')}</tr>`;
    const empRow = (e) => {
      const ps = procsOf(e.id);
      return `<tr><td class="rowhead"><div class="nm">${esc(e.name)}</div><div class="sb">${esc(subtitle(e))}</div></td>${ds.map((d) => {
        const c = S.roster.cells[e.id][d];
        const gap = c.s !== 'W' && ps.some((p) => gapSet.has(`${p.id}|${d}`));
        const cv = c.s === 'W' && coverSet.has(`${e.id}|${d}`);
        const tip = `${e.name} · ${fmt(d)} · ${STATUS_LABEL[c.s]}${c.locked ? ' · locked (manual)' : ''}${gap ? ' · causing SLA gap' : ''}${cv ? ' · cross-covering' : ''} — click to choose status`;
        return `<td class="cell ${c.s}${gap ? ' gapcause' : ''}${cv ? ' cover' : ''}" data-e="${e.id}" data-d="${d}" title="${esc(tip)}">${SHOW[c.s]}${c.locked ? '<span class="lock">🔒</span>' : ''}</td>`;
      }).join('')}</tr>`;
    };
    let body = '';
    if (groups) {
      for (const g of groups) {
        const list = emps.filter((e) => g.ids.includes(e.id));
        if (!list.length) continue;
        body += `<tr class="group"><td class="rowhead">${esc(g.label)}</td><td colspan="${ds.length}"></td></tr>` + list.map(empRow).join('');
      }
    } else body = emps.map(empRow).join('');
    if (!emps.length) body = `<tr><td class="rowhead muted">No employees match</td><td colspan="${ds.length}"></td></tr>`;
    const cov = S.evaluation.coverage;
    if (extraProcRows) {
      body += `<tr class="group"><td class="rowhead">Process coverage (working / required)</td><td colspan="${ds.length}"></td></tr>`;
      for (const p of procs) {
        body += `<tr class="proc-row"><td class="rowhead"><div class="nm">${esc(brand(p.brandId).name)} · ${esc(p.name)}</div><div class="sb">${ruleShort(p.rule)} · min ${p.minStaff} · ${p.assigned.length} assigned</div></td>${ds.map((d) => {
          const c = cov[p.id] && cov[p.id][d];
          if (!c) return '<td class="proc-cell cov-na">—</td>';
          return `<td class="proc-cell ${c.w < c.r ? 'cov-bad' : 'cov-ok'}" title="${c.covers.length ? 'Cross-cover: ' + esc(c.covers.map((x) => emp(x).name).join(', ')) : ''}">${c.w}/${c.r}</td>`;
        }).join('')}</tr>`;
      }
    }
    const covRow = `<tr class="covrow"><td class="rowhead"><b>Daily Coverage</b><div class="sb">Working / Required (process-days)</div></td>${ds.map((d) => {
      let w = 0, r = 0;
      for (const p of procs) { const c = cov[p.id] && cov[p.id][d]; if (c) { w += Math.min(c.w, c.r); r += c.r; } }
      if (!r) return '<td class="cov-na">—</td>';
      return `<td class="${w < r ? 'cov-bad' : 'cov-ok'}">${w}/${r}</td>`;
    }).join('')}</tr>`;

    let summary = '';
    if (ui.rosterTab === 'employee' && emps[0]) {
      const e = emps[0];
      const cnt = (s) => ds.filter((d) => S.roster.cells[e.id][d].s === s).length;
      const covers = S.roster.crossCovers.filter((c) => c.empId === e.id).length;
      summary = `<div class="emp-summary">
        <div class="chip"><b>${cnt('W')}</b>Working days</div><div class="chip"><b>${cnt('WO')}</b>Weekly offs</div><div class="chip"><b>${cnt('L')}</b>Leave</div>
        <div class="chip"><b>${cnt('C')}</b>Comp-offs</div><div class="chip"><b>${cnt('H')}</b>Holidays</div><div class="chip"><b>${covers}</b>Cross-cover slots</div>
        <div class="chip"><b>${e.preferredOff.map((x) => DOW[x]).join('/') || '—'}</b>Preferred off</div></div>`;
    }
    const empIds = new Set(emps.map((e) => e.id));
    const procIds = new Set(procs.map((p) => p.id));
    const viewIssues = S.evaluation.issues.filter((i) => (i.processId ? procIds.has(i.processId) : empIds.has(i.empId)));
    $('#view-roster').innerHTML = `
      <div class="toolbar">
        <div class="seg" id="r-tabs">${['company', 'pod', 'brand', 'process', 'employee'].map((t) => `<button data-t="${t}" class="${ui.rosterTab === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
        ${filterOptions()}
        <input class="input" id="r-search" placeholder="Search employee, pod, brand…" value="${esc(ui.search)}" style="width:220px" />
        <div class="spacer"></div>
        <button class="btn btn-outline btn-sm" id="r-csv">Export CSV</button>
        <button class="btn btn-outline btn-sm" id="r-xls">Export Excel (.xls)</button>
      </div>
      ${summary}
      <div class="legend" style="margin-bottom:10px">${legendHtml()}<span>🔒 manual lock</span><span><i style="background:#fff;box-shadow:inset 0 0 0 2px var(--crit)"></i>absence causing gap</span><span><i style="background:var(--accent);border-radius:50%"></i>cross-covering</span></div>
      <div class="matrix-wrap"><table class="matrix" id="matrix"><thead>${head}</thead><tbody>${body}${covRow}</tbody></table></div>
      <div class="card" style="margin-top:14px">
        <div class="card-head"><div><h3>Conflicts in Current View</h3><div class="muted">${viewIssues.filter((i) => i.blocking).length} blocking · ${viewIssues.filter((i) => !i.blocking).length} advisory</div></div><button class="btn btn-outline btn-sm" id="r-goconf">Open Conflicts</button></div>
        ${viewIssues.length ? viewIssues.slice(0, 8).map((i) => `<div class="issue ${i.severity}" style="padding:10px"><div class="issue-top"><span class="sev ${i.severity}">${i.severity}</span><b style="font-size:13px">${esc(i.title)}</b></div><p style="margin-top:4px">${esc(i.message)}</p></div>`).join('') + (viewIssues.length > 8 ? `<div class="muted">+ ${viewIssues.length - 8} more in Conflicts</div>` : '') : '<div class="empty">No conflicts in this view.</div>'}
      </div>`;
    document.querySelectorAll('#r-tabs button').forEach((b) => { b.onclick = () => { ui.rosterTab = b.dataset.t; ui.filter = ''; renderRoster(); }; });
    const f = $('#r-filter');
    if (f) f.onchange = () => { ui.filter = f.value; renderRoster(); };
    const sr = $('#r-search');
    sr.oninput = () => { ui.search = sr.value; const pos = sr.selectionStart; renderRoster(); const n = $('#r-search'); n.focus(); n.setSelectionRange(pos, pos); };
    $('#matrix').onclick = (ev) => {
      const td = ev.target.closest('td.cell');
      if (!td) return;
      ev.stopPropagation();
      document.querySelectorAll('.og-cell-menu').forEach((m) => m.remove());
      const { e, d } = td.dataset;
      const cell = S.roster.cells[e][d];
      const rect = td.getBoundingClientRect();
      const menu = document.createElement('div');
      menu.className = 'og-cell-menu';
      menu.style.top = Math.min(window.innerHeight - 230, rect.bottom + 4) + 'px';
      menu.style.left = Math.min(window.innerWidth - 175, rect.left) + 'px';
      menu.innerHTML = CYCLE.map((st) => `<button data-st="${st}" class="${cell.s === st ? 'active' : ''}"><span>${STATUS_LABEL[st]}</span><b>${SHOW[st]}</b></button>`).join('')
        + (cell.locked ? `<button data-unlock="1" style="border-top:1px solid #334155;margin-top:2px;color:#fbbf24"><span>Unlock Cell</span><b>🔓</b></button>` : '');
      document.body.appendChild(menu);
      menu.onclick = (mev) => {
        mev.stopPropagation();
        const btn = mev.target.closest('button');
        if (!btn) return;
        menu.remove();
        if (btn.dataset.unlock) return mutate('PUT', '/api/cell', { empId: e, date: d, unlock: true }, 'Cell unlocked');
        mutate('PUT', '/api/cell', { empId: e, date: d, status: btn.dataset.st }, `${emp(e).name} · ${fmt(d)} → ${STATUS_LABEL[btn.dataset.st]} (locked)`);
      };
      setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
    };
    $('#r-csv').onclick = () => exportGrid(emps, procs, 'csv');
    $('#r-xls').onclick = () => exportGrid(emps, procs, 'xls');
    $('#r-goconf').onclick = () => go('conflicts');
  }
  function exportGrid(emps, procs, kind) {
    const ds = days();
    const rows = [['Employee', 'Pod', 'Role', 'Brands', ...ds]];
    for (const e of emps) rows.push([e.name, podName(e.podId), e.role, brandsOf(e.id).map((b) => b.name).join(' | '), ...ds.map((d) => S.roster.cells[e.id][d].s)]);
    rows.push([]);
    rows.push(['Process coverage', 'Rule', 'Min', 'Brand', ...ds]);
    for (const p of procs) rows.push([p.name, p.rule, p.minStaff, brand(p.brandId).name, ...ds.map((d) => { const c = S.evaluation.coverage[p.id][d]; return c ? `${c.w}/${c.r}` : '-'; })]);
    const name = `roster-${S.roster.month}-${ui.rosterTab}`;
    let blob;
    if (kind === 'csv') {
      const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
      blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    } else {
      const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table border="1">${rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
      blob = new Blob([html], { type: 'application/vnd.ms-excel' });
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name}.${kind}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`Exported ${a.download}`);
  }

  /* ---------------- Conflicts ---------------- */
  function issueCard(i) {
    const canAct = ui.actor === 'ops' || actorObj().podId === i.podId;
    const cands = i.blocking ? (i.candidates.length ? `<div class="cands">${i.candidates.slice(0, 3).map((c, k) => `
        <div class="cand"><span class="score ${c.score >= 60 ? 'hi' : ''}">${c.score}</span>
          <div class="who"><b>${esc(c.name)}</b> <small>${esc(c.tier)} · ${esc(c.podName)} · ${esc(c.role)}</small><div class="tagz">${c.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div></div>
          <button class="btn ${k === 0 ? 'btn-primary' : 'btn-outline'} btn-sm" data-assign="${i.processId}|${i.date}|${c.empId}" ${canAct ? '' : 'disabled title="Not your pod"'}>Assign ${esc(c.name.split(' ')[0])}</button></div>`).join('')}</div>`
      : '<div class="blockers" style="margin-top:8px">No eligible cover is free that day. Unlock an off-day or approve overtime manually.</div>') : '';
    return `<div class="issue ${i.severity}">
      <div class="issue-top"><span class="sev ${i.severity}">${i.severity}${i.severity === 'P1' ? ' · CRITICAL' : i.severity === 'P2' ? ' · HIGH' : ' · ADVISORY'}</span><span class="muted">${esc(i.type)} · ${esc(podName(i.podId))}</span></div>
      <h4>${esc(i.title)}</h4><p>${esc(i.message)}</p>${cands}
      <details class="why"><summary>Explain why it matters</summary><div>${esc(i.whyItMatters)}</div></details></div>`;
  }
  function renderConflicts() {
    const bl = blocking(), adv = advisory(), cv = S.roster.crossCovers;
    let list;
    if (ui.conflictTab === 'blocking') list = bl.filter((i) => !ui.dateFilter || i.date === ui.dateFilter).map(issueCard).join('') || '<div class="empty">✓ No blocking SLA errors. Every required process-day is staffed.</div>';
    else if (ui.conflictTab === 'advisory') list = adv.filter((i) => !ui.dateFilter || i.date === ui.dateFilter).slice(0, 80).map(issueCard).join('') || '<div class="empty">No preference warnings.</div>';
    else list = cv.length ? `<table class="data"><thead><tr><th>Date</th><th>Brand · Process</th><th>Cover</th><th>Tier</th><th>Mode</th><th></th></tr></thead><tbody>${cv.filter((c) => !ui.dateFilter || c.date === ui.dateFilter).sort((a, b) => a.date.localeCompare(b.date)).map((c) => `<tr><td>${fmt(c.date)}</td><td>${esc(brand(c.brandId).name)} · ${esc(proc(c.processId).name)}</td><td>${esc(emp(c.empId).name)}</td><td>${esc(c.tier)}</td><td><span class="rule-tag ${c.mode === 'manual' ? 'r365' : ''}">${c.mode}</span></td><td><button class="link-btn" data-uncover="${c.id}">Remove</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No active cross-covers.</div>';
    const f = ui.simForm || { empId: S.employees[1].id, from: days()[9], to: days()[9], type: 'L' };
    ui.simForm = f;
    $('#view-conflicts').innerHTML = `
      <div class="split">
        <div>
          <div class="tabs" id="c-tabs">
            <button data-t="blocking" class="${ui.conflictTab === 'blocking' ? 'on' : ''}">P1/P2 Blocking Errors<span class="cnt">${bl.length}</span></button>
            <button data-t="advisory" class="${ui.conflictTab === 'advisory' ? 'on' : ''}">P3 Preference Warnings<span class="cnt">${adv.length}</span></button>
            <button data-t="covers" class="${ui.conflictTab === 'covers' ? 'on' : ''}">Active Cross-Covers<span class="cnt">${cv.length}</span></button>
          </div>
          ${ui.dateFilter ? `<div class="filter-note">Showing ${fmt(ui.dateFilter)} only <button class="link-btn" id="c-clear" style="color:var(--accent)">Clear filter ✕</button></div>` : ''}
          <div id="c-list">${list}</div>
        </div>
        <div class="card" style="position:sticky;top:16px">
          <h3>Simulate Availability Change</h3>
          <div class="muted" style="margin-bottom:12px">Preview the downstream SLA cascade across every brand and process an employee touches — before committing.</div>
          <div class="form-grid">
            <label class="full">Employee<select class="input" id="s-emp">${S.employees.map((e) => `<option value="${e.id}" ${e.id === f.empId ? 'selected' : ''}>${esc(e.name)} — ${esc(subtitle(e))}</option>`).join('')}</select></label>
            <label>From<input type="date" class="input" id="s-from" value="${f.from}" /></label>
            <label>To<input type="date" class="input" id="s-to" value="${f.to}" /></label>
            <label class="full">Change Type<select class="input" id="s-type">${Object.entries(LEAVE_LABEL).map(([k, v]) => `<option value="${k}" ${k === f.type ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          </div>
          <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
            <button class="btn btn-outline btn-sm" id="s-demo">Load Single-Resource Brand Demo</button>
            <button class="btn btn-primary btn-sm" id="s-preview">Preview Cascade Impact</button>
            <button class="btn btn-ok btn-sm" id="s-apply">Apply &amp; Auto-Resolve</button>
          </div>
          <div class="sim-out" id="s-out">${simHtml()}</div>
        </div>
      </div>`;
    document.querySelectorAll('#c-tabs button').forEach((b) => { b.onclick = () => { ui.conflictTab = b.dataset.t; renderConflicts(); }; });
    if ($('#c-clear')) $('#c-clear').onclick = () => { ui.dateFilter = null; renderConflicts(); };
    $('#c-list').onclick = (ev) => {
      const a = ev.target.closest('[data-assign]');
      if (a) { const [processId, date, empId] = a.dataset.assign.split('|'); return mutate('POST', '/api/cross-cover', { processId, date, empId }, `${emp(empId).name} assigned as cross-cover`); }
      const u = ev.target.closest('[data-uncover]');
      if (u) mutate('DELETE', '/api/cross-cover/' + u.dataset.uncover, null, 'Cross-cover removed');
    };
    const readForm = () => { ui.simForm = { empId: $('#s-emp').value, from: $('#s-from').value, to: $('#s-to').value, type: $('#s-type').value }; return ui.simForm; };
    ['#s-emp', '#s-from', '#s-to', '#s-type'].forEach((x) => { $(x).onchange = readForm; });
    $('#s-demo').onclick = () => { ui.simForm = { ...S.meta.demo }; ui.sim = null; renderConflicts(); toast(`Demo loaded: ${emp(S.meta.demo.empId).name}, sole owner of ${brandsOf(S.meta.demo.empId).map((b) => b.name).join(', ')}`); };
    $('#s-preview').onclick = async () => {
      try { ui.sim = await api('POST', '/api/simulate', readForm()); renderConflicts(); } catch (err) { toast(err.message, true); }
    };
    $('#s-apply').onclick = async () => {
      const body = readForm();
      const r = await mutate('POST', '/api/simulate/apply', body, 'Change applied — gaps auto-resolved where a cover was free');
      if (r) ui.sim = null, renderConflicts();
    };
  }
  function simHtml() {
    const s = ui.sim;
    if (!s) return '<div class="empty" style="padding:18px">Pick an employee and dates, then preview the cascade.</div>';
    return `<div class="sim-sum"><div><b style="color:${s.summary.newBlocking ? 'var(--crit)' : 'var(--ok)'}">${s.summary.newBlocking}</b><span class="muted">new blocking gaps</span></div><div><b>${s.summary.brandsAffected}</b><span class="muted">brands affected</span></div><div><b>${s.summary.autoResolvable}</b><span class="muted">auto-resolvable slots</span></div></div>
      <div class="touched"><b>${esc(s.employee.name)}</b> (${esc(s.employee.pod)}) touches ${s.touched.length} process(es):<ul>${s.touched.map((t) => `<li>${esc(t.brand)} · ${esc(t.process)} — ${esc(ruleShort(Object.keys(S.rules).find((k) => S.rules[k] === t.rule)))} · min ${t.minStaff} · team of ${t.teamSize}${t.teamSize === 1 ? ' <b style="color:var(--crit)">(single-resource)</b>' : ''}</li>`).join('') || '<li>No direct process ownership (cover role)</li>'}</ul>${s.droppedCovers ? `<div class="blockers">Also drops ${s.droppedCovers} cross-cover slot(s) this person was holding.</div>` : ''}</div>
      ${s.impacts.map((i) => `<div class="issue ${i.severity}" style="padding:10px"><div class="issue-top"><span class="sev ${i.severity}">${i.severity}</span><b style="font-size:12.5px">${esc(i.title)}</b></div><div class="muted" style="margin-top:4px">Best cover: ${i.candidates.length ? i.candidates.map((c) => `${esc(c.name)} (${c.score}, ${esc(c.tier)})`).join(' · ') : 'none free'}</div></div>`).join('') || '<div class="empty" style="padding:14px">No new SLA gaps — remaining staff absorb this change.</div>'}
      ${s.impacts.length ? `<div class="muted" style="margin-top:6px">After auto-resolve: ${Math.max(0, s.summary.remainingAfterAutoResolve)} new gap(s) would remain for manual action.</div>` : ''}`;
  }

  /* ---------------- Compare ---------------- */
  async function renderCompare() {
    const box = $('#view-compare');
    if (!ui.compare || ui.compare.month !== S.roster.month) {
      box.innerHTML = '<div class="empty">Running all 4 strategies through the solver…</div>';
      try { ui.compare = await api('GET', '/api/compare?month=' + S.roster.month); } catch (err) { box.innerHTML = `<div class="empty">${esc(err.message)}</div>`; return; }
      if (ui.view !== 'compare') return;
    }
    const c = ui.compare;
    const order = ['balanced', 'fairness', 'preference', 'lowest_risk'];
    const plans = order.map((k) => c.plans.find((p) => p.key === k));
    const bestOf = (key, dir) => { const vals = plans.map((p) => p.metrics[key]); return dir === 'min' ? Math.min(...vals) : Math.max(...vals); };
    const row = (p, key, label, dir, suffix = '') => {
      const v = p.metrics[key];
      const isBest = v === bestOf(key, dir);
      return `<div class="metric"><span>${label}</span><b class="${isBest ? 'good' : key === 'blockingErrors' && v > 0 ? 'bad' : ''}">${v}${suffix}</b></div>`;
    };
    box.innerHTML = `<div class="muted" style="margin-bottom:16px">Same constraints, four objective functions. Hard SLA coverage is enforced in every plan; they differ only in how slack is spent. Green = best in row.</div>
      <div class="cmp">${plans.map((p) => `
        <div class="card plan ${p.key === c.best ? 'best' : ''} ${p.key === c.current ? 'current' : ''}">
          ${p.key === c.best ? '<span class="best-badge">BEST OVERALL</span>' : ''}
          <h3>${esc(p.label)}${p.key === 'balanced' ? ' <span class="muted">(Recommended)</span>' : ''}</h3>
          <p>${esc(p.blurb)}</p>
          ${row(p, 'blockingErrors', 'Blocking errors', 'min')}
          ${row(p, 'coveragePercent', 'Coverage', 'max', '%')}
          ${row(p, 'preferenceWarnings', 'Preference warnings', 'min')}
          ${row(p, 'preferencesMissed', 'Preferences missed', 'min')}
          ${row(p, 'fairnessScore', 'Fairness score', 'max', '/100')}
          ${row(p, 'spofRiskDays', 'SPOF risk days', 'min')}
          ${row(p, 'crossCovers', 'Cross-cover slots', 'min')}
          <div class="metric"><span>Cells changed vs current</span><b>${p.metrics.cellsChanged}</b></div>
          <button class="btn ${p.key === c.current ? 'btn-outline' : 'btn-primary'}" data-plan="${p.key}" ${ui.actor === 'ops' ? '' : 'disabled title="Operations Manager only"'}>${p.key === c.current ? 'Current Plan · Re-apply' : 'Use This Plan'}</button>
        </div>`).join('')}</div>`;
    box.querySelectorAll('[data-plan]').forEach((b) => { b.onclick = () => mutate('POST', '/api/apply-plan', { strategy: b.dataset.plan }, 'Plan applied — roster returned to Draft'); });
  }

  /* ---------------- Setup ---------------- */
  function renderSetup() {
    const t = ui.setupTab;
    const tabs = `<div class="tabs" id="st-tabs">${[['employees', 'Employees'], ['pods', 'Pods'], ['brands', 'Brands & Processes'], ['holidays', 'Holidays'], ['leaves', 'Leaves']].map(([k, l]) => `<button data-t="${k}" class="${t === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const podOpts = (sel) => S.pods.map((p) => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    const empOpts = () => S.employees.map((e) => `<option value="${e.id}">${esc(e.name)}</option>`).join('');
    const dayChecks = (name) => DOW.map((d, i) => `<label style="flex-direction:row;align-items:center;gap:3px"><input type="checkbox" name="${name}" value="${i}" />${d}</label>`).join('');
    let html = '';
    if (t === 'employees') {
      html = `<form class="inline-form" id="f-emp"><label>Name<input class="input" name="name" required placeholder="Full name" /></label><label>Pod<select class="input" name="podId"><option value="">Cross-Pod</option>${podOpts()}</select></label><label>Role<select class="input" name="role"><option>Associate</option><option>Floater</option></select></label><div style="display:flex;gap:6px;font-size:12px">${dayChecks('pref')}</div><button class="btn btn-primary btn-sm">Add Employee</button></form>
      <table class="data"><thead><tr><th>ID</th><th>Name</th><th>Pod</th><th>Role</th><th>Brands · Processes</th><th>Preferred Off</th><th></th></tr></thead><tbody>${S.employees.map((e) => `<tr><td class="mono">${e.id}</td><td><b>${esc(e.name)}</b></td><td>${esc(podName(e.podId))}</td><td>${esc(e.role)}</td><td>${procsOf(e.id).map((p) => `${esc(brand(p.brandId).name)} · ${esc(p.code || p.name)}`).join('<br>') || '<span class="muted">Cover pool</span>'}</td><td>${e.preferredOff.map((x) => DOW[x]).join(', ') || '—'}</td><td>${e.role === 'Pod Lead' ? '' : `<button class="link-btn" data-del-emp="${e.id}">Remove</button>`}</td></tr>`).join('')}</tbody></table>`;
    } else if (t === 'pods') {
      html = `<form class="inline-form" id="f-pod"><label>Pod name<input class="input" name="name" required placeholder="Pod Echo" /></label><label>Pod lead name<input class="input" name="leadName" required placeholder="Lead full name" /></label><button class="btn btn-primary btn-sm">Create Pod</button></form>
      <table class="data"><thead><tr><th>Pod</th><th>Pod Lead</th><th>Employees</th><th>Brands</th><th>Sign-off</th></tr></thead><tbody>${S.pods.map((p) => `<tr><td><b>${esc(p.name)}</b></td><td>${esc((emp(p.leadId) || {}).name)}</td><td>${S.employees.filter((e) => e.podId === p.id).length}</td><td>${S.brands.filter((b) => b.podId === p.id).map((b) => esc(b.name)).join(', ')}</td><td>${S.governance.signoffs[p.id] ? '✓ ' + esc(S.governance.signoffs[p.id].by) : '<span class="muted">Pending</span>'}</td></tr>`).join('')}</tbody></table>`;
    } else if (t === 'brands') {
      html = `<form class="inline-form" id="f-brand"><label>Brand name<input class="input" name="name" required placeholder="New D2C brand" /></label><label>Pod<select class="input" name="podId">${podOpts()}</select></label><button class="btn btn-primary btn-sm">Onboard Brand</button></form>
      <form class="inline-form" id="f-proc"><label>Brand<select class="input" name="brandId">${S.brands.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select></label><label>Process<select class="input" name="name"><option>Customer Support</option><option>Abandoned Cart Conversions</option><option>NDR Management</option><option>Retention</option></select></label><label>Operating rule<select class="input" name="rule">${Object.entries(S.rules).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label><label>Min staff<input class="input" name="minStaff" type="number" min="1" max="10" value="1" style="width:70px" /></label><label>Assign<select class="input" name="assigned">${empOpts()}</select></label><button class="btn btn-primary btn-sm">Add Process</button></form>
      <table class="data"><thead><tr><th>Brand</th><th>Pod</th><th>Staffing</th><th>Process</th><th>Operating rule</th><th>Min</th><th>Assigned staff</th><th></th></tr></thead><tbody>${S.brands.map((b) => {
        const ps = S.processes.filter((p) => p.brandId === b.id);
        const staff = new Set(ps.flatMap((p) => p.assigned)).size;
        const first = `<td rowspan="${Math.max(ps.length, 1)}"><b>${esc(b.name)}</b><br><button class="link-btn" data-del-brand="${b.id}">Offboard</button></td><td rowspan="${Math.max(ps.length, 1)}">${esc(podName(b.podId))}</td><td rowspan="${Math.max(ps.length, 1)}">${staff === 1 ? '<span class="rule-tag r365">Single-resource</span>' : `<span class="rule-tag rsh">${staff} staff</span>`}</td>`;
        if (!ps.length) return `<tr>${first}<td colspan="5" class="muted">No processes</td></tr>`;
        return ps.map((p, k) => `<tr>${k === 0 ? first : ''}<td>${esc(p.name)}</td><td><select class="input mini-select" data-rule="${p.id}">${Object.keys(S.rules).map((r) => `<option value="${r}" ${r === p.rule ? 'selected' : ''}>${ruleShort(r)}</option>`).join('')}</select></td><td><input class="input mini-select" type="number" min="1" max="10" value="${p.minStaff}" data-min="${p.id}" style="width:56px" /></td><td>${p.assigned.map((x) => `${esc((emp(x) || {}).name)} <button class="link-btn" data-unassign="${p.id}|${x}">×</button>`).join('<br>')}<br><select class="input mini-select" data-assign-to="${p.id}"><option value="">+ assign…</option>${S.employees.filter((e) => !p.assigned.includes(e.id)).map((e) => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select></td><td><button class="link-btn" data-del-proc="${p.id}">Delete</button></td></tr>`).join('');
      }).join('')}</tbody></table>`;
    } else if (t === 'holidays') {
      html = `<form class="inline-form" id="f-hol"><label>Date<input class="input" type="date" name="date" required /></label><label>Name<input class="input" name="name" required placeholder="Holiday name" /></label><button class="btn btn-primary btn-sm">Add Holiday</button></form>
      <table class="data"><thead><tr><th>Date</th><th>Holiday</th><th>Effect</th><th></th></tr></thead><tbody>${S.holidays.map((h) => `<tr><td class="mono">${h.date}</td><td>${esc(h.name)}</td><td class="muted">365-day processes stay staffed; holiday-off processes close; employees whose processes all close get H.</td><td><button class="link-btn" data-del-hol="${h.date}">Remove</button></td></tr>`).join('')}</tbody></table>`;
    } else {
      html = `<form class="inline-form" id="f-leave"><label>Employee<select class="input" name="empId">${empOpts()}</select></label><label>From<input class="input" type="date" name="from" required /></label><label>To<input class="input" type="date" name="to" required /></label><label>Type<select class="input" name="type">${Object.entries(LEAVE_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label><label>Note<input class="input" name="note" placeholder="Optional" /></label><button class="btn btn-primary btn-sm">Add Leave</button></form>
      <table class="data"><thead><tr><th>Employee</th><th>Pod</th><th>From</th><th>To</th><th>Type</th><th>Note</th><th></th></tr></thead><tbody>${S.leaves.slice().sort((a, b) => a.from.localeCompare(b.from)).map((l) => `<tr><td><b>${esc((emp(l.empId) || {}).name)}</b></td><td>${esc(podName((emp(l.empId) || {}).podId))}</td><td class="mono">${l.from}</td><td class="mono">${l.to}</td><td>${LEAVE_LABEL[l.type] || l.type}</td><td class="muted">${esc(l.note)}</td><td><button class="link-btn" data-del-leave="${l.id}">Cancel</button></td></tr>`).join('')}</tbody></table>`;
    }
    $('#view-setup').innerHTML = `<div class="card">${tabs}${ui.actor !== 'ops' ? '<div class="filter-note">You are acting as a Pod Lead — setup changes require the Operations Manager (leaves for your own pod are allowed).</div>' : ''}${html}</div>`;
    document.querySelectorAll('#st-tabs button').forEach((b) => { b.onclick = () => { ui.setupTab = b.dataset.t; renderSetup(); }; });
    const form = (id, fn) => { const f = $(id); if (f) f.onsubmit = (ev) => { ev.preventDefault(); fn(Object.fromEntries(new FormData(f).entries()), f); }; };
    form('#f-emp', (v, f) => mutate('POST', '/api/employees', { ...v, preferredOff: [...f.querySelectorAll('[name=pref]:checked')].map((x) => Number(x.value)) }, 'Employee added'));
    form('#f-pod', (v) => mutate('POST', '/api/pods', v, 'Pod created'));
    form('#f-brand', (v) => mutate('POST', '/api/brands', v, 'Brand onboarded'));
    form('#f-proc', (v) => mutate('POST', '/api/processes', { ...v, minStaff: Number(v.minStaff), assigned: v.assigned ? [v.assigned] : [] }, 'Process added'));
    form('#f-hol', (v) => mutate('POST', '/api/holidays', v, 'Holiday added — regenerate to apply'));
    form('#f-leave', (v) => mutate('POST', '/api/leaves', v, 'Leave recorded and roster re-validated'));
    const box = $('#view-setup');
    box.onclick = (ev) => {
      const t2 = ev.target;
      if (t2.dataset.delEmp && confirm('Remove this employee? Their assignments become open.')) mutate('DELETE', '/api/employees/' + t2.dataset.delEmp, null, 'Employee removed');
      if (t2.dataset.delBrand && confirm('Offboard this brand and its processes?')) mutate('DELETE', '/api/brands/' + t2.dataset.delBrand, null, 'Brand offboarded');
      if (t2.dataset.delProc) mutate('DELETE', '/api/processes/' + t2.dataset.delProc, null, 'Process removed');
      if (t2.dataset.delHol) mutate('DELETE', '/api/holidays/' + t2.dataset.delHol, null, 'Holiday removed');
      if (t2.dataset.delLeave) mutate('DELETE', '/api/leaves/' + t2.dataset.delLeave, null, 'Leave cancelled');
      if (t2.dataset.unassign) { const [pid, eid] = t2.dataset.unassign.split('|'); mutate('PUT', '/api/processes/' + pid, { assigned: proc(pid).assigned.filter((x) => x !== eid) }, 'Assignment removed'); }
    };
    box.onchange = (ev) => {
      const t2 = ev.target;
      if (t2.dataset.rule) mutate('PUT', '/api/processes/' + t2.dataset.rule, { rule: t2.value }, 'Operating rule updated');
      if (t2.dataset.min) mutate('PUT', '/api/processes/' + t2.dataset.min, { minStaff: Number(t2.value) }, 'Minimum staffing updated');
      if (t2.dataset.assignTo && t2.value) mutate('PUT', '/api/processes/' + t2.dataset.assignTo, { assigned: [...proc(t2.dataset.assignTo).assigned, t2.value] }, 'Employee assigned');
    };
  }

  /* ---------------- Audit drawer + Q&A ---------------- */
  async function renderAudit() {
    try {
      const a = await api('GET', '/api/audit');
      $('#audit-verify').innerHTML = a.verified ? `✔ SHA-256 hash chain verified · ${a.entries.length} entries · head <span class="mono">${a.head.slice(0, 12)}…</span>` : `<span style="color:var(--crit)">✖ Chain broken at entry #${a.brokenAt}</span>`;
      $('#audit-list').innerHTML = a.entries.map((e) => `<div class="feed-item"><span class="tag ${esc(e.category)}">#${e.seq}</span><div><b>${esc(e.action)}</b> — ${esc(e.detail)}<small>${esc(e.actor)} (${esc(e.role)}) · ${new Date(e.ts).toLocaleString()}</small><div class="hash">${e.hash}</div></div></div>`).join('');
    } catch (err) { toast(err.message, true); }
  }
  const QA = [
    ['1. How did you model employees, brands, processes, pods, and their relationships?', 'Pods own brands; brands own processes; processes hold the assignment list (employee IDs) plus their own operating rule and minimum headcount. Employees belong to a pod and carry a role (Associate, Pod Lead, Floater) and preferred weekly-off days. Making the process — not the brand — the unit of demand lets one brand run Customer Support 365 days while its NDR desk closes on holidays, and lets one employee hold several processes across brands. A brand\'s operating calendar (derived from its processes\' rules + holidays) is kept separate from the employee\'s personal schedule (the roster cell).'],
    ['2. How does your system generate a roster and determine whether it satisfies the required constraints?', 'Generation is a deterministic greedy constraint solver. It first lays down immovable facts: manual locks, approved leaves/comp-offs and holiday offs. Then, for every employee and every week, it scores each candidate off-day with a cost function: a huge penalty if the off would leave a required process below minimum with no cover, a smaller cost if a same-brand or pod-lead cover can absorb it, plus strategy-weighted soft terms for preference, weekend fairness and pod-level stacking. After placement, an auto-cover pass assigns ranked backups. A separate evaluator then re-checks every process-day independently of the solver and emits P1/P2/P3 issues, so validation never trusts generation.'],
    ['3. How did you handle the difference between single-resource brands and brands with multiple employees?', 'For multi-resource brands, the solver staggers brand-mates\' offs and the first cover tier is “Same Brand & Free” — a teammate already on shift who knows the SOPs. Single-resource brands have no internal slack, so every weekly-off of the owner is a planned gap that must be pre-booked against pod capacity (the pod lead, then the floater). The solver tracks that cover demand per pod per day so it never schedules more single-owner offs on one day than the pod can absorb, and any gap left at 0/1 is escalated as P1 critical.'],
    ['4. What happens when an employee manages all processes for a brand but is unavailable on a required working day?', 'The evaluator flags a P1 for every process of that brand operating that day, explains the business impact (e.g. NDR shipments going RTO), and ranks eligible covers: same-pod lead first, then the cross-pod floater, then other pods\' leads, then same-pod associates as dual-load. One click assigns the cover to all affected processes of that brand at once. The What-If simulator shows this cascade before the leave is approved, and “Apply & Auto-Resolve” books the absence and fills what it can automatically.'],
    ['5. How does your system handle conflicting requirements or insufficient staffing?', 'Hard constraints (client coverage) always beat soft ones (preferences, fairness). When a preference has to lose, the system records a P3 advisory explaining why. When coverage itself is impossible — nobody free — it never silently produces an invalid roster: the gap stays as a blocking P1/P2, the dashboard bar turns crimson, and publishing is gated until a human resolves it by unlocking an off-day, approving overtime or adding a cover.'],
    ['6. Which parts of the process did you automate, and which did you leave under human control? Why?', 'Automated: off-day placement, constraint checking, risk scoring, cover ranking, high-confidence auto-covers, trade-off comparison and audit logging — repetitive, rule-based, error-prone work. Human-controlled: manual overrides (locked so the solver respects them), choosing which strategy to apply, low-confidence covers (dual-load associates), pod-lead sign-off and the final publish. Those are judgement calls with people impact, so the system recommends and explains but a named, audited person decides.'],
    ['7. If the company doubled its team and brand count, what would you change about your solution?', 'Move from the JSON file to Postgres with per-month roster tables and row-level permissions per pod; replace the greedy pass with a CP-SAT/ILP model run as a background job; add skills/certifications per process so cover ranking uses real competence; shift-level (not day-level) scheduling; and pod-scoped regeneration so one pod\'s change does not reshuffle 70 people. The evaluator and audit chain would stay as-is — they already scale linearly.'],
    ['8. If you had one additional week to work on this, what would you improve first?', 'An exact optimiser (ILP) behind the same API so the strategies become provably optimal rather than heuristic, then real authentication behind the RBAC roles, an employee self-service portal for leave and swap requests feeding the simulator, and notification delivery (email/Slack) for the pod alerts already written to the audit log.']
  ];
  function renderQA() {
    $('#qa-body').innerHTML = `<div class="qa"><p style="margin-top:12px">Built by <b>Rutuja Tanaji Harugade</b>. Node.js + Express, a single JSON document store, vanilla JS front-end — zero external services so it boots identically on a laptop, Render or Railway.</p>
      <div class="arch">Browser (index.html · app.js)  ──x-actor header──▶  Express API (server.js)
        │                                                  │
        │  /api/state ◀── evaluate() ── P1/P2/P3 scoring ──┤
        │  /api/generate ─▶ solve(strategy) ─▶ autoCover()  │
        │  /api/compare  ─▶ 4 × solve() + metrics          │
        │  /api/simulate ─▶ clone → apply → diff issues    │
        │  /api/signoff · /api/publish  (RBAC gates)        │
        ▼                                                  ▼
  CSV / XLS export                 data/db.json  (atomic write · SHA-256 audit chain)</div>
      ${QA.map(([q, a]) => `<h4>${esc(q)}</h4><p>${esc(a)}</p>`).join('')}</div>`;
  }

  /* ---------------- Wiring ---------------- */
  function bind() {
    const savedTheme = localStorage.getItem('og-theme') || 'dark';
    document.body.dataset.theme = savedTheme;
    const themeBtn = $('#btn-theme');
    if (themeBtn) {
      themeBtn.textContent = savedTheme === 'dark' ? '☀ Light' : '🌙 Dark';
      themeBtn.onclick = () => {
        const next = document.body.dataset.theme === 'dark' ? 'light' : 'dark';
        document.body.dataset.theme = next;
        localStorage.setItem('og-theme', next);
        themeBtn.textContent = next === 'dark' ? '☀ Light' : '🌙 Dark';
        toast(`Switched to ${next === 'dark' ? 'Dark' : 'Light'} mode`);
      };
    }

    if ($('#nav')) {
      $('#nav').onclick = (ev) => {
        const b = ev.target.closest('[data-view]');
        if (b) {
          if (b.dataset.view === 'conflicts') ui.dateFilter = null;
          go(b.dataset.view);
        }
      };
    }

    if ($('#actor')) {
      $('#actor').onchange = (ev) => {
        ui.actor = ev.target.value;
        localStorage.setItem('sr-actor', ui.actor);
        render();
        toast(`Acting as ${ev.target.selectedOptions[0].text}`);
      };
    }

    const handleGenerate = () =>
      mutate('POST', '/api/generate', {
        month: $('#month')?.value || S.roster.month,
        strategy: $('#strategy')?.value || 'balanced'
      }, 'Roster generated — manual locks preserved');

    const handleReset = () => {
      if (confirm('Reset all sample data, clear manual locks and regenerate?')) {
        mutate('POST', '/api/reset', { month: $('#month')?.value || S.roster.month }, 'Sample data reset');
      }
    };

    if ($('#view')) {
      $('#view').addEventListener('click', (ev) => {
        if (ev.target.closest('#btn-generate')) handleGenerate();
        if (ev.target.closest('#btn-reset')) handleReset();
      });
    }

    if ($('#btn-audit')) {
      $('#btn-audit').onclick = () => {
        $('#drawer')?.classList.remove('hidden');
        $('#drawer-backdrop')?.classList.remove('hidden');
        renderAudit();
      };
    }

    const closeDrawer = () => {
      $('#drawer')?.classList.add('hidden');
      $('#drawer-backdrop')?.classList.add('hidden');
    };
    if ($('#drawer-close')) $('#drawer-close').onclick = closeDrawer;
    if ($('#drawer-backdrop')) $('#drawer-backdrop').onclick = closeDrawer;
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') closeDrawer();
    });
  }

  async function boot() {
    bind();
    try {
      S = await api('GET', '/api/state');
      if (!S.actors.some((a) => a.id === ui.actor)) ui.actor = 'ops';
      render();
    } catch (err) { toast('Could not load workspace: ' + err.message, true); }
  }
  boot();
})();