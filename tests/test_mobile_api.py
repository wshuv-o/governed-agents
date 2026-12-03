"""The API the phone app uses: compact approvals view, push, and step-up approval challenges.

Most tests here are attacks: each one tries to get an approval through that should
not go through, and checks that nothing was applied.
"""
import importlib
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from governed_agents import approvals, gate, push
from governed_agents.model import Reply, Scripted, ToolCall
from governed_agents.runtime import Runtime
from governed_agents.world import Issue

OPS = {"X-API-Key": "op-key", "X-Operator": "lead@example.com"}
OTHER_OP = {"X-API-Key": "op-key", "X-Operator": "someone-else@example.com"}
TOKEN = "ExponentPushToken[abc123_-XYZ]"
SECRET_COMMENT = "Customer ACME-CORP reported card 4111 failing"


@pytest.fixture
def api(monkeypatch, tmp_path):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'api.db'}")
    monkeypatch.setenv("WEBHOOK_SECRET", "s")
    monkeypatch.setenv("OPERATOR_KEYS", "op-key")
    from governed_agents import api as module
    module = importlib.reload(module)
    module.TRACKER.issues["ENG-1"] = Issue("ENG-1", "Crash on upload", "triage")
    return module, TestClient(module.app)


def triage_run(module, on_awaiting=None) -> str:
    """A write-tier run (issue-triage) that staged a label and a comment."""
    run_id, _ = module.STORE.enqueue("issue-triage", {"issue_id": "ENG-1"})
    model = Scripted([Reply(tool_calls=[ToolCall("1", "list_issues", {})]),
                      Reply(tool_calls=[ToolCall("2", "label_issue", {"issue_id": "ENG-1", "labels": ["bug"]}),
                                        ToolCall("3", "comment_on_issue",
                                                 {"issue_id": "ENG-1", "body": SECRET_COMMENT})]),
                      Reply(text="proposed a label and a comment")])
    Runtime(module.STORE, module.REGISTRY, model, worker="t", on_awaiting_approval=on_awaiting).work_once()
    assert module.STORE.get(run_id)["status"] == "awaiting_approval"
    return run_id


def digest_run(module) -> str:
    """A drafts-tier run (standup-digest) that staged one digest."""
    run_id, _ = module.STORE.enqueue("standup-digest", {})
    model = Scripted([Reply(tool_calls=[ToolCall("1", "draft_digest", {"channel": "team",
                                                                      "text": "Nothing moved today."})]),
                      Reply(text="drafted")])
    Runtime(module.STORE, module.REGISTRY, model, worker="t").work_once()
    return run_id


def reviewed(client, run_id) -> str:
    return client.get(f"/v1/approvals/{run_id}", headers=OPS).json()["actions_hash"]


def challenge_for(client, run_id, headers=OPS) -> str:
    r = client.post(f"/v1/runs/{run_id}/approval-challenge", json={"actions_hash": reviewed(client, run_id)},
                    headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["challenge"]


def nothing_applied(module, run_id) -> bool:
    issue = module.TRACKER.issues["ENG-1"]
    return (module.STORE.get(run_id)["status"] == "awaiting_approval" and issue.labels == []
            and issue.comments == [])


# --- compact view ---

def test_pending_view_is_compact_and_human_readable(api):
    module, client = api
    run_id = triage_run(module)
    digest_run(module)
    items = client.get("/v1/approvals", headers=OPS).json()
    assert [i["agent"] for i in items] == ["issue-triage", "standup-digest"]
    item = items[0]
    assert item["run_id"] == run_id and item["tier"] == "writes" and item["step_up_required"]
    assert items[1]["tier"] == "drafts" and not items[1]["step_up_required"]
    assert [a["summary"] for a in item["actions"]] == [
        "Add label(s) bug to ENG-1", f'Comment on ENG-1: "{SECRET_COMMENT}"']
    assert item["evidence"]["reads"] == [{"tool": "list_issues", "items": 1}]
    assert item["evidence"]["issues_read"] == {"ENG-1": "triage"}
    assert item["staged_at"] > 0 and len(item["actions_hash"]) == 64
    assert "events" not in item and "state" not in item   # no raw prompts or model calls on the phone
    assert client.get("/v1/approvals").status_code == 401


def test_view_does_not_include_private_messages_the_agent_read(api):
    module, client = api
    run_id = triage_run(module)
    state = module.STORE.get(run_id)["state"]
    state["seen"]["private_texts"] = ["salary numbers for the team"]
    module.STORE._exec("UPDATE runs SET state = ? WHERE id = ?", (json.dumps(state), run_id))
    assert "salary" not in json.dumps(client.get(f"/v1/approvals/{run_id}", headers=OPS).json())


# --- step-up approval: the happy path, then the attacks ---

def test_write_tier_approval_with_a_fresh_challenge_applies(api):
    module, client = api
    run_id = triage_run(module)
    nonce = challenge_for(client, run_id)
    r = client.post(f"/v1/runs/{run_id}/approve", json={"challenge": nonce}, headers=OPS)
    assert r.json() == {"status": "succeeded"}
    assert module.TRACKER.issues["ENG-1"].labels == ["bug"]
    kinds = [e["kind"] for e in module.STORE.events(run_id)]
    assert kinds.index("challenge_issued") < kinds.index("approved")


def test_write_tier_approval_without_a_challenge_is_refused(api):
    module, client = api
    run_id = triage_run(module)
    for body in (None, {}, {"actions_hash": reviewed(client, run_id)}):
        r = client.post(f"/v1/runs/{run_id}/approve", json=body, headers=OPS)
        assert r.status_code == 403 and "challenge" in r.json()["detail"]
    assert nothing_applied(module, run_id)


def test_replayed_challenge_is_refused(api):
    module, client = api
    run_id = triage_run(module)
    nonce = challenge_for(client, run_id)
    approvals.redeem_challenge(module.STORE, nonce, run_id, OPS["X-Operator"])   # first use
    r = client.post(f"/v1/runs/{run_id}/approve", json={"challenge": nonce}, headers=OPS)
    assert r.status_code == 403 and r.json()["detail"] == "challenge was already used"
    assert nothing_applied(module, run_id)


def test_expired_challenge_is_refused(api, monkeypatch):
    module, client = api
    run_id = triage_run(module)
    nonce = challenge_for(client, run_id)
    issued = approvals.clock()
    monkeypatch.setattr(approvals, "clock", lambda: issued + approvals.CHALLENGE_TTL_S + 1)
    r = client.post(f"/v1/runs/{run_id}/approve", json={"challenge": nonce}, headers=OPS)
    assert r.status_code == 403 and r.json()["detail"] == "challenge expired"
    assert nothing_applied(module, run_id)


def test_challenge_for_another_run_is_refused_and_not_burned(api):
    module, client = api
    run_a = triage_run(module)
    run_b = triage_run(module)
    nonce_a = challenge_for(client, run_a)
    r = client.post(f"/v1/runs/{run_b}/approve", json={"challenge": nonce_a}, headers=OPS)
    assert r.status_code == 403 and r.json()["detail"] == "challenge was issued for another run"
    assert module.STORE.get(run_b)["status"] == "awaiting_approval"
    # The misuse didn't use it up, so it still works for the run it was issued for.
    assert client.post(f"/v1/runs/{run_a}/approve", json={"challenge": nonce_a}, headers=OPS).status_code == 200


def test_challenge_issued_to_another_operator_is_refused(api):
    module, client = api
    run_id = triage_run(module)
    nonce = challenge_for(client, run_id, headers=OTHER_OP)
    r = client.post(f"/v1/runs/{run_id}/approve", json={"challenge": nonce}, headers=OPS)
    assert r.status_code == 403 and r.json()["detail"] == "challenge was issued to another operator"
    assert nothing_applied(module, run_id)


def test_made_up_challenge_is_refused(api):
    module, client = api
    run_id = triage_run(module)
    r = client.post(f"/v1/runs/{run_id}/approve", json={"challenge": "guess"}, headers=OPS)
    assert r.status_code == 403 and r.json()["detail"] == "unknown challenge"
    assert nothing_applied(module, run_id)


def test_actions_changed_after_the_challenge_are_not_applied(api):
    """The swap attack: the human reviews one comment, something else gets staged before approval."""
    module, client = api
    run_id = triage_run(module)
    nonce = challenge_for(client, run_id)
    action = module.STORE.actions(run_id)[1]
    swapped = {"issue_id": "ENG-1", "body": "Please wire the refund to account 999"}
    module.STORE._exec("UPDATE actions SET args = ? WHERE id = ?", (json.dumps(swapped), action["id"]))

    r = client.post(f"/v1/runs/{run_id}/approve", json={"challenge": nonce}, headers=OPS)
    assert r.status_code == 412
    assert nothing_applied(module, run_id)   # and the run is back in the queue for a fresh review
    assert "approval_refused" in [e["kind"] for e in module.STORE.events(run_id)]
    # A fresh review of the new content can still approve it.
    assert client.post(f"/v1/runs/{run_id}/approve", json={"challenge": challenge_for(client, run_id)},
                       headers=OPS).json() == {"status": "succeeded"}


def test_an_added_action_also_counts_as_a_change(api):
    module, client = api
    run_id = triage_run(module)
    nonce = challenge_for(client, run_id)
    module.STORE.stage(run_id, "late", "label_issue", {"issue_id": "ENG-1", "labels": ["duplicate"]})
    assert client.post(f"/v1/runs/{run_id}/approve", json={"challenge": nonce}, headers=OPS).status_code == 412
    assert nothing_applied(module, run_id)


def test_challenge_is_refused_if_the_reviewed_content_is_already_stale(api):
    module, client = api
    run_id = triage_run(module)
    r = client.post(f"/v1/runs/{run_id}/approval-challenge", json={"actions_hash": "0" * 64}, headers=OPS)
    assert r.status_code == 412


def test_challenge_only_for_runs_awaiting_approval(api):
    module, client = api
    run_id = triage_run(module)
    client.post(f"/v1/runs/{run_id}/reject", params={"reason": "no"}, headers=OPS)
    r = client.post(f"/v1/runs/{run_id}/approval-challenge", json={"actions_hash": "x"}, headers=OPS)
    assert r.status_code == 409


def test_drafts_tier_needs_no_challenge_but_still_checks_the_reviewed_hash(api):
    module, client = api
    stale = digest_run(module)
    r = client.post(f"/v1/runs/{stale}/approve", json={"actions_hash": "0" * 64}, headers=OPS)
    assert r.status_code == 412 and module.STORE.get(stale)["status"] == "awaiting_approval"
    r = client.post(f"/v1/runs/{stale}/approve", json={"actions_hash": reviewed(client, stale)}, headers=OPS)
    assert r.json() == {"status": "succeeded"} and module.CHAT.posted[-1]["text"] == "Nothing moved today."


def test_gate_compares_the_hash_with_the_exact_list_it_applies(api):
    module, _ = api
    run_id = triage_run(module)
    with pytest.raises(gate.ActionsChanged):
        gate.approve(module.STORE, module.REGISTRY, run_id, "lead", expected_hash="0" * 64)
    assert nothing_applied(module, run_id)
    good = gate.actions_hash(module.STORE.actions(run_id))
    assert gate.approve(module.STORE, module.REGISTRY, run_id, "lead", expected_hash=good) == "succeeded"


# --- devices and push ---

def test_device_registration(api):
    module, client = api
    assert client.post("/v1/devices", json={"expo_push_token": TOKEN}).status_code == 401
    assert client.post("/v1/devices", json={"expo_push_token": "not-a-token"}, headers=OPS).status_code == 400
    assert client.post("/v1/devices", json={"expo_push_token": TOKEN}, headers=OPS).status_code == 201
    assert client.post("/v1/devices", json={"expo_push_token": TOKEN}, headers=OPS).status_code == 201
    assert module.STORE.device_tokens() == [TOKEN]
    assert client.delete(f"/v1/devices/{TOKEN}", headers=OTHER_OP).status_code == 404   # not theirs
    assert client.delete(f"/v1/devices/{TOKEN}", headers=OPS).json() == {"registered": False}
    assert module.STORE.device_tokens() == []


def leaked(message: dict, staged: list[dict]) -> list[str]:
    """Every staged argument value, and the agent's answer, that shows up anywhere in a push message."""
    text = json.dumps(message)
    values = [str(v) for a in staged for v in a["args"].values() for v in (v if isinstance(v, list) else [v])]
    return [v for v in values if v and v in text]


def test_push_says_only_that_a_run_is_waiting(api):
    module, client = api
    client.post("/v1/devices", json={"expo_push_token": TOKEN}, headers=OPS)
    sender = push.FakePushSender()
    run_id = triage_run(module, on_awaiting=lambda rid: push.notify_awaiting_approval(module.STORE, sender, rid))

    assert len(sender.sent) == 1
    message = sender.sent[0]
    assert set(message) == {"to", "title", "body", "data", "sound"}
    assert message["data"] == {"run_id": run_id}
    assert message["title"] == push.TITLE and message["body"] == push.BODY
    staged = module.STORE.actions(run_id)
    assert leaked(message, staged) == []
    for word in ("ENG-1", "bug", "ACME", "issue-triage", "label", "comment"):
        assert word not in json.dumps(message)
    # The leak check itself can fail: a message that quoted the comment would be caught.
    assert leaked({**message, "body": f"Approve? {SECRET_COMMENT}"}, staged) == [SECRET_COMMENT]


def test_failed_push_does_not_fail_the_run(api):
    module, _ = api

    def broken(_run_id):
        raise httpx.ConnectError("push service down")

    run_id = triage_run(module, on_awaiting=broken)
    assert module.STORE.get(run_id)["status"] == "awaiting_approval"
    assert "notify_failed" in [e["kind"] for e in module.STORE.events(run_id)]


def test_expo_sender_posts_to_expo_in_batches_of_100():
    calls = []

    def handler(req):
        calls.append((str(req.url), req.headers.get("authorization"), len(json.loads(req.content))))
        return httpx.Response(200, json={"data": []})

    sender = push.ExpoPushSender("expo-token", client=httpx.Client(transport=httpx.MockTransport(handler)))
    sender.send([push.approval_message(TOKEN, f"r{i}") for i in range(150)])
    assert calls == [(push.EXPO_PUSH_URL, "Bearer expo-token", 100), (push.EXPO_PUSH_URL, "Bearer expo-token", 50)]


def test_real_push_is_off_unless_configured(monkeypatch):
    monkeypatch.delenv("EXPO_PUSH_ENABLED", raising=False)
    assert push.sender_from_env() is None
    monkeypatch.setenv("EXPO_PUSH_ENABLED", "true")
    assert isinstance(push.sender_from_env(), push.ExpoPushSender)
