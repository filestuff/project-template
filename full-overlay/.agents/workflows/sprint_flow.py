# sprint_flow — Antigravity dynamic workflow for one started sprint, from execution to
# "ready to land".
#
# Phases:
#   Execute   sprint-executor on Gemini 4 peer for the sprint's tier (flash for routine/standard,
#             pro for complex/critical); BLOCKED -> arbiter (pro); ESCALATE -> next tier.
#             With the decider on (routing.json decider.enabled, default true) the arbiter only
#             classifies a taste question and runs decider.mjs admit; if admitted ONE decider call
#             (pro) answers it and decider.mjs settle applies the one-way class ratchet, the second
#             opinion (the opposite provider: Claude) and the record. Not admitted, reclassified
#             reserved, or a disagreement -> the sprint parks for the user. Reserved never reaches it.
#   Doc-sync  doc-sync (flash) over the branch diff; executor applies edits & ticks Close rows.
#   Review    cross-provider Claude reviewer(s) via scripts/sprint/cross-review.mjs --host gemini
#             (1 pass or 3 focused lenses for risk: high; respects reviewer_lens.tests; ONE `spike` lens,
#             whatever the risk, for a `kind: spike` sprint). The script
#             budgets the cross-provider quota (security/tests lenses run on the host unless the tier
#             is critical) and steps down / falls back on a quota limit — except critical / risk:
#             high, which park. The review record names who actually reviewed each lens.
#   Verify    host-provider Gemini finding-verifier (flash) refutes Critical/Important findings: each
#             Critical gets a verifier of its own; the Important findings of the round go together, at
#             most 6 to a verifier, which returns one verdict per finding and judges each on its own
#             evidence. A finding the verifier returns no verdict for is unverified.
#   Fix       bounded fix loop (max 2 rounds) on sprint-executor + finding-verifier re-checks (a Critical
#             alone, Important findings in groups of at most 6), each
#             looking at the fix commits only (`git diff <reviewed_head>..HEAD`) — code the review
#             already covered is not re-opened. A finding tagged `pre_existing` (lines this diff did
#             not add or change) is recorded for information: never verified, fixed or blocking, and
#             offered to docs/TODOS.md at land.
import asyncio
import json
import os
import re

MAX_ARBITER_ROUNDS = 2
MAX_FIX_ROUNDS = 2

STATUS_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["status", "stage", "sprint", "worktree", "commits", "gate", "close_check", "concerns"],
    "properties": {
        "status": {"enum": ["DONE", "BLOCKED", "NEEDS_CLAIM", "PLAN_GAP", "ESCALATE"]},
        "stage": {"enum": ["execute", "close", "fix"]},
        "sprint": {"type": "string"},
        "worktree": {"type": "string"},
        "commits": {"type": "array", "items": {"type": "string"}},
        "gate": {"type": "string"},
        "close_check": {"type": "string"},
        "concerns": {"type": "string"},
        "question": {
            "type": "object",
            "additionalProperties": False,
            "required": ["question", "context", "options", "default"],
            "properties": {
                "question": {"type": "string"},
                "context": {"type": "string"},
                "options": {"type": "array", "items": {"type": "string"}},
                "default": {"type": "string"},
            },
        },
        "needs_claim_paths": {"type": "array", "items": {"type": "string"}},
        "plan_gap": {"type": "string"},
        "escalation": {
            "type": "object",
            "additionalProperties": False,
            "required": ["reason", "tried", "state", "next"],
            "properties": {
                "reason": {"enum": ["repeated-failure", "beyond-capability", "carve-out-uncertainty"]},
                "tried": {"type": "string"},
                "state": {"type": "string"},
                "next": {"type": "string"},
            },
        },
        "fixes": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["id", "disposition", "detail"],
                "properties": {
                    "id": {"type": "string"},
                    "disposition": {"enum": ["fixed", "disputed"]},
                    "detail": {"type": "string"},
                },
            },
        },
    },
}

ARBITER_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["class", "decision", "principle", "needs", "needs_detail", "record"],
    "properties": {
        "class": {"enum": ["mechanical", "taste", "reserved"]},
        "decision": {"type": "string"},
        "principle": {"type": "string"},
        "rejected": {"type": "string"},
        "undo": {"type": "string"},
        "needs": {"enum": ["none", "claim", "scope"]},
        "needs_detail": {"type": "string"},
        "record": {"type": "string"},
        "admission": {"type": "object", "additionalProperties": True},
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

DECIDER_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["outcome", "settled_by", "admission"],
    "properties": {
        "outcome": {"enum": ["decided", "escalate"]},
        "settled_by": {"type": "string"},
        "admission": {"type": "string"},
        "sprint": {"type": "string"},
        "chosen": {"type": "string"},
        "decision": {"type": "string"},
        "confidence": {"type": "integer"},
        "record": {"type": "string"},
        "second_opinion": {"type": "object", "additionalProperties": True},
        "class": {"enum": ["taste", "reserved"]},
        "kind": {"enum": ["reserved", "disagreement", "preference", "review"]},
        "reason": {"type": "string"},
        "referral_reason": {"type": "string"},
        "referred_by": {"type": "string"},
        "positions": {"type": "array", "items": {"type": "object", "additionalProperties": True}},
    },
}

DOCSYNC_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["docs_synced", "new_docs_registered", "adr_check", "doc_edits", "adr_needed", "evidence"],
    "properties": {
        "docs_synced": {"type": "string"},
        "new_docs_registered": {"type": "string"},
        "adr_check": {"type": "string"},
        "doc_edits": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["path", "change"],
                "properties": {"path": {"type": "string"}, "change": {"type": "string"}},
            },
        },
        "adr_needed": {"type": "string"},
        "evidence": {"type": "string"},
    },
}

VERDICT_ITEM_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["id", "verdict", "evidence", "note"],
    "properties": {
        "id": {"type": "string"},
        "verdict": {"enum": ["confirmed", "refuted", "downgrade-major", "downgrade-minor", "unverified"]},
        "evidence": {"type": "string"},
        "note": {"type": "string"},
        "method": {"enum": ["ran", "read"]},
        "command": {"type": "string"},
        "output": {"type": "string"},
    },
}

# One verdict per finding handed to a verifier — a single Critical, or a batch of Important findings.
VERDICT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["verdicts"],
    "properties": {"verdicts": {"type": "array", "items": VERDICT_ITEM_SCHEMA}},
}

RECHECK_ITEM_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["id", "resolved", "evidence"],
    "properties": {
        "id": {"type": "string"},
        "resolved": {"type": "boolean"},
        "evidence": {"type": "string"},
    },
}

RECHECK_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["results"],
    "properties": {"results": {"type": "array", "items": RECHECK_ITEM_SCHEMA}},
}

# A Critical finding keeps a verifier of its own; the Important findings of a round go to one
# verifier together, in batches of at most this many.
VERIFY_BATCH_MAX = 6

wave_id = args.get("waveId", "")
repo_root = args.get("repoRoot")
ledger_dir = args.get("ledgerDir")
sprint = args.get("sprint")
routing = args.get("routing")
resume = args.get("resume")
mode = args.get("mode") or "wave"
autonomy = args.get("autonomy") or "gated"

if not sprint or not re.match(r"^S-\d+$", sprint.get("id") or "") or not sprint.get("worktree"):
    raise ValueError("args.sprint needs id (S-NNN) and worktree")
if not repo_root or not routing or not routing.get("roles") or not isinstance(routing.get("escalation"), list):
    raise ValueError("args.repoRoot and args.routing (scripts/sprint/routing.json) are required")

sprint_id = sprint["id"]
wt = sprint["worktree"]
high_risk = sprint.get("risk") == "high"
# `kind: spike` (sprint frontmatter) — a measurement sprint, reviewed by one lens whatever its risk.
# Read from sprint.kind; a top-level args.kind is accepted too. Anything else is an ordinary sprint.
is_spike = (sprint.get("kind") or args.get("kind")) == "spike"
escalation = routing["escalation"]
roles = routing["roles"]
gemini_models = (routing.get("providers") or {}).get("gemini", {}).get("models") or {}
DEFAULT_TIERS = {"haiku": "flash_lite", "sonnet": "flash", "opus": "pro", "fable": "pro"}


def get_role(path):
    cur = roles
    for k in path.split("."):
        if not isinstance(cur, dict):
            return None
        cur = cur.get(k)
    return cur


def agy_tier(role_spec, default="flash"):
    alias = (role_spec or {}).get("model")
    if not alias:
        return default
    entry = gemini_models.get(alias)
    if isinstance(entry, dict) and entry.get("tier"):
        return entry["tier"]
    return DEFAULT_TIERS.get(alias, default)


TIERS = ["routine", "standard", "complex", "critical"]


def known_tier(t):
    return bool(t and get_role(f"executor.{t}") and f"executor.{t}" in escalation)


ladder_top = (escalation[-1] if escalation else "executor.standard").split(".")[-1]
req_tier = sprint.get("tier")
if known_tier(req_tier):
    start_tier = req_tier
elif req_tier in TIERS and TIERS.index(req_tier) > TIERS.index("standard"):
    start_tier = ladder_top
else:
    start_tier = "standard"

assigned_tier = sprint.get("assignedTier") if sprint.get("assignedTier") in TIERS else start_tier
if req_tier and req_tier != start_tier:
    log(f'{sprint_id}: tier "{req_tier}" is not in routing.json — running as {start_tier}')

state = {
    "rung": escalation.index(f"executor.{start_tier}") if f"executor.{start_tier}" in escalation else 0,
    "last": None,
    "doc_sync": None,
    "arbiter_calls": 0,
}


def tier_name():
    idx = state["rung"]
    return escalation[idx] if 0 <= idx < len(escalation) else f"executor.{start_tier}"


def current_tier():
    return tier_name().split(".")[-1]


def reviewer_role():
    r = roles.get("reviewer")
    if isinstance(r, dict) and (r.get("model") or r.get("effort")):
        return r
    if isinstance(r, dict):
        return r.get(current_tier()) or r.get("standard") or {"model": "opus", "effort": "high"}
    return {"model": "opus", "effort": "high"}


def lens_role(lens_key):
    rl = roles.get("reviewer_lens") or {}
    o = rl.get(lens_key)
    if o and (o.get("model") or o.get("effort")) and current_tier() not in (o.get("except") or []):
        return o
    return reviewer_role()


attempt = sprint.get("attempt") if isinstance(sprint.get("attempt"), int) and sprint["attempt"] > 0 else 1
decisions = []
escalations = []
decider_log = []
# On unless routing.json says `decider.enabled: false` (a repo without the key gets the default: on).
decider_on = (routing.get("decider") or {}).get("enabled") is not False

diff_spec = (
    f'git -C "{wt}" diff {sprint["diffBase"]}..HEAD'
    if mode == "train" and sprint.get("diffBase")
    else f'git -C "{wt}" diff main...HEAD'
)

ledger_path = ledger_dir or f"{repo_root}/.claude/sprint-orchestration/{wave_id}/"
train_note = (
    f" (diff-base SHA {sprint['diffBase']} — never rewrite commits before it)"
    if mode == "train" and sprint.get("diffBase")
    else ""
)
base_block = (
    f"- Sprint: **{sprint_id}**\n"
    f"- Worktree (work ONLY here, via git -C / absolute paths): {wt}\n"
    f"- Repo root: {repo_root}\n"
    f"- Wave ledger dir (your pointer report goes here): {ledger_path}\n"
    f"- Mode: {mode}{train_note}"
)

STAGE_NOTE = {
    "execute": (
        'Your stage is **execute**: set `stage: "execute"` in your structured output. '
        "Fill the Completion Log, but leave the `Docs synced` / `New docs registered` / "
        "`ADR check` Close rows UNCHECKED — the doc-sync pass runs after you and you will "
        "be handed their outcomes. Lint with `close-check.mjs <file> --awaiting-doc-sync`."
    ),
    "close": (
        'Your stage is **close**: set `stage: "close"` in your structured output. '
        "Your record must now pass the full `close-check.mjs <file>` (no flag)."
    ),
    "fix": (
        'Your stage is **fix**: set `stage: "fix"` in your structured output. '
        "Your record must keep passing the full `close-check.mjs <file>`."
    ),
}


def executor_prompt(directive, stage="execute"):
    body = (
        f'**You are continuing this sprint, not starting it.** Read `git -C "{wt}" log --oneline` '
        f"and the sprint file's Pre-Sprint Decisions first — committed work persists on the branch; "
        f"do not redo it.\n\n{directive}"
        if directive
        else "Execute the sprint per your instructions."
    )
    return (
        f"You are the sprint-executor subagent for sprint **{sprint_id}** — follow your agent "
        f"instructions (.agents/agents/sprint-executor.md).\n\n{base_block}\n- {STAGE_NOTE[stage]}\n\n"
        f"{body}\n\nReturn your status via finish (always include your sprint id and worktree path)."
    )


def make_outcome(review_obj):
    fix_r = review_obj["rounds"] if review_obj else 0
    conf = review_obj["counts"]["confirmed"] if review_obj else 0
    raised = review_obj["counts"]["raised"] if review_obj else 0
    return (
        f"assigned={assigned_tier} final={current_tier()} runs={attempt} "
        f"escalations={len(escalations)} arbiter={state['arbiter_calls']} "
        f"fix_rounds={fix_r} findings={conf}/{raised}"
    )


def build_result(status, last_status, extra=None):
    extra = extra or {}
    out = {
        "sprint": sprint_id,
        "status": status,
        "tier": current_tier(),
        "tier_assigned": assigned_tier,
        "outcome": make_outcome(extra.get("review")),
        "commits": (last_status or {}).get("commits") or [],
        "gate": (last_status or {}).get("gate") or "",
        "close_check": (last_status or {}).get("close_check") or "",
        "doc_sync": state["doc_sync"],
        "concerns": (last_status or {}).get("concerns") or "",
        "review": None,
        "review_record": [],
        "decisions": decisions,
        "escalations": escalations,
        "decider": decider_log,
    }
    out.update(extra)
    return out


async def ask_arbiter(question, where):
    state["arbiter_calls"] += 1
    prompt = (
        "You are the arbiter subagent. Follow your agent instructions (.agents/agents/arbiter.md) "
        f"and docs/DECISION_POLICY.md.\n\n{where}\n"
        f"- Sprint file: the single file matching {wt}/docs/sprints/in-progress/{sprint_id}-*.md\n"
        f"- Repo root: {repo_root}\n"
        f"- Autonomy mode of this run: {autonomy}\n"
        f"- Mode tag for your RECORD line (one word, exactly): {mode}\n\n"
        f"{question}\n\n"
        "Classify and decide per the policy, and return via finish."
    )
    try:
        return await agent(
            prompt,
            schema=ARBITER_SCHEMA,
            role=f"arbiter:{sprint_id}",
            type_name="arbiter",
            model=agy_tier(get_role("arbiter"), "pro"),
        )
    except Exception:
        return None


LABELS = "abcdefghij"


def admit_command(q):
    return (
        f'node "{repo_root}/scripts/sprint/decider.mjs" admit --repo-root "{repo_root}" --ledger-dir "{ledger_path}" '
        f"--sprint {sprint_id} --class taste --tier {current_tier()} --risk {'high' if high_risk else 'low'} "
        f"--options {len(q.get('options') or [])}"
    )


def decider_mode_note(q):
    return (
        "\n\nDECIDER MODE: classify only. If you class this question taste, do not decide it — leave DECISION and "
        "RECORD empty, run this command verbatim and return its JSON output as `admission`:\n"
        f"{admit_command(q)}\nFor mechanical and reserved questions do not run it."
    )


def decider_prompt(q, adm):
    opts = "\n".join(f"  {LABELS[i]}) {o}" for i, o in enumerate(q.get("options") or []))
    settle = (
        f'node "{repo_root}/scripts/sprint/decider.mjs" settle --repo-root "{repo_root}" --ledger-dir "{ledger_path}" '
        f'--admission {adm["admission"]} --host gemini --mode {mode} '
        f'--sprint-file "{wt}/docs/sprints/in-progress/{sprint_id}-*.md"'
    )
    return (
        "You are the decider subagent. Follow your agent instructions (.agents/agents/decider.md) and docs/DECISION_POLICY.md.\n\n"
        f"- Sprint: **{sprint_id}** — sprint file: the single file matching {wt}/docs/sprints/in-progress/{sprint_id}-*.md\n"
        f"- Repo root: {repo_root}\n- Admission id: {adm['admission']}\n"
        f"- Question: {q['question']}\n- Context: {q['context']}\n- Options (choose by id):\n{opts}\n"
        f"- What the asking agent would do if forced: {q['default']}\n\n"
        "Finish by piping your JSON result into this command (a quoted heredoc) and returning its JSON output "
        f"verbatim via finish:\n{settle} <<'DECIDER_JSON'\n<your result as JSON>\nDECIDER_JSON"
    )


def _park_taste(q, reason, extra=None):
    return {"park": {**q, "from": "decider", "class": "taste", "reason": reason, **(extra or {})}}


async def settle_taste(q, a):
    """A taste question the arbiter classified. Returns {"answer": settled}, {"park": question} for the user,
    or {"legacy": True} when the sprint's tier or risk keeps the arbiter's own ruling (pre-1.29)."""
    adm = a.get("admission")
    if adm and adm.get("allowed") is False and re.match(r"excluded-(tier|risk)-", adm.get("reason") or ""):
        decider_log.append({"outcome": "arbiter-ruled", "reason": adm["reason"]})
        return {"legacy": True}
    if not adm or adm.get("allowed") is not True or not adm.get("admission"):
        why = (adm.get("reason") or "denied") if adm else "the arbiter returned no admission"
        decider_log.append({"outcome": "not-admitted", "reason": why})
        return _park_taste(q, f"the decider was not used ({why}) — a taste question goes to the user then")
    try:
        d = await agent(
            decider_prompt(q, adm),
            schema=DECIDER_SCHEMA,
            role=f"decider:{sprint_id}",
            type_name="decider",
            model=agy_tier(get_role("decider") or {"model": "fable"}, "pro"),
        )
    except Exception:
        d = None
    if not d or d.get("settled_by") != "decider.mjs" or d.get("admission") != adm["admission"]:
        decider_log.append({"outcome": "escalate", "reason": "no settled result"})
        return _park_taste(q, "the decider did not return a settled result")
    decider_log.append(
        {"outcome": d.get("outcome"), "kind": d.get("kind", ""), "reason": d.get("reason", ""), "chosen": d.get("chosen", ""), "second_opinion": d.get("second_opinion"), "record": d.get("record", "")}
    )
    if d.get("outcome") != "decided" or not d.get("record"):
        kind = d.get("kind") or "review"
        why = f" — {d['referral_reason']}" if d.get("referral_reason") else ""
        extra = {"class": d.get("class") or "reserved", "kind": kind, "referral_reason": d.get("referral_reason", ""), "referred_by": d.get("referred_by", ""), "positions": d.get("positions") or []}
        return _park_taste(q, f"{kind}: the decider escalated ({d.get('reason')}{why})", extra)
    return {"answer": d}


async def drive(stage, phase_name, task, first_directive):
    directive = first_directive
    arbiter_rounds = 0
    died = 0
    label_prefix = "exec" if stage == "execute" else stage

    while True:
        combined = "\n\n".join(x for x in (task, directive) if x) or None
        try:
            r = await agent(
                executor_prompt(combined, stage),
                schema=STATUS_SCHEMA,
                role=f"{label_prefix}:{sprint_id}",
                type_name="sprint-executor",
                model=agy_tier(get_role(tier_name()), "flash"),
            )
        except Exception:
            r = None

        if not r:
            died += 1
            if died > 1:
                return {
                    "ret": build_result(
                        "DIED",
                        state["last"],
                        {"concerns": f"executor died twice in the {stage} stage — committed work persists on the branch"},
                    )
                }
            log(f"{sprint_id}: executor died ({stage}) — one re-dispatch from the branch")
            directive = "The previous executor for this sprint died mid-run. Continue from the branch."
            continue

        state["last"] = r
        st = r.get("status")

        if st == "DONE":
            if r.get("stage") != stage:
                return {
                    "ret": build_result(
                        "PARKED",
                        r,
                        {
                            "question": {
                                "question": f'{sprint_id}: executor returned DONE for stage "{r.get("stage")}" when dispatched for "{stage}"',
                                "from": "executor",
                                "reason": "protocol error — the record was not linted for this stage",
                            }
                        },
                    )
                }
            return {"done": r}

        if st == "NEEDS_CLAIM":
            return {"ret": build_result("NEEDS_CLAIM", r, {"needs_claim_paths": r.get("needs_claim_paths") or []})}

        if st == "PLAN_GAP":
            return {"ret": build_result("PLAN_GAP", r, {"plan_gap": r.get("plan_gap") or ""})}

        if st == "BLOCKED":
            q = r.get("question") or {
                "question": r.get("concerns") or "executor returned BLOCKED without a question",
                "context": "",
                "options": [],
                "default": "",
            }
            if autonomy == "interactive":
                return {
                    "ret": build_result(
                        "PARKED",
                        r,
                        {"question": dict(q, **{"from": "executor", "reason": "interactive mode — every non-mechanical decision is the user's"})},
                    )
                }
            arbiter_rounds += 1
            if arbiter_rounds > MAX_ARBITER_ROUNDS:
                return {
                    "ret": build_result(
                        "PARKED",
                        r,
                        {"question": dict(q, **{"from": "executor", "reason": f"still blocked after {MAX_ARBITER_ROUNDS} arbiter decisions"})},
                    )
                }
            opts_str = " | ".join(q.get("options") or []) or "(none given)"
            blocked = (
                f"A sprint-executor is BLOCKED on a decision it may not make.\n"
                f"- Question: {q['question']}\n- Context: {q['context']}\n"
                f"- Options it sees: {opts_str}\n- What it would do if forced: {q['default']}"
            )
            a = await ask_arbiter(blocked + (decider_mode_note(q) if decider_on else ""), "")
            if not a:
                return {"ret": build_result("PARKED", r, {"question": dict(q, **{"from": "executor", "reason": "arbiter did not return"})})}
            if decider_on and a.get("class") == "taste":
                t = await settle_taste(q, a)
                if t.get("park"):
                    return {"ret": build_result("PARKED", r, {"question": t["park"]})}
                if t.get("answer"):
                    decisions.append(t["answer"]["record"])
                    log(f"{sprint_id}: decider decided (taste) — continuing")
                    directive = (
                        "You returned BLOCKED; the decider has decided (taste).\n"
                        f"ANSWER: {t['answer']['decision']}\n"
                        "Record this line verbatim in the sprint file's Pre-Sprint Decisions and include it "
                        f"in your next commit:\n{t['answer']['record']}"
                    )
                    continue
                a = await ask_arbiter(blocked, "")
                if not a:
                    return {"ret": build_result("PARKED", r, {"question": dict(q, **{"from": "executor", "reason": "arbiter did not return"})})}
            if a.get("class") == "reserved":
                base_q = a.get("ask_user") or q
                return {
                    "ret": build_result(
                        "PARKED",
                        r,
                        {"question": dict(base_q, **{"from": "arbiter", "class": "reserved", "kind": "reserved", "reason": "reserved decision — the user's in every mode"})},
                    )
                }
            if a.get("record"):
                decisions.append(a["record"])
            if a.get("needs") == "claim":
                return {
                    "ret": build_result(
                        "NEEDS_CLAIM",
                        r,
                        {"needs_claim_paths": [a.get("needs_detail", "")], "concerns": f"arbiter decided: {a['decision']} — needs the claim first"},
                    )
                }
            if a.get("needs") == "scope":
                return {
                    "ret": build_result(
                        "PARKED",
                        r,
                        {
                            "question": {
                                "question": f"Arbiter's answer changes the sprint's scope: {a.get('needs_detail', '')}",
                                "stake": a.get("principle", ""),
                                "options": [x for x in (a.get("decision"), q.get("default")) if x],
                                "recommended": a.get("decision", ""),
                                "from": "arbiter",
                                "class": "reserved",
                                "reason": "scope change",
                            }
                        },
                    )
                }
            log(f"{sprint_id}: arbiter decided ({a['class']}) — continuing")
            directive = (
                f"You returned BLOCKED; the arbiter has decided ({a['class']}).\n"
                f"ANSWER: {a['decision']}\nPrinciple: {a['principle']}\n"
                "Record this line verbatim in the sprint file's Pre-Sprint Decisions and include it "
                f"in your next commit:\n{a['record']}"
            )
            continue

        if st == "ESCALATE":
            e = r.get("escalation") or {"reason": "beyond-capability", "tried": r.get("concerns") or "", "state": "", "next": ""}
            advice = ""
            if e.get("reason") == "carve-out-uncertainty" and autonomy != "interactive":
                a = await ask_arbiter(
                    "A sprint-executor escalated with carve-out uncertainty (a trust boundary, a data-loss path, auth).\n"
                    f"- What it tried: {e['tried']}\n- Branch state: {e['state']}\n- The question to settle: {e['next']}",
                    "",
                )
                if a and a.get("class") == "reserved":
                    base_q = a.get("ask_user") or {"question": e["next"]}
                    return {
                        "ret": build_result(
                            "PARKED",
                            r,
                            {"question": dict(base_q, **{"from": "arbiter", "class": "reserved", "reason": "carve-out decision"})},
                        )
                    }
                if a and a.get("record"):
                    decisions.append(a["record"])
                    advice = (
                        f"\nThe arbiter has ruled on the open question ({a['class']}): {a['decision']}\n"
                        f"Record verbatim in Pre-Sprint Decisions: {a['record']}"
                    )
            prev_tier = current_tier()
            if state["rung"] + 1 >= len(escalation):
                return {
                    "ret": build_result(
                        "PARKED",
                        r,
                        {
                            "question": {
                                "question": f"{sprint_id} escalated past the top of the routing ladder ({prev_tier}): {e['next']}",
                                "context": f"tried: {e['tried']} — state: {e['state']}",
                                "options": [],
                                "default": "",
                                "from": "executor",
                                "reason": f"escalation exhausted ({e['reason']})",
                            }
                        },
                    )
                }
            state["rung"] += 1
            escalations.append({"from": prev_tier, "to": current_tier(), "reason": e["reason"]})
            log(f"{sprint_id}: ESCALATE ({e['reason']}) — {prev_tier} -> {current_tier()}")
            directive = (
                f"The previous executor ({prev_tier}) escalated this sprint to you: {e['reason']}.\n"
                f"TRIED: {e['tried']}\nSTATE: {e['state']}\nNEXT: {e['next']}{advice}\n"
                "Leave the sprint file's `tier:` as the planner assigned it — the orchestrator records the escalation at land."
            )
            continue

        return {
            "ret": build_result(
                "PARKED",
                r,
                {"question": {"question": f"executor returned an unknown status: {st}", "from": "executor", "reason": "protocol error"}},
            )
        }


def _finish_early(payload):
    print(json.dumps(payload))
    raise SystemExit(0)


phase("Execute")
ran = await drive(
    "execute",
    "Execute",
    None,
    f"The orchestrator resolved what stopped the previous run:\n{resume}" if resume else None,
)
if "ret" in ran:
    _finish_early(ran["ret"])

phase("Doc-sync")
try:
    state["doc_sync"] = await agent(
        "You are the doc-sync subagent. Follow your agent instructions (.agents/agents/doc-sync.md).\n\n"
        f"- Worktree (read-only for you; operate via git -C and absolute paths, never edit, never commit): {wt}\n"
        f"- The sprint's diff: `{diff_spec}`\n"
        f"- Sprint file: the single file matching {wt}/docs/sprints/in-progress/{sprint_id}-*.md\n"
        f"- Repo root: {repo_root}\n"
        f"- Wave ledger dir: {ledger_path}\n\n"
        "You run inside the sprint's run, after execution and before review. Return via finish.",
        schema=DOCSYNC_SCHEMA,
        role=f"doc-sync:{sprint_id}",
        type_name="doc-sync",
        model=agy_tier(get_role("doc-sync"), "flash"),
    )
except Exception:
    state["doc_sync"] = None

doc_sync = state["doc_sync"]
if not doc_sync:
    _finish_early(
        build_result(
            "PARKED",
            state["last"],
            {
                "question": {
                    "question": f"{sprint_id}: the doc-sync pass did not return — re-launch the run, or settle the Close rows another way?",
                    "from": "doc-sync",
                    "reason": "the Close rows cannot carry real outcomes without it",
                }
            },
        )
    )

doc_edits = doc_sync.get("doc_edits") or []
edits_text = "\n".join(f"   - {e['path']}: {e['change']}" for e in doc_edits) if doc_edits else "   - none"
adr_line = (
    "No ADR is needed."
    if re.match(r"^no\b", (doc_sync.get("adr_needed") or "").strip(), re.IGNORECASE)
    else f"An ADR is needed: {doc_sync['adr_needed']} — draft it on your branch per .agents/skills/adr/SKILL.md."
)
ev_line = (
    "Evidence spot-check: ok."
    if re.match(r"^ok\b", (doc_sync.get("evidence") or "").strip(), re.IGNORECASE)
    else f"Evidence spot-check found a gap — fix the citation (or uncheck and return BLOCKED): {doc_sync['evidence']}"
)
close_task = (
    "**Close stage — the doc-sync pass over your branch has returned.** Do exactly this, then return DONE:\n"
    f"1. Apply these doc edits on your branch (a path outside your `touches:` -> return NEEDS_CLAIM; never edit INDEX.md / ROADMAP.md / DOC_HEALTH.md):\n{edits_text}\n"
    f"2. {adr_line}\n"
    f"3. {ev_line}\n"
    "4. Tick the three Close rows with the REAL outcome (never 'pending', never 'awaiting'):\n"
    f"   - [x] Docs synced — {doc_sync['docs_synced']}\n"
    f"   - [x] New docs registered — {doc_sync['new_docs_registered']}\n"
    f"   - [x] ADR check — {doc_sync['adr_check']}\n"
    f"5. Run scripts/sprint/gate.sh --scoped --sprint {sprint_id} if you changed anything but the sprint file, then `close-check.mjs <file>` with NO flag until exit 0, and commit `{sprint_id}: close checklist — doc-sync outcomes`."
)
ran_close = await drive("close", "Doc-sync", close_task, None)
if "ret" in ran_close:
    _finish_early(ran_close["ret"])

# ------------------------------------------------------------------ Review (Claude) -> Verify (Gemini) -> Fix
LENSES = (
    [{"key": "spike"}]
    if is_spike
    else [{"key": "correctness"}, {"key": "security"}, {"key": "tests"}]
    if high_risk
    else [{"key": "review"}]
)

cross_review_script = os.environ.get(
    "CROSS_REVIEW_SCRIPT",
    os.path.join(repo_root, "scripts", "sprint", "cross-review.mjs"),
)


async def run_cross_code_review(lens_obj):
    lr = lens_role(lens_obj["key"])
    cmd = [
        "node",
        cross_review_script,
        "--role",
        "reviewer",
        "--host",
        "gemini",
        "--tier",
        current_tier(),
        "--risk",
        "high" if high_risk else "low",
        "--lens",
        lens_obj["key"],
        "--model-class",
        lr.get("model", "opus"),
        "--effort",
        lr.get("effort", "high"),
        "--worktree",
        wt,
        "--diff-spec",
        diff_spec,
        "--sprint-file",
        f"{wt}/docs/sprints/in-progress/{sprint_id}-*.md",
        "--repo-root",
        repo_root,
        "--json",
    ]
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout_b, stderr_b = await proc.communicate()
        if stderr_b:
            for line in stderr_b.decode("utf-8", errors="replace").strip().splitlines():
                if line.strip():
                    log(line.strip())
        if proc.returncode != 0:
            return None
        return json.loads(stdout_b.decode("utf-8"))
    except Exception as exc:
        log(f"{sprint_id}: cross-review ({lens_obj['key']}) failed ({exc})")
        return None


def finding_key(f):
    raw = f"{f.get('location', '')}::{f.get('description', '')}".lower()
    return re.sub(r"\s+", " ", raw)[:160]


def also_at(f):
    return f" (also at {', '.join(f['also_at'])})" if f.get("also_at") else ""


def verifier_groups(items):
    """Each Critical alone, the Important ones together in batches of at most VERIFY_BATCH_MAX.
    `items` are dicts {f, n, fid}; fid is the id the fix prompt uses later (F<position>)."""
    groups = [{"items": [x], "batch": 0} for x in items if x["f"].get("severity") == "Critical"]
    rest = [x for x in items if x["f"].get("severity") != "Critical"]
    for i in range(0, len(rest), VERIFY_BATCH_MAX):
        groups.append({"items": rest[i : i + VERIFY_BATCH_MAX], "batch": sum(1 for g in groups if g["batch"]) + 1})
    return groups


def verify_block(x):
    f = x["f"]
    return (
        f"{x['fid']}\n"
        f"- Severity claimed: {f['severity']} (Critical = correctness/security/data-loss; Important = will bite; Minor = note only). Map downgrade to downgrade-major (-> Important) or downgrade-minor (-> Minor).\n"
        f"- Location: {f['location']}{also_at(f)}\n"
        f"- Quoted: {f['quote']}\n"
        f"- Claim: {f['description']}\n"
        f"- Proposed fix: {f['fix']}\n"
        + (
            f"- Reviewer's repro (run it in the worktree — see your agent instructions; a repro that does not show the claimed failure refutes the finding): `{f['repro'].get('command', '')}` -> expected: {f['repro'].get('expected', '')}\n"
            if f.get("repro")
            else ""
        )
    )


def verify_prompt(group):
    one = len(group) == 1
    return (
        "You are the finding-verifier subagent. Follow your agent instructions "
        "(.agents/agents/finding-verifier.md).\n\n"
        f"An independent code reviewer raised {'this finding' if one else f'these {len(group)} findings'} on `{diff_spec}`. "
        f"Try to refute {'it' if one else 'each one'} against the code at the branch HEAD."
        + (
            ""
            if one
            else " Judge each finding on its own evidence: one that stands, or one that falls, says nothing about the others. "
            "Return exactly one verdict per finding id; a finding you return no verdict for is treated as unverified."
        )
        + "\n\n"
        + "\n".join(verify_block(x) for x in group)
        + f"- Worktree: {wt}\n\n"
        f"Return your verdict{'' if one else 's'} via finish: a `verdicts` entry per finding id, each with `method` (ran | read) — and `command` and the decisive `output` line when you ran something."
    )


async def verify_group(g):
    group = g["items"]
    try:
        res = await agent(
            verify_prompt(group),
            schema=VERDICT_SCHEMA,
            role=f"verify:{sprint_id}#batch{g['batch']}" if g["batch"] else f"verify:{sprint_id}#{group[0]['n']}",
            type_name="finding-verifier",
            model=agy_tier(get_role("finding-verifier"), "flash"),
        )
    except Exception:
        res = None
    asked = {x["fid"] for x in group}
    got = {}
    for v in (res or {}).get("verdicts") or []:
        if isinstance(v, dict) and v.get("id") in asked and v["id"] not in got:
            got[v["id"]] = v
    return got


def apply_verdict(f, v):
    verdict = v.get("verdict")
    sev = "Important" if verdict == "downgrade-major" else "Minor" if verdict == "downgrade-minor" else f["severity"]
    out = dict(f)
    out["severity"] = sev
    out["raised_as"] = f["severity"]
    out["verdict"] = verdict
    out["verifier_note"] = v.get("note", "")
    if v.get("method") in ("ran", "read"):
        out["method"] = v["method"]
        if v["method"] == "ran":
            out["verified_command"] = v.get("command", "")
            out["verified_output"] = v.get("output", "")
    return out


phase("Review")
reviews = list(await asyncio.gather(*(run_cross_code_review(l) for l in LENSES)))
ran_lenses = [
    {
        "lens": LENSES[i]["key"],
        "ok": bool(reviews[i]),
        "summary": reviews[i].get("summary", "") if reviews[i] else "reviewer did not return",
        **({"reviewed_by": reviews[i]["reviewed_by"]} if reviews[i] and reviews[i].get("reviewed_by") else {}),
    }
    for i in range(len(LENSES))
]

seen = set()
raised = []
for i, rev in enumerate(reviews):
    for f in (rev or {}).get("findings") or []:
        k = finding_key(f)
        if k in seen:
            continue
        seen.add(k)
        item = dict(f)
        item["lens"] = LENSES[i]["key"]
        raised.append(item)

# The commit the first review read — a fix re-check looks at what changed since. Only a sha is
# accepted: it is interpolated into a command the verifier runs.
reviewed_head = next(
    (r["reviewed_head"] for r in reviews if r and re.fullmatch(r"[0-9a-fA-F]{7,64}", str(r.get("reviewed_head") or ""))),
    "",
)

phase("Verify")
# Pre-existing findings are information only (never block) and Minor ones are only noted: neither is verified.
verify_items = [
    {"f": f, "n": i + 1, "fid": f"F{i + 1}"}
    for i, f in enumerate(raised)
    if not f.get("pre_existing") and f.get("severity") != "Minor"
]
verify_groups = verifier_groups(verify_items)
verdict_maps = await asyncio.gather(*(verify_group(g) for g in verify_groups))
verdict_of = {}
for m in verdict_maps:
    verdict_of.update(m)
verified_findings = []
for i, f in enumerate(raised):
    out = dict(f)
    if f.get("pre_existing"):
        out["verdict"] = "not-verified-pre-existing"
    elif f.get("severity") == "Minor":
        out["verdict"] = "not-verified-minor"
    elif f"F{i + 1}" in verdict_of:
        out = apply_verdict(f, verdict_of[f"F{i + 1}"])
    else:
        out["verdict"] = "unverified"  # no verdict came back for it
    verified_findings.append(out)


def must_fix(f):
    return not f.get("pre_existing") and f.get("verdict") != "refuted" and f.get("severity") in ("Critical", "Important")


all_findings = []
for i, f in enumerate(verified_findings):
    item = dict(f)
    item["id"] = f"F{i + 1}"
    if f.get("pre_existing"):
        item["disposition"] = "pre-existing"
    elif f.get("verdict") == "refuted":
        item["disposition"] = "refuted"
    elif must_fix(f):
        item["disposition"] = "open"
    else:
        item["disposition"] = "noted"
    all_findings.append(item)

rounds = 0
unreviewed = [r["lens"] for r in ran_lenses if not r["ok"]]

phase("Fix")
fix_diff = f'`git -C "{wt}" diff {reviewed_head}..HEAD`' if reviewed_head else f"`{diff_spec}`"
while any(f["disposition"] == "open" for f in all_findings) and rounds < MAX_FIX_ROUNDS:
    rounds += 1
    open_items = [f for f in all_findings if f["disposition"] == "open"]
    log(f"{sprint_id}: fix round {rounds} — {len(open_items)} finding(s)")
    bullets = "\n".join(
        f"{f['id']} [{f['severity']}{', unverified' if f.get('verdict') == 'unverified' else ''}] "
        f"{f['location']}{also_at(f)} — {f['description']}\n    quoted: {f['quote']}\n    suggested fix: {f['fix']}"
        for f in open_items
    )
    fix_directive = (
        "An independent cross-provider review of your branch raised these findings, each confirmed "
        "by a second agent (or left unverified — then check it yourself). Fix every one: change "
        f"the code, re-run scripts/sprint/gate.sh --scoped --sprint {sprint_id}, commit as `{sprint_id}: address review — <finding>`. "
        "Do not touch the sprint file's `### Review` section — the orchestrator records the review at land. "
        "If you are certain a finding is wrong, mark it `disputed` with file:line evidence.\n\n"
        f"{bullets}\n\n"
        "Return status DONE with one `fixes` entry per finding id (fixed: commit sha; disputed: evidence)."
    )
    try:
        fix_res = await agent(
            executor_prompt(fix_directive, "fix"),
            schema=STATUS_SCHEMA,
            role=f"fix:{sprint_id} r{rounds}",
            type_name="sprint-executor",
            model=agy_tier(get_role(tier_name()), "flash"),
        )
    except Exception:
        fix_res = None

    if not fix_res:
        log(f"{sprint_id}: fix executor died in round {rounds}")
        continue
    if fix_res.get("status") == "NEEDS_CLAIM":
        _finish_early(
            build_result(
                "NEEDS_CLAIM",
                fix_res,
                {"needs_claim_paths": fix_res.get("needs_claim_paths") or [], "concerns": "raised while fixing review findings"},
            )
        )
    state["last"] = dict(
        state["last"] or {},
        commits=fix_res.get("commits") or (state["last"] or {}).get("commits") or [],
        gate=fix_res.get("gate") or (state["last"] or {}).get("gate") or "",
        close_check=fix_res.get("close_check") or (state["last"] or {}).get("close_check") or "",
    )
    by_id = {x["id"]: x for x in (fix_res.get("fixes") or []) if "id" in x}

    # A disputed finding is the arbiter's call; the rest go to a verifier: a Critical alone, the
    # Important ones together in batches of at most VERIFY_BATCH_MAX, one result per finding.
    async def settle_dispute(f, claim):
        a = (
            None
            if autonomy == "interactive"
            else await ask_arbiter(
                "An executor disputes a review finding. Decide on the evidence whether the finding stands.\n"
                f"- Finding ({f['severity']}) at {f['location']}: {f['description']}\n"
                f"- Quoted by the reviewer: {f['quote']}\n"
                f"- The executor's rebuttal: {claim['detail']}\n"
                "DECISION must begin with the word STANDS or OVERTURNED.",
                f"- Review diff: `{diff_spec}`",
            )
        )
        if a and a.get("class") != "reserved" and re.match(r"^\s*OVERTURNED", a.get("decision", ""), re.IGNORECASE):
            if a.get("record"):
                decisions.append(a["record"])
            return [{"id": f["id"], "disposition": "overturned", "detail": a.get("principle", "")}]
        return [
            {
                "id": f["id"],
                "disposition": "open",
                "detail": f"arbiter: finding stands — {a['principle']}" if a else "disputed; not arbitrated",
            }
        ]

    def recheck_block(f):
        claim = by_id.get(f["id"])
        author_msg = f"fixed in {claim['detail']}" if claim else "nothing — no fix was reported for it"
        return (
            f"{f['id']}\n"
            f"- Finding ({f['severity']}) at {f['location']}{also_at(f)}: {f['description']}\n"
            f"- Originally quoted: {f['quote']}\n"
            + (
                f"- Re-run the reviewer's repro at HEAD: `{f['repro'].get('command', '')}` (it showed: {f['repro'].get('expected', '')})\n"
                if f.get("repro")
                else ""
            )
            + f"- The author says: {author_msg}\n"
        )

    def recheck_prompt(fs):
        one = len(fs) == 1
        return (
            "You are the finding-verifier subagent. Follow your agent instructions "
            "(.agents/agents/finding-verifier.md).\n\n"
            f"{'A review finding was reported fixed' if one else f'{len(fs)} review findings were reported fixed'}. "
            f"Check the branch HEAD in {wt}: {'does the finding still hold' if one else 'does each finding still hold'}? "
            f"The fix is what changed since the review ({fix_diff}). Look there and at the code it touches; "
            "code the review already covered that the fix did not touch is not re-opened, because re-reading it "
            "spends fix rounds on things this sprint did not cause. A fix that broke something it touched leaves "
            "the finding unresolved — say what broke."
            + (
                ""
                if one
                else " Judge each finding on its own evidence and return exactly one result per finding id; a finding you return no result for stays open."
            )
            + "\n\n"
            + "\n".join(recheck_block(f) for f in fs)
            + "\nReturn resolved=true only if the code at HEAD no longer has the problem; quote the line that decides it. "
            "Results go in a `results` entry per finding id."
        )

    async def recheck_group(g):
        fs = [x["f"] for x in g["items"]]
        try:
            rc = await agent(
                recheck_prompt(fs),
                schema=RECHECK_SCHEMA,
                role=f"recheck:{sprint_id}:batch{g['batch']}" if g["batch"] else f"recheck:{sprint_id}:{fs[0]['id']}",
                type_name="finding-verifier",
                model=agy_tier(get_role("finding-verifier"), "flash"),
            )
        except Exception:
            rc = None
        got = {}
        for x in (rc or {}).get("results") or []:
            if isinstance(x, dict) and any(f["id"] == x.get("id") for f in fs) and x["id"] not in got:
                got[x["id"]] = x
        out = []
        for f in fs:
            x = got.get(f["id"])
            claim = by_id.get(f["id"])
            if x and x.get("resolved"):
                out.append({"id": f["id"], "disposition": "fixed", "detail": claim["detail"] if claim else ""})
            else:
                out.append({"id": f["id"], "disposition": "open", "detail": x["evidence"] if x else "re-check did not return"})
        return out

    disputed = [f for f in open_items if (by_id.get(f["id"]) or {}).get("disposition") == "disputed"]
    recheck_groups = verifier_groups([{"f": f, "n": 0, "fid": f["id"]} for f in open_items if f not in disputed])
    checked = await asyncio.gather(
        *(settle_dispute(f, by_id[f["id"]]) for f in disputed),
        *(recheck_group(g) for g in recheck_groups),
    )
    for upds in checked:
        for upd in upds:
            for f in all_findings:
                if f["id"] == upd["id"]:
                    f["disposition"] = upd["disposition"]
                    f["detail"] = upd["detail"]


def method_tag(f):
    # How a finding was verified (omitted when the verifier did not say): executed, or read.
    if f.get("method") == "ran":
        cmd = f" `{f['verified_command'][:100]}`" if f.get("verified_command") else ""
        out = f" → {f['verified_output'][:100]}" if f.get("verified_output") else ""
        return f" [method: ran{cmd}{out}]"
    if f.get("method") == "read":
        return " [method: read]"
    return ""


def format_record_line(f):
    head = f"- {f['severity']} ({f['lens']}) {f['location']}{also_at(f)} — {f['description']}{method_tag(f)}"
    disp = f["disposition"]
    if disp == "pre-existing":
        return f"{head} — pre-existing: not in this diff, not fixed here; offer to docs/TODOS.md"
    if disp == "fixed":
        return f"{head} — fixed {f.get('detail', '')}".strip()
    if disp == "refuted":
        return f"{head} — refuted on verification: {f.get('verifier_note', '')}".strip()
    if disp == "overturned":
        return f"{head} — overturned by arbiter: {f.get('detail', '')}"
    if disp == "noted":
        why = "minor, noted" if f["severity"] == "Minor" else "downgraded on verification"
        return f"{head} — declined: {why}"
    return f"{head} — OPEN: {f.get('detail') or 'not resolved'}"


still_open = [f for f in all_findings if f["disposition"] == "open"]
if all_findings:
    review_record = [format_record_line(f) for f in all_findings]
else:
    lens_names = ", ".join(r["lens"] for r in ran_lenses)
    pass_label = "spike review" if is_spike else "high-risk deep pass" if high_risk else "standard pass"
    review_record = [f"— no material issues found ({lens_names}; cross-provider Claude review, {pass_label})"]

# Who actually reviewed — a degraded review (budget / quota step-down / quota fallback) is never silent.
reviewers = [r for r in ran_lenses if r.get("reviewed_by")]
if reviewers:
    parts = []
    for r in reviewers:
        rb = r["reviewed_by"]
        why = f"; {rb['reason']}" if rb.get("reason") else ""
        parts.append(f"{r['lens']} — {rb.get('model')} ({rb.get('provider')} via {rb.get('via')}{why})")
    review_record.append(f"- Reviewed by: {'; '.join(parts)}")

if unreviewed:
    review_record.append(f"- REVIEW INCOMPLETE — lens(es) that did not run: {', '.join(unreviewed)}")

# Only pre-existing findings: the change itself is clean — say so ahead of them.
if all_findings and all(f["disposition"] == "pre-existing" for f in all_findings) and not unreviewed:
    review_record.insert(0, f"— no material issues found in this change ({', '.join(r['lens'] for r in ran_lenses)}); pre-existing code noted below")

review_summary = {
    "lenses": ran_lenses,
    "rounds": rounds,
    "counts": {
        # findings about this diff; pre-existing ones are information and were never put to a verifier
        "raised": sum(1 for f in all_findings if f["disposition"] != "pre-existing"),
        **({"pre_existing": sum(1 for f in all_findings if f["disposition"] == "pre-existing")} if any(f["disposition"] == "pre-existing" for f in all_findings) else {}),
        "confirmed": sum(1 for f in all_findings if f["disposition"] in ("fixed", "open", "overturned")),
        "fixed": sum(1 for f in all_findings if f["disposition"] == "fixed"),
        "refuted": sum(1 for f in all_findings if f["disposition"] == "refuted"),
        "overturned": sum(1 for f in all_findings if f["disposition"] == "overturned"),
        "noted": sum(1 for f in all_findings if f["disposition"] == "noted"),
        "open": len(still_open),
    },
    # how the verified findings were settled: by executing a command (ran) or by reading (read)
    "verified": {
        "ran": sum(1 for f in all_findings if f.get("method") == "ran"),
        "read": sum(1 for f in all_findings if f.get("method") == "read"),
    },
    "findings": [
        {
            "id": f["id"],
            "severity": f["severity"],
            "lens": f["lens"],
            "location": f["location"],
            "description": f["description"],
            "disposition": f["disposition"],
            "detail": f.get("detail") or "",
            **({"also_at": f["also_at"]} if f.get("also_at") else {}),
            **({"method": f["method"]} if f.get("method") else {}),
        }
        for f in all_findings
    ],
}

if still_open or unreviewed:
    q_text = (
        f"{sprint_id}: the independent review did not complete ({', '.join(unreviewed)}) — land unreviewed, or re-run the review?"
        if unreviewed and not still_open
        else f"{sprint_id}: {len(still_open)} review finding(s) still stand after {rounds} fix round(s) — fix further, accept, or spin a follow-up?"
    )
    _finish_early(
        build_result(
            "PARKED",
            state["last"],
            {
                "review": review_summary,
                "review_record": review_record,
                "question": {
                    "question": q_text,
                    "context": " | ".join(f"{f['id']} {f['severity']} {f['location']}: {f['description']}" for f in still_open),
                    "options": [],
                    "default": "",
                    "from": "review",
                    "class": "reserved",
                    "reason": "landing with open Critical/Important findings, or without a review, weakens a check",
                },
            },
        )
    )

log(
    f"{sprint_id}: ready to land — {review_summary['counts']['raised']} finding(s): "
    f"{review_summary['counts']['fixed']} fixed, {review_summary['counts']['refuted']} refuted, "
    f"{review_summary['counts']['noted']} noted"
)
print(json.dumps(build_result("READY_TO_LAND", state["last"], {"review": review_summary, "review_record": review_record})))
