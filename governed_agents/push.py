"""Push notifications to operators' phones when a run starts waiting for approval.

A notification can show on a locked screen, so the message carries only a run id
and a generic title. `approval_message` takes nothing but a token and a run id, so
it has no way to include staged content; the app fetches the details after the
operator signs in and unlocks.

Sending goes through the `PushSender` interface. Tests use `FakePushSender`.
`ExpoPushSender` posts to Expo's push service and is used only when
EXPO_PUSH_ENABLED=true (see `sender_from_env`).
"""
from __future__ import annotations

import os
import re
from typing import Any, Protocol

import httpx

from .store import Store

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
TOKEN_FORMAT = re.compile(r"^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$")
TITLE = "Approval needed"
BODY = "An agent run is waiting for your review."


class PushSender(Protocol):
    def send(self, messages: list[dict[str, Any]]) -> None: ...


class FakePushSender:
    """Records messages instead of sending them."""

    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []

    def send(self, messages: list[dict[str, Any]]) -> None:
        self.sent.extend(messages)


class ExpoPushSender:
    def __init__(self, access_token: str = "", client: httpx.Client | None = None):
        self.access_token = access_token
        self.client = client or httpx.Client(timeout=10)

    def send(self, messages: list[dict[str, Any]]) -> None:
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        if self.access_token:   # Expo's optional "enhanced security for push" token
            headers["Authorization"] = f"Bearer {self.access_token}"
        for i in range(0, len(messages), 100):   # Expo accepts at most 100 messages per request
            self.client.post(EXPO_PUSH_URL, json=messages[i:i + 100], headers=headers).raise_for_status()


def sender_from_env() -> PushSender | None:
    if os.environ.get("EXPO_PUSH_ENABLED", "").lower() != "true":
        return None
    return ExpoPushSender(os.environ.get("EXPO_ACCESS_TOKEN", ""))


def is_valid_token(token: str) -> bool:
    return bool(TOKEN_FORMAT.match(token))


def approval_message(token: str, run_id: str) -> dict[str, Any]:
    return {"to": token, "title": TITLE, "body": BODY, "data": {"run_id": run_id}, "sound": "default"}


def notify_awaiting_approval(store: Store, sender: PushSender, run_id: str) -> int:
    """Send one generic message per registered device. Returns how many were sent."""
    tokens = store.device_tokens()
    if tokens:
        sender.send([approval_message(t, run_id) for t in tokens])
    store.log(run_id, "notified", {"devices": len(tokens)})
    return len(tokens)
