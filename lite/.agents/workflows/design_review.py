# Design review panel — Antigravity dynamic workflow behind /proposal Step 6 and /plan Phase 4.
#
# One `design-reviewer` per lens (via scripts/sprint/cross-review.mjs --host gemini), in
# parallel and blind to each other. Only the first lens of the panel is cross-provider Claude
# (--panel-index 0); the rest run on the host provider in a fresh context, and a quota limit may
# step down or fall back — each lens's `reviewed_by` says which. Then every blocker/major finding goes
# to a host-provider Gemini `finding-verifier` (flash / Gemini 4 Hydrogen) told to refute it.
# Each lens flows review -> verify independently (no cross-lens barrier).
#
# Invoke via Antigravity `run_workflow`:
#   run_workflow(
#     ScriptPath="<repoRoot>/.agents/workflows/design_review.py",
#     Description="Design review panel",
#     Args={
#       "kind": "proposal" | "plan",
#       "artifact": "/abs/path/docs/proposals/NNN-title.md",
#       "repoRoot": "/abs/repo/root",
#       "lenses": ["feasibility", "architecture", "scope"],
#       "sprintFiles": ["/abs/path/docs/sprints/backlog/S-012-x.md"],  # kind "plan" only
#     },
#   )
import asyncio
import json
import os

PASS_SCORE = 7

VERDICT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["verdict", "evidence", "note"],
    "properties": {
        "verdict": {
            "enum": ["confirmed", "refuted", "downgrade-major", "downgrade-minor", "unverified"]
        },
        "evidence": {
            "type": "string",
            "description": 'file:line "quoted text" or section that decides it',
        },
        "note": {"type": "string", "description": "one sentence"},
    },
}

kind = args.get("kind")
artifact = args.get("artifact")
repo_root = args.get("repoRoot")
lenses = args.get("lenses")
sprint_files = args.get("sprintFiles") or []

if kind not in ("proposal", "plan"):
    raise ValueError('args.kind must be "proposal" or "plan"')
if not artifact or not repo_root:
    raise ValueError("args.artifact and args.repoRoot are required")
if not isinstance(lenses, list) or len(lenses) == 0:
    raise ValueError("args.lenses must be a non-empty array")

if kind == "plan":
    sf_lines = "\n".join(f"  - {f}" for f in sprint_files)
    subject = f"the plan breakdown: source {artifact}; sprint files produced from it:\n{sf_lines}"
else:
    subject = f"the proposal at {artifact}"

cross_review_script = os.environ.get(
    "CROSS_REVIEW_SCRIPT",
    os.path.join(repo_root, "scripts", "sprint", "cross-review.mjs"),
)

log(f"design-review ({kind}): {len(lenses)} lens(es) — {', '.join(lenses)} (Claude review / Gemini verify)")


async def run_cross_review_lens(lens):
    cmd = [
        "node",
        cross_review_script,
        "--role",
        "design-reviewer",
        "--host",
        "gemini",
        "--kind",
        kind,
        "--lens",
        lens,
        "--panel-index",
        str(lenses.index(lens)),
        "--artifact",
        artifact,
        "--repo-root",
        repo_root,
        "--model-class",
        "opus",
        "--effort",
        "high",
        "--json",
    ]
    if kind == "plan" and sprint_files:
        cmd.extend(["--sprint-files", ",".join(sprint_files)])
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
        log(f"{lens}: cross-review failed ({exc})")
        return None


async def verify_finding(lens, idx, finding):
    if finding.get("severity") == "minor":
        out = dict(finding)
        out["verdict"] = "not-verified-minor"
        return out
    prompt = (
        "You are the finding-verifier subagent. Follow your agent instructions "
        "(.agents/agents/finding-verifier.md).\n\n"
        f'An independent reviewer applying the "{lens}" lens to {subject} '
        "raised this finding. Try to refute it.\n\n"
        f"- Severity claimed: {finding.get('severity')}\n"
        f"- Claim: {finding.get('claim')}\n"
        f"- Evidence cited: {finding.get('evidence')}\n"
        f"- Proposed fix: {finding.get('fix')}\n"
        f"- Repo root: {repo_root}\n\n"
        "Return your verdict via finish (use downgrade-major / downgrade-minor when the gap "
        "is real but filed too high)."
    )
    try:
        v = await agent(
            prompt,
            schema=VERDICT_SCHEMA,
            role=f"verify:{lens}#{idx + 1}",
            type_name="finding-verifier",
            model="flash",
        )
    except Exception:
        v = None
    if not v:
        out = dict(finding)
        out["verdict"] = "unverified"
        out["verifier_note"] = "verifier did not return"
        return out
    verdict = v.get("verdict")
    orig_sev = finding.get("severity")
    if verdict == "downgrade-major":
        sev = "major"
    elif verdict == "downgrade-minor":
        sev = "minor"
    else:
        sev = orig_sev
    out = dict(finding)
    out["severity"] = sev
    out["raised_as"] = orig_sev
    out["verdict"] = verdict
    out["verifier_evidence"] = v.get("evidence", "")
    out["verifier_note"] = v.get("note", "")
    return out


async def run_lens_pipeline(lens):
    review = await run_cross_review_lens(lens)
    if not review:
        return {
            "lens": lens,
            "died": True,
            "score": None,
            "summary": "reviewer did not return",
            "findings": [],
        }
    raw_findings = review.get("findings") or []
    verified = await asyncio.gather(
        *(verify_finding(lens, i, f) for i, f in enumerate(raw_findings))
    )
    return {
        "lens": lens,
        "died": False,
        "score": review.get("score"),
        "summary": review.get("summary", ""),
        "reviewed_by": review.get("reviewed_by"),
        "findings": list(verified),
    }


phase("Review & Verify")
results = list(await asyncio.gather(*(run_lens_pipeline(lens) for lens in lenses)))

all_findings = [f for r in results for f in r["findings"]]
counts = {
    "raised": len(all_findings),
    "confirmed": sum(1 for f in all_findings if f.get("verdict") == "confirmed"),
    "refuted": sum(1 for f in all_findings if f.get("verdict") == "refuted"),
    "downgraded": sum(1 for f in all_findings if str(f.get("verdict", "")).startswith("downgrade")),
    "unverified": sum(1 for f in all_findings if f.get("verdict") == "unverified"),
}


def _standing(f):
    return f.get("verdict") != "refuted"


failing = [
    r["lens"]
    for r in results
    if r["died"]
    or (r["score"] is None or r["score"] < PASS_SCORE)
    or any(
        _standing(f) and f.get("severity") == "blocker" and f.get("verdict") == "confirmed"
        for f in r["findings"]
    )
]

for r in results:
    kept = sum(1 for f in r["findings"] if _standing(f))
    if r["died"]:
        log(f"{r['lens']}: did not run")
    else:
        log(
            f"{r['lens']}: {r['score']}/10 — {kept} finding(s) standing, "
            f"{len(r['findings']) - kept} refuted"
        )

output = {
    "pass": len(failing) == 0,
    "pass_score": PASS_SCORE,
    "failing": failing,
    "lenses": [
        {
            "lens": r["lens"],
            "died": r["died"],
            "score": r["score"],
            "summary": r["summary"],
            "reviewed_by": r.get("reviewed_by"),
            "findings": [f for f in r["findings"] if _standing(f)],
            "refuted": [f for f in r["findings"] if not _standing(f)],
        }
        for r in results
    ],
    "counts": counts,
}

print(json.dumps(output))
