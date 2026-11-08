"""What a phone needs to review and approve a run: a compact view and step-up challenges.

The compact view is built from the same store data as GET /v1/runs/{id}, minus
the parts a reviewer doesn't need on a small screen (raw model calls, prompts).

Step-up for high-risk runs. Approving a run of a WRITE_WITH_CONSENT agent needs a
fresh, single-use challenge:

1. The app asks for a challenge and sends the actions hash it is showing the human.
   The server refuses if that hash is already stale.
2. The server returns a random nonce, bound to (run, operator, actions hash), valid
   for CHALLENGE_TTL_S seconds.
3. The app checks the human is present (biometrics) and sends the nonce with the approval.
4. The server marks the nonce used (compare-and-set), checks the binding and expiry,
   and gives the bound hash to the gate, which compares it with what it is about to apply.

Biometrics only prove someone unlocked the phone. The server's guarantee comes from
step 4: an approval must carry a nonce that is fresh, unused, issued to this operator
for this run, and bound to the exact actions that get applied.
"""
from __future__ import annotations

import hashlib
import secrets
import time
from typing import Any

from .gate import ActionsChanged, actions_hash
from .policy import Registry, Tier
from .store import Store

CHALLENGE_TTL_S = 60
clock = time.time   # tests replace this to move time forward

TIER_LABELS = {Tier.READ_ONLY: "read_only", Tier.DRAFTS: "drafts", Tier.WRITE_WITH_CONSENT: "writes"}


class ChallengeError(Exception):
    """The approval challenge is missing, unknown, expired, used, or bound to something else."""


class NotAwaitingApproval(Exception):
    pass


def needs_step_up(registry: Registry, agent: str) -> bool:
    return registry.agents[agent].tier is Tier.WRITE_WITH_CONSENT


def _digest(nonce: str) -> str:
    return hashlib.sha256(nonce.encode()).hexdigest()


def issue_challenge(store: Store, run_id: str, operator: str, reviewed_hash: str) -> dict[str, Any]:
    run = store.get(run_id)
    if not run or run["status"] != "awaiting_approval":
        raise NotAwaitingApproval(f"run {run_id} is not awaiting approval")
    current = actions_hash(store.actions(run_id))
    if reviewed_hash != current:
        raise ActionsChanged(f"run {run_id}: the staged actions changed since they were reviewed")
    nonce = secrets.token_urlsafe(32)
    store.add_challenge(_digest(nonce), run_id, operator, current, clock() + CHALLENGE_TTL_S)
    store.log(run_id, "challenge_issued", {"to": operator, "ttl_s": CHALLENGE_TTL_S})
    return {"challenge": nonce, "expires_in": CHALLENGE_TTL_S}


def redeem_challenge(store: Store, nonce: str, run_id: str, operator: str) -> str:
    """Use up the challenge and return the actions hash it is bound to. Raises ChallengeError."""
    digest = _digest(nonce)
    now = clock()
    bound = store.use_challenge(digest, run_id, operator, now)
    if bound is not None:
        return bound
    # The atomic update refused it; look it up only to give a precise reason.
    row = store.get_challenge(digest)
    if row is None:
        reason = "unknown challenge"
    elif row["run_id"] != run_id:
        reason = "challenge was issued for another run"
    elif row["operator"] != operator:
        reason = "challenge was issued to another operator"
    elif row["used"] is not None:
        reason = "challenge was already used"
    else:
        reason = "challenge expired"
    store.log(run_id, "challenge_refused", {"by": operator, "reason": reason})
    raise ChallengeError(reason)


# --- the compact view ---

def summarize(tool: str, args: dict[str, Any]) -> str:
    """One plain sentence per staged action. Unknown tools fall back to name(args)."""
    if tool == "label_issue":
        return f"Add label(s) {', '.join(args.get('labels', []))} to {args.get('issue_id')}"
    if tool == "comment_on_issue":
        return f"Comment on {args.get('issue_id')}: \"{args.get('body', '')}\""
    if tool == "draft_digest":
        return f"Post to #{args.get('channel')}: \"{args.get('text', '')}\""
    if tool == "notify_person":
        return f"Message {args.get('person')}: \"{args.get('text', '')}\""
    return f"{tool}({', '.join(f'{k}={v!r}' for k, v in sorted(args.items()))})"


def approval_view(store: Store, registry: Registry, run_id: str) -> dict[str, Any] | None:
    run = store.get(run_id)
    if not run:
        return None
    spec = registry.agents.get(run["agent"])
    events = store.events(run_id)
    actions = store.actions(run_id)
    staged_at = next((e["ts"] for e in reversed(events)
                      if e["kind"] == "status" and e["data"].get("status") == "awaiting_approval"), None)
    seen = (run["state"] or {}).get("seen") or {}
    return {
        "run_id": run_id,
        "agent": run["agent"],
        "owner": spec.owner if spec else None,
        "tier": TIER_LABELS[spec.tier] if spec else None,
        "step_up_required": needs_step_up(registry, run["agent"]) if spec else True,
        "status": run["status"],
        "staged_at": staged_at,
        "answer": (run["result"] or {}).get("answer"),
        "actions_hash": actions_hash(actions),
        "actions": [{"id": a["id"], "tool": a["tool"], "status": a["status"],
                     "summary": summarize(a["tool"], a["args"]), "args": a["args"]} for a in actions],
        # What the guards checked the drafts against. Private message text is left out on purpose.
        "evidence": {
            "reads": [{"tool": e["data"]["call"]["name"], "items": e["data"].get("result_items")}
                      for e in events if e["kind"] == "tool_call"],
            "issues_read": seen.get("issues", {}),
            "guard_rejections": [p for e in events if e["kind"] == "guard_rejected"
                                 for p in e["data"].get("problems", [])],
        },
    }


def pending(store: Store, registry: Registry) -> list[dict[str, Any]]:
    return [approval_view(store, registry, r["id"]) for r in store.runs("awaiting_approval")]
