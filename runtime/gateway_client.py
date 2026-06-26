"""Call AgentCore Gateway MCP tools with Cognito client-credentials token."""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

_token_cache: dict[str, str] = {}


def _token_url() -> str:
    return os.environ['COGNITO_TOKEN_URL']


def _gateway_tool_name(short_name: str) -> str:
    prefix = os.environ.get('GATEWAY_TARGET_PREFIX', 'DevscraftCommerceTools___')
    if short_name.startswith(prefix):
        return short_name
    return f'{prefix}{short_name}'


def _get_access_token() -> str:
    cached = _token_cache.get('access_token')
    if cached:
        return cached

    client_id = os.environ['GATEWAY_CLIENT_ID']
    client_secret = os.environ['GATEWAY_CLIENT_SECRET']
    params: dict[str, str] = {'grant_type': 'client_credentials'}
    scope = os.environ.get('COGNITO_SCOPE', '').strip()
    if scope:
        params['scope'] = scope
    body = urllib.parse.urlencode(params).encode()
    auth = urllib.request.Request(
        _token_url(),
        data=body,
        method='POST',
        headers={
            'Content-Type': 'application/x-www-form-urlencoded',
            'Authorization': 'Basic '
            + __import__('base64').b64encode(f'{client_id}:{client_secret}'.encode()).decode(),
        },
    )
    with urllib.request.urlopen(auth, timeout=15) as resp:
        payload = json.loads(resp.read().decode())
    token = payload['access_token']
    _token_cache['access_token'] = token
    return token


def _unwrap_gateway_payload(text: str) -> dict:
    parsed = json.loads(text)
    if isinstance(parsed, dict) and 'body' in parsed:
        body = parsed['body']
        if isinstance(body, str):
            return json.loads(body)
        if isinstance(body, dict):
            return body
    return parsed if isinstance(parsed, dict) else {'outcome': 'ok', 'raw': parsed}


def invoke_tool(tool_name: str, arguments: dict[str, Any]) -> dict:
    gateway_url = os.environ['GATEWAY_URL'].rstrip('/')
    token = _get_access_token()
    rpc = {
        'jsonrpc': '2.0',
        'id': 1,
        'method': 'tools/call',
        'params': {'name': _gateway_tool_name(tool_name), 'arguments': arguments},
    }
    req = urllib.request.Request(
        gateway_url,
        data=json.dumps(rpc).encode(),
        method='POST',
        headers={
            'Content-Type': 'application/json',
            'Authorization': f'Bearer {token}',
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            payload = json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode('utf-8', errors='replace')
        return {'outcome': 'error', 'detail': f'Gateway HTTP {exc.code}: {detail[:500]}'}

    if payload.get('error'):
        return {'outcome': 'error', 'detail': str(payload['error'])}

    result = payload.get('result') or {}
    content = result.get('content') or []
    for block in content:
        text = block.get('text')
        if text:
            try:
                return _unwrap_gateway_payload(text)
            except json.JSONDecodeError:
                return {'outcome': 'ok', 'raw': text}
    return {'outcome': 'ok', 'raw': result}
