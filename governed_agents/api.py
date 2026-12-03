"""HTTP surface.

POST /v1/events/{agent}       signed webhook (HMAC-SHA256) -> queued run; redeliveries are de-duplicated
GET  /v1/runs?status=...      list runs (e.g. the approval queue)
GET  /v1/runs/{id}            the run, its staged actions and its full audit log (enough to reconstruct it)
POST /v1/runs/{id}/approve    apply staged actions (all or nothing); write-tier runs need a challenge
POST /v1/runs/{id}/reject

For the phone app (see approvals.py and push.py):
GET    /v1/approvals                       runs awaiting approval, compact and human-readable
GET    /v1/approvals/{id}                  one run in the same shape
POST   /v1/runs/{id}/approval-challenge    single-use nonce for a step-up approval
POST   /v1/devices                         register an Expo push token for this operator
DELETE /v1/devices/{token}                 unregister it (sign-out)
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from pydantic import BaseModel

from . import approvals, gate, push
from .agents import build
from .store import Store

app = FastAPI(title="governed-agents")
STORE = Store(os.environ.get("DATABASE_URL", "sqlite:///agents.db"))
REGISTRY, TRACKER, CHAT = build(STORE)


def _keys() -> set[str]:
    return {k for k in os.environ.get("OPERATOR_KEYS", "").split(",") if k}


def operator(x_api_key: str = Header(default=""), x_operator: str = Header(default="")) -> str:
    keys = _keys()
    if not keys or not any(hmac.compare_digest(x_api_key, k) for k in keys):
        raise HTTPException(401, "invalid API key")
    if not x_operator:
        raise HTTPException(400, "X-Operator (who is acting) is required for the audit log")
    return x_operator


@app.post("/v1/events/{agent}", status_code=202)
async def event(agent: str, request: Request, x_signature: str = Header(default=""),
                x_event_id: str = Header(default="")):
    secret = os.environ.get("WEBHOOK_SECRET", "")
    body = await request.body()
    expected = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    if not secret or not hmac.compare_digest(x_signature, expected):
        raise HTTPException(401, "bad signature")
    if agent not in REGISTRY.agents:
        raise HTTPException(404, "unknown agent")
    try:
        trigger = json.loads(body or b"{}")
    except json.JSONDecodeError:
        raise HTTPException(400, "body must be JSON")
    run_id, created = STORE.enqueue(agent, trigger, dedup_key=f"{agent}:{x_event_id}" if x_event_id else None)
    return {"run_id": run_id, "duplicate": not created}


@app.get("/v1/runs")
def list_runs(status: str | None = None, who: str = Depends(operator)):
    return [{k: r[k] for k in ("id", "agent", "status", "attempts", "result")} for r in STORE.runs(status)]


@app.get("/v1/runs/{run_id}")
def get_run(run_id: str, who: str = Depends(operator)):
    run = STORE.get(run_id)
    if not run:
        raise HTTPException(404)
    run.pop("state", None)
    return {**run, "actions": STORE.actions(run_id), "events": STORE.events(run_id)}


class ApproveBody(BaseModel):
    actions_hash: str | None = None   # what the approver reviewed; refused (412) if it changed
    challenge: str | None = None      # required for write-tier agents


class ChallengeBody(BaseModel):
    actions_hash: str


class DeviceBody(BaseModel):
    expo_push_token: str


@app.post("/v1/runs/{run_id}/approve")
def approve(run_id: str, body: ApproveBody | None = None, who: str = Depends(operator)):
    body = body or ApproveBody()
    run = STORE.get(run_id)
    if not run:
        raise HTTPException(404)
    if run["status"] != "awaiting_approval":   # early, clear answer; the gate's compare-and-set still decides
        raise HTTPException(409, f"run {run_id} is {run['status']}, not awaiting approval")
    expected = body.actions_hash
    if body.challenge or approvals.needs_step_up(REGISTRY, run["agent"]):
        if not body.challenge:
            raise HTTPException(403, "this agent can write; approval needs a challenge from "
                                     "POST /v1/runs/{id}/approval-challenge")
        try:
            bound = approvals.redeem_challenge(STORE, body.challenge, run_id, who)
        except approvals.ChallengeError as e:
            raise HTTPException(403, str(e))
        if expected is not None and expected != bound:
            raise HTTPException(412, "actions_hash does not match the challenge")
        expected = bound
    try:
        return {"status": gate.approve(STORE, REGISTRY, run_id, who, expected_hash=expected)}
    except gate.ActionsChanged as e:
        raise HTTPException(412, str(e))
    except gate.GateError as e:
        raise HTTPException(409, str(e))


@app.post("/v1/runs/{run_id}/approval-challenge")
def approval_challenge(run_id: str, body: ChallengeBody, who: str = Depends(operator)):
    try:
        return approvals.issue_challenge(STORE, run_id, who, body.actions_hash)
    except approvals.NotAwaitingApproval as e:
        raise HTTPException(409, str(e))
    except gate.ActionsChanged as e:
        raise HTTPException(412, str(e))


@app.get("/v1/approvals")
def pending_approvals(who: str = Depends(operator)):
    return approvals.pending(STORE, REGISTRY)


@app.get("/v1/approvals/{run_id}")
def approval_detail(run_id: str, who: str = Depends(operator)):
    view = approvals.approval_view(STORE, REGISTRY, run_id)
    if not view:
        raise HTTPException(404)
    return view


@app.post("/v1/devices", status_code=201)
def register_device(body: DeviceBody, who: str = Depends(operator)):
    if not push.is_valid_token(body.expo_push_token):
        raise HTTPException(400, "not an Expo push token")
    STORE.add_device(who, body.expo_push_token)
    return {"registered": True}


@app.delete("/v1/devices/{token}")
def unregister_device(token: str, who: str = Depends(operator)):
    if not STORE.remove_device(who, token):
        raise HTTPException(404)
    return {"registered": False}


@app.post("/v1/runs/{run_id}/reject")
def reject(run_id: str, reason: str = "", who: str = Depends(operator)):
    try:
        gate.reject(STORE, run_id, who, reason)
    except gate.GateError as e:
        raise HTTPException(409, str(e))
    return {"status": "rejected"}


@app.get("/healthz")
def healthz():
    return {"ok": True}
