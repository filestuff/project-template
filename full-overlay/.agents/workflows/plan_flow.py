# plan_flow — Antigravity dynamic workflow for the wave/train planning pass
# (docs/sprints/orchestration/planning.md, Step 2b-2e).
#
# Each member flows independently through, in the order its `route` says (the route comes
# from scripts/sprint/plan-route.mjs; absent means "plan"):
#   route "plan"   Plan, then Audit. A stale or thin brief needs the planner first.
#   route "audit"  Audit, then Plan only if the audit finds the brief insufficient. A fresh
#                  /plan brief is cold-read first; a SUFFICIENT audit certifies it with no
#                  planner run (the auditor has then also done the planner's verification:
#                  citations, touches, tier), and the orchestrator stamps plan_date (the
#                  `certified_by_audit` list in the output).
#   Plan    sprint-planner (Gemini 4 Neon / pro) verifies & deepens the sprint file
#   Audit   brief-auditor (Gemini 4 Hydrogen / flash) cold-reads it; max 1 repair round
#           (audit route: INSUFFICIENT -> the planner's full pass, given the auditor's
#           blocking list -> one re-audit)
#   Decide  arbiter (Gemini 4 Neon / pro) classifies open questions (gated/unattended runs)
#
# Invoke via Antigravity `run_workflow`:
#   run_workflow(
#     ScriptPath="<repoRoot>/.agents/workflows/plan_flow.py",
#     Description="Plan wave members",
#     Args={
#       "waveId": "W-...", "repoRoot": "/abs/repo", "autonomy": "gated",
#       "rosterSummary": "S-AAA touches [...]; ...",
#       "members": [{"sprint": "S-NNN", "file": "/abs/.../S-NNN-....md", "landedSince": "none",
#                    "route": "audit"}],   # "audit" | "plan" (from plan-route.mjs); absent = "plan"
#       "routing": <parsed scripts/sprint/routing.json>
#     },
#   )
import asyncio
import json
import re

VERDICT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "verdict",
        "tier",
        "tier_reason",
        "touches_delta",
        "staleness",
        "contract_drift",
        "proposal_drift",
        "questions",
        "cross_sprint",
    ],
    "properties": {
        "verdict": {"enum": ["READY", "READY_WITH_QUESTIONS", "NOT_READY", "SPLIT_SUGGESTED"]},
        "verdict_detail": {"type": "string"},
        "risk_tier": {"type": "string"},
        "tier": {"enum": ["routine", "standard", "complex", "critical"]},
        "tier_reason": {"type": "string"},
        "lint": {"type": "string"},
        "touches_delta": {"type": "string"},
        "staleness": {"type": "array", "items": {"type": "string"}},
        "contract_drift": {"type": "string"},
        "proposal_drift": {"type": "string"},
        "questions": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["id", "question", "options", "recommended"],
                "properties": {
                    "id": {"type": "string"},
                    "question": {"type": "string"},
                    "options": {"type": "array", "items": {"type": "string"}},
                    "recommended": {"type": "string"},
                },
            },
        },
        "cross_sprint": {"type": "string"},
    },
}

AUDIT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["verdict", "lint", "blocking", "assumptions"],
    "properties": {
        "verdict": {"enum": ["SUFFICIENT", "INSUFFICIENT"]},
        "lint": {"type": "string"},
        "blocking": {"type": "array", "items": {"type": "string"}},
        "assumptions": {"type": "array", "items": {"type": "string"}},
    },
}

# The audit route's verdict also stands in for the planner's verification: it must name the
# tier it confirmed, hand back the decision-ready open questions it found (the decision
# round needs them, and no planner is going to harvest them), and report the cross-sprint
# signals a planner would have (contract_drift, cross_sprint), which Step 2c reads.
AUDIT_ROUTE_SCHEMA = {
    **AUDIT_SCHEMA,
    "required": [*AUDIT_SCHEMA["required"], "tier", "tier_reason", "questions", "contract_drift", "cross_sprint"],
    "properties": {
        **AUDIT_SCHEMA["properties"],
        "tier": {"enum": ["routine", "standard", "complex", "critical"]},
        "tier_reason": {"type": "string"},
        "questions": VERDICT_SCHEMA["properties"]["questions"],
        "contract_drift": {"type": "string"},
        "cross_sprint": {"type": "string"},
    },
}

RULING_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["class", "decision", "principle", "record"],
    "properties": {
        "class": {"enum": ["mechanical", "taste", "reserved"]},
        "decision": {"type": "string"},
        "principle": {"type": "string"},
        "rejected": {"type": "string"},
        "undo": {"type": "string"},
        "record": {"type": "string"},
        "ask_user": {
            "type": "object",
            "additionalProperties": False,
            "required": ["question", "stake", "options", "recommended"],
            "properties": {
                "question": {"type": "string"},
                "stake": {"type": "string"},
                "options": {"type": "array", "items": {"type": "string"}},
                "recommended": {"type": "string"},
            },
        },
    },
}

wave_id = args.get("waveId", "")
repo_root = args.get("repoRoot", "")
roster_summary = args.get("rosterSummary", "")
members = args.get("members") or []
routing = args.get("routing") or {}
autonomy = args.get("autonomy") or "gated"

if not isinstance(members, list) or len(members) == 0:
    raise ValueError("args.members must be a non-empty array")

roles = routing.get("roles") or {}
gemini_models = (routing.get("providers") or {}).get("gemini", {}).get("models") or {}
DEFAULT_TIERS = {"haiku": "flash_lite", "sonnet": "flash", "opus": "pro", "fable": "pro"}


def agy_tier(role_spec, default="pro"):
    alias = (role_spec or {}).get("model")
    if not alias:
        return default
    entry = gemini_models.get(alias)
    if isinstance(entry, dict) and entry.get("tier"):
        return entry["tier"]
    return DEFAULT_TIERS.get(alias, default)


planner_model = agy_tier(roles.get("planner"), "pro")
auditor_model = agy_tier(roles.get("brief-auditor"), "flash")
# The audit route's first read stands in for the planner: routing.json's `brief-auditor-first` role,
# else the auditor's own model. Antigravity routes the model only, so there is no effort to raise here.
auditor_first_model = agy_tier(roles.get("brief-auditor-first") or roles.get("brief-auditor"), "flash")
arbiter_model = agy_tier(roles.get("arbiter"), "pro")

log(f"planning {len(members)} member(s) of {wave_id} ({autonomy})")


def planner_prompt(m, repair=None, findings=None):
    base = (
        f"You are the sprint-planner subagent for **{m['sprint']}**. Follow your agent "
        "instructions (.agents/agents/sprint-planner.md).\n\n"
        f"- Sprint file (edit ONLY this file, do not commit — it lives in the wave's planning worktree): {m['file']}\n"
        f"- Repo root: {repo_root}\n"
        f"- Wave roster: {roster_summary}\n"
        f"- Landed since this sprint's plan_date: {m.get('landedSince') or 'none'}\n"
    )
    if repair:
        lines = "\n".join(f"  - {b}" for b in repair)
        return (
            base
            + "\n**Audit-repair mode.** A brief-auditor cold-read this file and could not execute "
            "it without guessing. Fix exactly these gaps in the file, re-run the lint, and return "
            f"your report again:\n{lines}"
        )
    prompt = (
        base
        + "\nVerify and deepen the sprint file against the CURRENT code, set plan_date if it "
        "reaches the readiness bar, and return your findings via finish."
    )
    if findings:
        lines = "\n".join(f"  - {b}" for b in findings)
        prompt += (
            "\n\n**A cold-read audit came first.** No planner had verified this brief; a "
            "brief-auditor read it and found it insufficient. Do your full duties, and make sure "
            f"each of these blocking gaps is fixed in the file:\n{lines}"
        )
    return prompt


def audit_prompt(m, on_audit_route=False):
    prompt = (
        "You are the brief-auditor subagent. Follow your agent instructions "
        "(.agents/agents/brief-auditor.md).\n\n"
        f"- Sprint file: {m['file']}\n"
        f"- Repo root: {repo_root}\n"
    )
    if on_audit_route:
        prompt += (
            f"- Wave roster: {roster_summary}\n"
            "- Route: audit — no sprint-planner has verified this brief; your cold read stands in "
            'for the planner\'s verification. Do the "Audit route" checks in your agent instructions '
            "as well (citations and symbols, touches against Files, the tier, the cross-sprint "
            "signals against the roster above), and return tier, tier_reason, questions, "
            "contract_drift and cross_sprint.\n"
        )
    return prompt + "\nCold-read the brief as the agent that must execute it and return your verdict via finish."


def certifiable(v):
    return v.get("verdict") in ("READY", "READY_WITH_QUESTIONS")


async def run_audit(m, round_num, on_audit_route=False):
    suffix = " (re-audit)" if round_num > 1 else ""
    try:
        return await agent(
            audit_prompt(m, on_audit_route),
            schema=AUDIT_ROUTE_SCHEMA if on_audit_route else AUDIT_SCHEMA,
            role=f"audit:{m['sprint']}{suffix}",
            type_name="brief-auditor",
            model=auditor_first_model if on_audit_route else auditor_model,
        )
    except Exception:
        return None


async def decide_question(m, q, planner_ran=True):
    opts = " | ".join(q.get("options") or [])
    prompt = (
        "You are the arbiter subagent. Follow your agent instructions (.agents/agents/arbiter.md) "
        "and docs/DECISION_POLICY.md.\n\n"
        + ("A sprint-planner left this question open while planning" if planner_ran else "A brief-auditor found this question open in the brief of")
        + f" **{m['sprint']}**. "
        "Classify it and, if it is mechanical or taste, decide it.\n\n"
        f"- Sprint file: {m['file']}\n"
        f"- Repo root: {repo_root}\n"
        f"- Autonomy mode of this run: {autonomy}\n"
        "- Mode tag for your RECORD line (one word, exactly): wave\n"
        f"- Question {q['id']}: {q['question']}\n"
        f"- Options: {opts}\n"
        f"- {'The planner recommends' if planner_ran else 'The brief recommends'}: {q['recommended']}\n\n"
        "Return via finish."
    )
    try:
        return await agent(
            prompt,
            schema=RULING_SCHEMA,
            role=f"decide:{m['sprint']}:{q['id']}",
            type_name="arbiter",
            model=arbiter_model,
        )
    except Exception:
        return None


def certified_by_audit_verdict(a):
    """The audit route's SUFFICIENT audit, shaped as the verdict a planner would have returned."""
    questions = a.get("questions") or []
    return {
        "verdict": "READY_WITH_QUESTIONS" if questions else "READY",
        "tier": a.get("tier"),
        "tier_reason": a.get("tier_reason"),
        "lint": a.get("lint", ""),
        "touches_delta": "unchanged",
        "staleness": [],
        "contract_drift": a.get("contract_drift") or "none",
        "proposal_drift": "none",
        "questions": questions,
        "cross_sprint": a.get("cross_sprint") or "none",
    }


async def run_planner(m, label, repair=None, findings=None):
    try:
        return await agent(
            planner_prompt(m, repair, findings),
            schema=VERDICT_SCHEMA,
            role=f"{label}:{m['sprint']}",
            type_name="sprint-planner",
            model=planner_model,
        )
    except Exception:
        return None


async def process_member(m):
    on_audit_route = m.get("route") == "audit"
    route = "audit" if on_audit_route else "plan"
    first_audit = None
    planner_ran = True
    if on_audit_route:
        # Cold read first; the planner only when it finds the brief insufficient. A dead
        # auditor falls back to the planner: unaudited and unplanned is not a brief anyone read.
        first_audit = await run_audit(m, 1, True)
        if first_audit and first_audit.get("verdict") == "SUFFICIENT":
            log(f"{m['sprint']}: audit route — SUFFICIENT, no planner run")
            planner_ran = False
            v = certified_by_audit_verdict(first_audit)
        else:
            if first_audit:
                log(
                    f"{m['sprint']}: audit route — insufficient ({len(first_audit.get('blocking') or [])} blocking): "
                    "planner runs with the auditor's list"
                )
            else:
                log(f"{m['sprint']}: audit route — the auditor did not return: planner runs")
            v = await run_planner(m, "plan", findings=(first_audit or {}).get("blocking"))
    else:
        v = await run_planner(m, "plan")
    if not v:
        return None

    if not planner_ran:
        entry = dict(v)
        entry["sprint"] = m["sprint"]
        entry["audit"] = first_audit
    elif not certifiable(v):
        entry = dict(v)
        entry["sprint"] = m["sprint"]
        entry["audit"] = None
    else:
        if first_audit:
            # The planner's full pass was the repair: one re-audit.
            a = (await run_audit(m, 2)) or first_audit
        else:
            a = await run_audit(m, 1)
            if a and a.get("verdict") == "INSUFFICIENT":
                blocking = a.get("blocking") or []
                log(f"{m['sprint']}: brief insufficient ({len(blocking)} blocking) — one planner repair round")
                repaired = await run_planner(m, "repair", repair=blocking)
                if repaired:
                    v = repaired
                if certifiable(v):
                    a = (await run_audit(m, 2)) or a
        entry = dict(v)
        entry["sprint"] = m["sprint"]
        entry["audit"] = a or {
            "verdict": "INSUFFICIENT",
            "lint": "",
            "blocking": ["brief-auditor did not return — brief is unaudited"],
            "assumptions": [],
        }
    entry["route"] = route
    entry["planner_ran"] = planner_ran

    questions = entry.get("questions") or []
    if autonomy == "interactive" or len(questions) == 0:
        entry["questions"] = [dict(q, ruling=None) for q in questions]
    else:
        rulings = await asyncio.gather(*(decide_question(m, q, planner_ran) for q in questions))
        entry["questions"] = [dict(q, ruling=rulings[i]) for i, q in enumerate(questions)]
    return entry


phase("Plan, Audit & Decide")
results = list(await asyncio.gather(*(process_member(m) for m in members)))

missing = [members[i]["sprint"] for i, r in enumerate(results) if not r]
if missing:
    log(f"planner(s) died for: {', '.join(missing)} — re-dispatch or --drop them")

verdicts = [r for r in results if r]
uncertified = [
    v["sprint"]
    for v in verdicts
    if certifiable(v) and v.get("audit") and v["audit"].get("verdict") != "SUFFICIENT"
]
if uncertified:
    log(f"audit INSUFFICIENT after repair: {', '.join(uncertified)} — reset their plan_date (wave.mjs plan-record does it; orchestration/planning.md 2b)")

# What each member's route cost, so the saving is visible: which ran a planner and which did not.
routes = [
    {
        "sprint": v["sprint"],
        "route": v["route"],
        "planner_ran": v["planner_ran"],
        "outcome": "planned" if v["route"] != "audit" else ("audit-then-planned" if v["planner_ran"] else "audit-only"),
    }
    for v in verdicts
]
n_audit_only = sum(1 for r in routes if r["outcome"] == "audit-only")
n_audit_then = sum(1 for r in routes if r["outcome"] == "audit-then-planned")
n_planned = sum(1 for r in routes if r["outcome"] == "planned")
log(f"routes: {n_audit_only} audit-only (no planner), {n_audit_then} audit then planner, {n_planned} planner first")
# Certified by the audit alone: no planner wrote plan_date, so the orchestrator stamps it.
certified_by_audit = [
    {"sprint": v["sprint"], "tier": v.get("tier"), "tier_reason": v.get("tier_reason")}
    for v in verdicts
    if not v["planner_ran"] and v.get("audit") and v["audit"].get("verdict") == "SUFFICIENT"
]

decided = []
ask = []
for v in verdicts:
    for q in v.get("questions") or []:
        r = q.get("ruling")
        if r and r.get("class") != "reserved" and r.get("record"):
            decided.append(
                {
                    "sprint": v["sprint"],
                    "id": q["id"],
                    "class": r["class"],
                    "decision": r.get("decision", ""),
                    "principle": r.get("principle", ""),
                    "rejected": r.get("rejected") or "",
                    "undo": r.get("undo") or "",
                    "record": r["record"],
                }
            )
        elif r and r.get("class") == "reserved" and r.get("ask_user"):
            item = dict(r["ask_user"])
            item["sprint"] = v["sprint"]
            item["id"] = q["id"]
            item["class"] = "reserved"
            ask.append(item)
        else:
            ask.append(
                {
                    "sprint": v["sprint"],
                    "id": q["id"],
                    "class": r["class"] if r else "unclassified",
                    "question": q["question"],
                    "stake": "",
                    "options": q.get("options") or [],
                    "recommended": q.get("recommended") or "",
                }
            )

for v in verdicts:
    drift = v.get("proposal_drift", "")
    d = drift.strip() if isinstance(drift, str) else ""
    if d and not re.match(r"^none\b", d, re.IGNORECASE):
        ask.insert(
            0,
            {
                "sprint": v["sprint"],
                "id": "PROPOSAL",
                "class": "reserved",
                "question": f"{v['sprint']} departs from its proposal: {d}",
                "stake": (
                    "the sprint would build against what the proposal says, and the next sprint "
                    "cut from the proposal would not know"
                ),
                "options": [
                    "Change the brief to match the proposal",
                    "Change the proposal — the planner writes it back as a D-n (`— source: S-NNN`)",
                ],
                "recommended": "Change the brief, unless execution evidence shows the proposal is wrong",
            },
        )

taste_count = sum(1 for d in decided if d["class"] == "taste")
log(f"decisions: {len(decided)} decided by the arbiter ({taste_count} taste), {len(ask)} for the user")

print(
    json.dumps(
        {
            "waveId": wave_id,
            "verdicts": verdicts,
            "routes": routes,
            "certified_by_audit": certified_by_audit,
            "missing": missing,
            "uncertified": uncertified,
            "decided": decided,
            "ask": ask,
        }
    )
)
