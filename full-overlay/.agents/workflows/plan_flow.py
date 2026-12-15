# plan_flow — Antigravity dynamic workflow for the wave/train planning pass
# (ORCHESTRATION.md Step 2b-2e).
#
# Each member flows independently through:
#   Plan    sprint-planner (Gemini 4 Neon / pro) verifies & deepens the sprint file
#   Audit   brief-auditor (Gemini 4 Hydrogen / flash) cold-reads it; max 1 repair round
#   Decide  arbiter (Gemini 4 Neon / pro) classifies open questions (gated/unattended runs)
#
# Invoke via Antigravity `run_workflow`:
#   run_workflow(
#     ScriptPath="<repoRoot>/.agents/workflows/plan_flow.py",
#     Description="Plan wave members",
#     Args={
#       "waveId": "W-...", "repoRoot": "/abs/repo", "autonomy": "gated",
#       "rosterSummary": "S-AAA touches [...]; ...",
#       "members": [{"sprint": "S-NNN", "file": "/abs/.../S-NNN-....md", "landedSince": "none"}],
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
arbiter_model = agy_tier(roles.get("arbiter"), "pro")

log(f"planning {len(members)} member(s) of {wave_id} ({autonomy})")


def planner_prompt(m, repair=None):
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
    return (
        base
        + "\nVerify and deepen the sprint file against the CURRENT code, set plan_date if it "
        "reaches the readiness bar, and return your findings via finish."
    )


def audit_prompt(m):
    return (
        "You are the brief-auditor subagent. Follow your agent instructions "
        "(.agents/agents/brief-auditor.md).\n\n"
        f"- Sprint file: {m['file']}\n"
        f"- Repo root: {repo_root}\n\n"
        "Cold-read the brief as the agent that must execute it and return your verdict via finish."
    )


def certifiable(v):
    return v.get("verdict") in ("READY", "READY_WITH_QUESTIONS")


async def run_audit(m, round_num):
    suffix = " (re-audit)" if round_num > 1 else ""
    try:
        return await agent(
            audit_prompt(m),
            schema=AUDIT_SCHEMA,
            role=f"audit:{m['sprint']}{suffix}",
            type_name="brief-auditor",
            model=auditor_model,
        )
    except Exception:
        return None


async def decide_question(m, q):
    opts = " | ".join(q.get("options") or [])
    prompt = (
        "You are the arbiter subagent. Follow your agent instructions (.agents/agents/arbiter.md) "
        "and docs/DECISION_POLICY.md.\n\n"
        f"A sprint-planner left this question open while planning **{m['sprint']}**. "
        "Classify it and, if it is mechanical or taste, decide it.\n\n"
        f"- Sprint file: {m['file']}\n"
        f"- Repo root: {repo_root}\n"
        f"- Autonomy mode of this run: {autonomy}\n"
        "- Mode tag for your RECORD line (one word, exactly): wave\n"
        f"- Question {q['id']}: {q['question']}\n"
        f"- Options: {opts}\n"
        f"- The planner recommends: {q['recommended']}\n\n"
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


async def process_member(m):
    try:
        v = await agent(
            planner_prompt(m),
            schema=VERDICT_SCHEMA,
            role=f"plan:{m['sprint']}",
            type_name="sprint-planner",
            model=planner_model,
        )
    except Exception:
        v = None
    if not v:
        return None

    if not certifiable(v):
        entry = dict(v)
        entry["sprint"] = m["sprint"]
        entry["audit"] = None
    else:
        a = await run_audit(m, 1)
        if a and a.get("verdict") == "INSUFFICIENT":
            blocking = a.get("blocking") or []
            log(f"{m['sprint']}: brief insufficient ({len(blocking)} blocking) — one planner repair round")
            try:
                repaired = await agent(
                    planner_prompt(m, blocking),
                    schema=VERDICT_SCHEMA,
                    role=f"repair:{m['sprint']}",
                    type_name="sprint-planner",
                    model=planner_model,
                )
            except Exception:
                repaired = None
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

    questions = entry.get("questions") or []
    if autonomy == "interactive" or len(questions) == 0:
        entry["questions"] = [dict(q, ruling=None) for q in questions]
    else:
        rulings = await asyncio.gather(*(decide_question(m, q) for q in questions))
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
    log(f"audit INSUFFICIENT after repair: {', '.join(uncertified)} — reset their plan_date (ORCHESTRATION 2c)")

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
            "missing": missing,
            "uncertified": uncertified,
            "decided": decided,
            "ask": ask,
        }
    )
)
