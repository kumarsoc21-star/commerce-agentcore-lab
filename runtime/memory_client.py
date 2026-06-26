"""Best-effort short-term memory events for AgentCore Memory."""

from __future__ import annotations

import json
import os
from typing import Any

import boto3

_control = boto3.client('bedrock-agentcore-control')
_memory_id = os.environ.get('MEMORY_ID', '').strip()


def record_event(session_id: str, shopper_ref: str, role: str, text: str) -> str | None:
    if not _memory_id:
        return None
    try:
        resp = _control.create_event(
            memoryId=_memory_id,
            actorId=shopper_ref,
            sessionId=session_id,
            eventTimestamp=__import__('datetime').datetime.utcnow(),
            payload=json.dumps({'role': role, 'text': text[:4000]}),
            metadata={'shopperRef': shopper_ref, 'sessionId': session_id},
        )
        return resp.get('eventId')
    except Exception:
        return None


def memory_hint(session_id: str, shopper_ref: str) -> dict[str, Any] | None:
    if not _memory_id:
        return None
    try:
        resp = _control.list_events(
            memoryId=_memory_id,
            actorId=shopper_ref,
            sessionId=session_id,
            maxResults=5,
        )
        events = resp.get('events') or []
        return {'eventCount': len(events), 'memoryId': _memory_id}
    except Exception:
        return None
