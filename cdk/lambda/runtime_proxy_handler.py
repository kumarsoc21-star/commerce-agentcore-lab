"""HTTP API proxy - InvokeAgentRuntime for /chat; direct cart routes."""

from __future__ import annotations

import json
import os
import uuid

import boto3

from dynamo_store import clear_cart, place_in_cart, read_cart, remove_from_cart

_agentcore = boto3.client('bedrock-agentcore')


def _json(body, status=200):
    return {
        'statusCode': status,
        'headers': {'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*'},
        'body': json.dumps(body, default=str),
    }


def _path_parts(event):
    raw = event.get('rawPath') or event.get('path') or ''
    return [p for p in raw.split('/') if p]


def _body(event):
    body = event.get('body') or '{}'
    if event.get('isBase64Encoded'):
        import base64

        body = base64.b64decode(body).decode()
    return json.loads(body) if body else {}


def _read_runtime_response(response) -> dict:
    content_type = response.get('contentType', '')
    raw = response.get('response')

    if raw is None:
        return {'reply': '(no response)', 'listings': [], 'sources': [], 'toolTrace': []}

    if hasattr(raw, 'read'):
        text = raw.read().decode('utf-8', errors='replace')
    elif isinstance(raw, (bytes, bytearray)):
        text = raw.decode('utf-8', errors='replace')
    elif isinstance(raw, list):
        text = ''.join(chunk.decode('utf-8', errors='replace') for chunk in raw)
    else:
        text = str(raw)

    if 'text/event-stream' in content_type:
        lines = []
        for line in text.splitlines():
            if line.startswith('data: '):
                lines.append(line[6:])
        text = '\n'.join(lines)

    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return {'reply': text.strip() or '(empty)', 'listings': [], 'sources': [], 'toolTrace': []}


def _invoke_runtime(
    utterance: str,
    session_id: str,
    shopper_ref: str,
    confirm_writes: bool = False,
    transcript=None,
) -> dict:
    runtime_arn = os.environ['RUNTIME_ARN']
    payload = {
        'prompt': utterance,
        'shopperRef': shopper_ref,
        'sessionId': session_id,
        'confirmWrites': confirm_writes,
    }
    if transcript is not None:
        payload['transcript'] = transcript

    response = _agentcore.invoke_agent_runtime(
        agentRuntimeArn=runtime_arn,
        runtimeSessionId=session_id,
        payload=json.dumps(payload).encode(),
        qualifier=os.environ.get('RUNTIME_QUALIFIER', 'DEFAULT'),
    )
    return _read_runtime_response(response)


def lambda_handler(event, context):
    parts = _path_parts(event)
    method = event.get('requestContext', {}).get('http', {}).get('method') or event.get('httpMethod', 'GET')

    if method == 'GET' and parts == ['health']:
        return _json(
            {
                'status': 'ok',
                'engine': 'bedrock-agentcore',
                'runtimeArn': os.environ.get('RUNTIME_ARN'),
                'memoryId': os.environ.get('MEMORY_ID'),
                'gatewayId': os.environ.get('GATEWAY_ID'),
                'knowledgeBaseId': os.environ.get('KNOWLEDGE_BASE_ID'),
                'policyKb': 'ready' if os.environ.get('KNOWLEDGE_BASE_ID') else 'pending',
            }
        )

    if method == 'GET' and parts == ['cart']:
        query = event.get('queryStringParameters') or {}
        shopper_ref = query.get('shopperRef') or 'demo-shopper'
        return _json(read_cart(shopper_ref))

    if method == 'POST' and parts == ['cart', 'place']:
        payload = _body(event)
        item_sku = payload.get('itemSku')
        if not item_sku:
            return _json({'error': 'itemSku is required'}, 400)
        shopper_ref = payload.get('shopperRef') or 'demo-shopper'
        cart_qty = int(payload.get('cartQty', payload.get('qtyHeld', 1)))
        result = place_in_cart(shopper_ref, item_sku, cart_qty)
        if result.get('outcome') == 'error':
            return _json({'error': result['detail']}, 404)
        return _json(read_cart(shopper_ref))

    if method == 'POST' and parts == ['cart', 'remove']:
        payload = _body(event)
        item_sku = payload.get('itemSku')
        if not item_sku:
            return _json({'error': 'itemSku is required'}, 400)
        shopper_ref = payload.get('shopperRef') or 'demo-shopper'
        result = remove_from_cart(shopper_ref, item_sku)
        if result.get('outcome') == 'error':
            return _json({'error': result['detail']}, 404)
        return _json(read_cart(shopper_ref))

    if method == 'POST' and parts == ['cart', 'clear']:
        payload = _body(event)
        shopper_ref = payload.get('shopperRef') or 'demo-shopper'
        clear_cart(shopper_ref)
        return _json(read_cart(shopper_ref))

    if method == 'POST' and parts == ['chat']:
        payload = _body(event)
        utterance = payload.get('utterance')
        if not utterance:
            return _json({'error': 'utterance is required'}, 400)

        shopper_ref = payload.get('shopperRef') or 'demo-shopper'
        session_id = payload.get('sessionId') or str(uuid.uuid4())
        confirm_writes = bool(payload.get('confirmWrites', False))
        transcript = payload.get('transcript')

        try:
            agent_result = _invoke_runtime(
                utterance,
                session_id,
                shopper_ref,
                confirm_writes=confirm_writes,
                transcript=transcript,
            )
        except Exception as exc:  # noqa: BLE001
            return _json({'error': str(exc)}, 502)

        cart = read_cart(shopper_ref)
        return _json(
            {
                'reply': agent_result.get('reply', ''),
                'sessionId': session_id,
                'listings': agent_result.get('listings', []),
                'sources': agent_result.get('sources', []),
                'cart': cart,
                'toolTrace': agent_result.get('toolTrace', []),
                'transcript': agent_result.get('transcript'),
                'memoryHint': agent_result.get('memoryHint'),
            }
        )

    return _json({'error': 'Not found', 'path': parts}, 404)
