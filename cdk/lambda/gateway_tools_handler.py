"""AgentCore Gateway MCP Lambda target for Devscraft commerce tools."""

from __future__ import annotations

import json

from dynamo_store import (
    clear_cart,
    find_products,
    open_support_case,
    place_in_cart,
    read_cart,
    remove_from_cart,
)
from policy_retrieval import lookup_policies


def _shopper_ref(event: dict) -> str:
    return event.get('shopperRef') or 'demo-shopper'


def _dispatch(tool_name: str, event: dict) -> dict:
    shopper_ref = _shopper_ref(event)

    if tool_name == 'find_products':
        return find_products(
            dept_label=event.get('dept_label'),
            min_price=event.get('min_price'),
            max_price=event.get('max_price'),
            in_stock_only=event.get('in_stock_only', True),
            keywords=event.get('keywords'),
            limit=int(event.get('limit', 5)),
        )
    if tool_name == 'read_cart':
        return read_cart(shopper_ref)
    if tool_name == 'place_in_cart':
        item_sku = event.get('itemSku')
        if not item_sku:
            return {'outcome': 'error', 'detail': 'itemSku is required'}
        return place_in_cart(shopper_ref, item_sku, int(event.get('cartQty', 1)))
    if tool_name == 'remove_from_cart':
        item_sku = event.get('itemSku')
        if not item_sku:
            return {'outcome': 'error', 'detail': 'itemSku is required'}
        return remove_from_cart(shopper_ref, item_sku)
    if tool_name == 'clear_cart':
        return clear_cart(shopper_ref)
    if tool_name == 'open_support_case':
        title = event.get('case_title')
        detail = event.get('case_body')
        if not title or not detail:
            return {'outcome': 'error', 'detail': 'case_title and case_body are required'}
        return open_support_case(
            shopper_ref,
            title,
            detail,
            linked_order_ref=event.get('linked_order_ref'),
        )
    if tool_name == 'lookup_policies':
        question = event.get('question')
        if not question:
            return {'outcome': 'error', 'detail': 'question is required'}
        return lookup_policies(question)

    return {'outcome': 'error', 'detail': f'Unknown tool {tool_name}'}


def _normalize_tool_name(tool_name: str) -> str:
    if not tool_name:
        return tool_name
    for sep in ('___', '__'):
        if sep in tool_name:
            return tool_name.rsplit(sep, 1)[-1]
    return tool_name


def lambda_handler(event, context):
    custom = getattr(context, 'client_context', None)
    tool_name = ''
    if custom and getattr(custom, 'custom', None):
        tool_name = custom.custom.get('bedrockAgentCoreToolName', '')

    if not tool_name and isinstance(event, dict):
        tool_name = event.get('toolName', '')

    tool_name = _normalize_tool_name(tool_name)

    if isinstance(event, str):
        try:
            event = json.loads(event)
        except json.JSONDecodeError:
            event = {'raw': event}

    try:
        result = _dispatch(tool_name, event or {})
        body = json.dumps(result, default=str)
        return {'statusCode': 200, 'body': body}
    except Exception as exc:  # noqa: BLE001
        return {'statusCode': 500, 'body': json.dumps({'outcome': 'error', 'detail': str(exc)})}
