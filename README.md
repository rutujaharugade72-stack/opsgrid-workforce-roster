# Smart Roster — Governance- & SLA-Driven Workforce Operations Platform
**Live Demo:** https://opsgrid-workforce-roster.onrender.com
**Author:** Rutuja Tanaji Harugade  
**Built for:** Datastraw Tech — AI Internship Assessment (Smart Roster Management System)

> Zero-gap SLA rosters for multi-brand D2C operations.

I rebuilt my earlier roster tool around one idea: **a roster is an operational-risk document, not a calendar.** Every off-day either costs nothing, consumes a planned buffer, or breaches a client SLA. This platform schedules a 34-person, 4-pod, 22-brand operation, scores every gap by client risk, ranks the best cross-cover, simulates the cascade of a leave before it is approved, and refuses to publish an invalid roster until the right pod leads have signed off — all recorded in a hash-chained audit log.

---

## 1. Quick start

```bash
npm install
npm test     # 10 smoke checks against an isolated temp store
npm start    # http://localhost:3000
```

Requirements: **Node.js 18+** (uses built-in `fetch` in tests). No database, no API keys, no build step.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port (Render/Railway inject this) |
| `DB_PATH` | `./data/db.json` | JSON store. Created & seeded automatically if missing |
| `DEFAULT_MONTH` | `2026-12` | Month generated on first boot |

Copy `.env.example` to `.env` if you want to change them (or set them in your host's dashboard).

**Deploy (Render / Railway):** new Web Service → build `npm install` → start `npm start`. The JSON store self-seeds on first boot. On ephemeral disks data resets on redeploy, which is fine for a demo; attach a persistent disk and point `DB_PATH` at it for durability.

### Five-minute demo script
1. Landing page → **Open Operations Dashboard**. 10 blocking errors are visible: Pod Alpha has an offsite on **14 Dec**, so 4 single-resource owners and their pod lead are out together.
2. Click the crimson **14** bar → it opens **Conflicts** filtered to that day. Each P1 card shows ranked covers. Click **Assign …** and the gap disappears.
3. On the right, click **Load Single-Resource Brand Demo** → **Preview Cascade Impact**: the sole owner of PetPal going on leave produces 4 new P1s across 2 processes. Click **Apply & Auto-Resolve**.
4. **Roster** → click any cell to cycle `W → O → L → C → H`. A 🔒 appears; regenerate and the edit survives. Shift+click unlocks it.
5. **Compare** → four plans side by side → **Use This Plan**.
6. Switch **Acting As** to a Pod Lead → sign off that pod's pill. Back as Operations Manager → **Publish Roster** (blocked until every gap is resolved and all 4 pods have signed off).
7. **Audit Log** → every action above, SHA-256 chained, with a ✔ verified badge.

---

## 2. Project structure

```
server.js            Express API + solver + evaluator + governance + audit (single file, no framework magic)
public/index.html    App shell: landing hero, sidebar workspace, drawer, modal
public/style.css     Executive light-mode design system
public/app.js        Vanilla JS client: Dashboard, Roster, Conflicts, Compare, Setup
data/db.json         JSON store (auto-seeded; safe to delete to start fresh)
tests/smoke.js       End-to-end API smoke tests
.env.example         Runtime configuration
```

---

## 3. Data model

```
Pod 1──* Brand 1──* Process *──* Employee
 │                    │ rule: 365_days | skip_holidays | skip_sundays_and_holidays
 └─ leadId ─▶ Employee│ minStaff: n
                      └ assigned: [employeeId]
Employee: { podId, role: Associate | Pod Lead | Floater, preferredOff: [0..6] }
Leave:    { empId, from, to, type: L (leave) | C (comp-off) | E (emergency) }
Holiday:  { date, name }
locks:    { empId: { date: status } }            ← human overrides, survive regeneration
roster:   { month, strategy, cells[empId][date] = { s, locked }, crossCovers[] }
governance: { stage, signoffs{podId}, publishedAt }
audit:    [{ seq, ts, actor, role, action, detail, prevHash, hash }]
```

**Seed dataset** (`seed()` in `server.js`):

- **34 employees**: 4 Pod Leads, 1 cross-pod Floater, 29 brand associates.
- **4 pods**: Alpha (9), Bravo (7), Charlie (9), Delta (8) + floater.
- **22 brands / 44 processes** (2 processes each from Customer Support, Abandoned Cart Conversions, NDR Management and Retention).
- **18 of 22 brands (82%) are single-resource**: one owner runs every process for the brand.
- **4 multi-resource brands** cover every pattern in the brief:
  - *Velvet Vogue*: 3 staff, CS needs **2/day** (overlapping assignment), NDR handled by one of them.
  - *UrbanBrew*: 2 staff on **separate** processes with different rules.
  - *PeakFuel*: 3 staff, CS needs 2/day, Retention owned separately.
  - *GlowTheory*: 3 staff, two people **share** ACC, third owns NDR.
- All 3 operating rules are mixed within the same brand (for example CS runs 365 days while Retention takes Sundays and holidays off).
- Holidays, preferred weekly-offs, approved leaves and comp-offs are seeded so the December 2026 roster has real, explainable conflicts.

---

## 4. The SLA & governance engine

### 4.1 Solver (`solve`)
1. **Fixed facts first**: manual locks → approved leave/comp-off → holiday offs (`H` only when *all* of an employee's processes close that day).
2. **Weekly-off placement**: for every employee and every Monday–Sunday chunk of 5 or more days, score each candidate day:

| Term | Meaning |
|---|---|
| `+0` | No process of the employee operates that day (a free off, such as Sunday for a `skip_sundays_and_holidays` brand) |
| `+60` | Creates a gap but a same-brand teammate is on shift |
| `+120` | Creates a gap the pod lead can absorb (pod cover capacity is tracked per day) |
| `+260` | Only the cross-pod floater can absorb it |
| `+1000` | Unabsorbable: this is effectively a hard constraint |
| `wPref` | Day is not the employee's preferred off |
| `wFair × (weekendOffs − 1)` | Pushes weekend offs toward an equal share |
| `wRisk × (pod offs that day + 2 × brand-mates off)` | Staggers absences to avoid SPOFs |

3. **Auto-cover pass** assigns ranked backups above the strategy's confidence threshold.

The solver is fully deterministic (fixed ordering and tie-breaks), so the same input always produces the same roster.

### 4.2 Four strategies

| Strategy | wPref | wFair | wRisk | Auto-cover threshold |
|---|---|---|---|---|
| Balanced SLA (Recommended) | 10 | 6 | 4 | ≥ 60 (same brand, pod lead, floater) |
| Preference First | 60 | 0 | 1 | ≥ 60 |
| Fairness First | 3 | 40 | 2 | ≥ 60 |
| Lowest Risk (Zero-SPOF) | 3 | 2 | 40 | ≥ 50 (adds cross-pod leads as buffers) |

`GET /api/compare` runs all four and returns `blockingErrors`, `coveragePercent`, `preferenceWarnings`, `preferencesMissed`, `fairnessScore`, `spofRiskDays` and `cellsChanged`. "Best overall" ranks plans by blocking errors first, then coverage, SPOF days, fairness and preferences.

### 4.3 Independent evaluator (`evaluate`)
The evaluator never trusts the solver. It re-checks every operating process-day:

| Severity | Rule | Blocks publish |
|---|---|---|
| **P1 Critical** | Required process at `0/n`: no one working (complete SLA breach) | Yes |
| **P2 High** | Working, but below minimum headcount (for example `1/2`) | Yes |
| **P3 Advisory** | Preferred weekly-off overridden; a 7-day stretch with no off; one person covering 2+ external brands on the same day | No |

- **Fairness score** = Jain's fairness index over weekend-offs per employee × 100 (100 = perfectly equal).
- **SPOF risk day** = a day with a gap, or any process at exactly its minimum with no eligible backup free.

### 4.4 Ranked cross-cover engine
For each P1/P2 gap, every working employee is scored:

| Score | Tier | Reason |
|---|---|---|
| 90 | Same Brand & Free | Knows the SOPs and is already on shift |
| 75 | Same Pod & Idle | Pod lead with no own queue |
| 62 | Cross-Pod Floater | Dedicated multi-brand floater |
| 52 | Cross-Pod Floater | Another pod's lead acting as a buffer |
| 40 | Same Pod (Dual Load) | Associate carrying their own brand as well |

A person can cover only **one external brand per day**. `POST /api/cross-cover` assigns the cover to **every** affected process of that brand at once. Each card also carries a plain-English `whyItMatters` (for example, NDR gaps mean shipments go RTO).

### 4.5 Human control: locks, simulation, governance
- **Manual locks**: `PUT /api/cell` writes to `db.locks`; regeneration starts from the locks, so human overrides are never silently undone. **Reset Sample Data** clears them.
- **What-If simulator**: `POST /api/simulate` clones the roster, applies the absence and diffs blocking issues before and after. It reports touched processes, new P1/P2s, dropped covers and how many slots auto-resolve could fill. `POST /api/simulate/apply` commits the change, records the leave and auto-resolves.
- **RBAC** (the `x-actor` header is set by the *Acting As* switcher):
  - **Operations Manager**: generate, compare/apply, setup, publish, edit any cell.
  - **Pod Lead**: edit cells, covers and leave *only for their own pod*; sign off *only their own pod*. They cannot generate or publish.
- **Pipeline**: `Draft → Pod Lead Sign-Off → Published`.
  - A pod cannot sign off while it has blocking gaps.
  - Publishing requires 0 blocking errors **and** all pods signed off.
  - Any edit revokes the affected pod's sign-off. An edit after publishing returns the roster to Draft and logs `POST_PUBLISH_CHANGE`.
- **Tamper-evident audit**: every entry stores `hash = SHA-256(prevHash + entry)`. `GET /api/audit` re-verifies the whole chain, and editing any past entry by hand breaks verification from that entry onward.

### 4.6 API summary
`GET /api/state` · `POST /api/generate` · `GET /api/compare` · `POST /api/apply-plan` · `PUT /api/cell` · `POST|DELETE /api/cross-cover` · `POST /api/simulate` · `POST /api/simulate/apply` · `POST /api/signoff` · `POST /api/publish` · `POST /api/reset` · `GET /api/audit` · CRUD on `/api/employees`, `/api/pods`, `/api/brands`, `/api/processes`, `/api/holidays`, `/api/leaves`.

---

## 5. Tests
`npm test` boots the app on a random port with a throwaway store and checks:

1. The seed matches the brief (34 / 4 / 22 / 44, about 80% single-resource, a 2+ staff process, all 3 rules).
2. Generation honours leaves and gives everyone weekly offs.
3. P1 detection.
4. P2 detection and simulation.
5. Cross-cover resolution.
6. Manual locks surviving regeneration.
7. The 4-plan comparison and apply.
8. RBAC and publish gating, including post-publish revert.
9. Audit chain verification and tamper detection.
10. Reset.

---

## 6. Section 8 — How I think

**1. How did you model employees, brands, processes, pods, and their relationships?**  
Pods own brands, brands own processes, and the **process is the unit of demand**: it carries its own operating rule, its minimum headcount and the list of assigned employees. Because of that, one brand can run Customer Support 365 days while its NDR desk closes on holidays. Employees can hold processes across several brands, and coverage is checked per process, never per person. Employees carry a pod, a role (Associate / Pod Lead / Floater) and preferred offs. I kept the *brand's operating calendar* (rules + holidays) separate from the *employee's schedule* (roster cells). That separation is what makes the gaps computable.

**2. How does your system generate a roster and determine whether it satisfies the required constraints?**  
A deterministic greedy solver lays down immovable facts (locks, leave, holidays). It then places one weekly-off per week per employee by minimising a cost function. Coverage breaches cost far more than anything else, so they behave as hard constraints, while preference, fairness and risk are weighted soft terms. Auto-cover then books high-confidence backups. Validation is a **separate pass**: `evaluate()` recomputes coverage for every operating process-day from the cells alone and emits P1/P2/P3 issues, so a solver bug can never hide a gap.

**3. How did you handle the difference between single-resource brands and brands with multiple employees?**  
Multi-resource brands have internal slack: the solver staggers brand-mates' offs and the first cover tier is a teammate already on shift. Single-resource brands have none, so every weekly-off of the owner is a *planned gap*. The solver books it against pod cover capacity (pod lead first, then the floater) and tracks that demand per pod per day, so it never schedules more single-owner offs on one day than the pod can absorb. A single-resource brand at 0/1 is always P1.

**4. What happens when an employee manages all processes for a brand but is unavailable on a required working day?**  
Every process of that brand operating that day becomes a P1 with a business-impact explanation and a ranked list of covers: same-pod lead, cross-pod floater, other pods' leads, then dual-load associates. One click assigns the cover to *all* the brand's affected processes. Before approving the leave, the What-If simulator shows exactly this cascade, and **Apply & Auto-Resolve** books the absence and fills what it safely can. Whatever is left stays flagged.

**5. How does your system handle conflicting requirements or insufficient staffing?**  
Client coverage always wins over preferences and fairness, and every overridden preference is logged as a P3 with the reason. When coverage is genuinely impossible, the system **does not produce a silently invalid roster**. The gap stays a blocking P1/P2, the day turns crimson on the dashboard, and publishing is gated until a person resolves it: by unlocking an off-day, assigning a dual-load cover or approving overtime. All of these are audited.

**6. Which parts did you automate, and which did you leave under human control? Why?**  
*Automated:* off-day placement, constraint validation, risk scoring, cover ranking, high-confidence covers, the strategy comparison and the audit trail. This work is repetitive, rule-based and error-prone by hand.  
*Human:* manual overrides (locked so the solver respects them), choosing the strategy, low-confidence covers (dual-load), pod-lead sign-off and the final publish. Those decisions affect people and client relationships, so the tool recommends and explains, and a named, audited person decides.

**7. If the company doubled its team and brand count, what would you change?**  
- Move from a JSON file to Postgres, with per-month roster tables and per-pod row-level security.
- Replace the greedy pass with a CP-SAT/ILP model running as a background job, behind the same API.
- Add skills and certifications per process so cover ranking reflects real competence.
- Move from day-level to shift-level scheduling.
- Add pod-scoped regeneration so one pod's change doesn't reshuffle 70 people.
- Replace the demo role switcher with real SSO.

The evaluator and audit chain already scale linearly and would stay.

**8. If you had one additional week, what would you improve first?**  
First, an exact optimiser behind the existing strategy interface, so the trade-off table compares provably optimal plans instead of heuristics. Next, real authentication behind the RBAC roles. Then an employee self-service portal for leave and shift-swap requests that feeds straight into the simulator, and delivery of the pod alerts already in the audit log to email or Slack.

---

## 7. Assumptions & trade-offs
- One weekly-off per Monday–Sunday chunk of 5 or more days; shorter edge chunks at the start or end of a month carry no mandatory off.
- Pod leads and the floater carry no queue of their own and work holidays as the cover pool.
- Covers are day-level, not shift-level.
- The *Acting As* switcher simulates authentication for the demo; the server still enforces every permission.
- JSON persistence uses atomic write-then-rename. It is single-writer by design, which fits one operations team.

— Rutuja Tanaji Harugade
