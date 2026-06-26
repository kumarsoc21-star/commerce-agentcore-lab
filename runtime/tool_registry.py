"""Bedrock Converse tool specs; dispatch routes through AgentCore Gateway."""

from __future__ import annotations

from gateway_client import invoke_tool

TOOL_CONFIG = {
    'tools': [
        {
            'toolSpec': {
                'name': 'find_products',
                'description': 'Search the Devscraft gift catalog by department, price, stock, and keywords.',
                'inputSchema': {
                    'json': {
                        'type': 'object',
                        'properties': {
                            'dept_label': {'type': 'string'},
                            'min_price': {'type': 'number'},
                            'max_price': {'type': 'number'},
                            'in_stock_only': {'type': 'boolean'},
                            'keywords': {'type': 'string'},
                            'limit': {'type': 'integer'},
                        },
                    }
                },
            }
        },
        {
            'toolSpec': {
                'name': 'lookup_policies',
                'description': 'Retrieve Devscraft store policy excerpts with citations.',
                'inputSchema': {
                    'json': {
                        'type': 'object',
                        'properties': {'question': {'type': 'string'}},
                        'required': ['question'],
                    }
                },
            }
        },
        {
            'toolSpec': {
                'name': 'read_cart',
                'description': 'Read the shopper cart lines and totals.',
                'inputSchema': {'json': {'type': 'object', 'properties': {}}},
            }
        },
        {
            'toolSpec': {
                'name': 'place_in_cart',
                'description': 'Add an item to the cart after explicit shopper confirmation.',
                'inputSchema': {
                    'json': {
                        'type': 'object',
                        'properties': {
                            'itemSku': {'type': 'string'},
                            'cartQty': {'type': 'integer'},
                        },
                        'required': ['itemSku'],
                    }
                },
            }
        },
        {
            'toolSpec': {
                'name': 'remove_from_cart',
                'description': 'Remove one cart line by itemSku after confirmation.',
                'inputSchema': {
                    'json': {
                        'type': 'object',
                        'properties': {'itemSku': {'type': 'string'}},
                        'required': ['itemSku'],
                    }
                },
            }
        },
        {
            'toolSpec': {
                'name': 'clear_cart',
                'description': 'Clear all cart lines after confirmation.',
                'inputSchema': {'json': {'type': 'object', 'properties': {}}},
            }
        },
        {
            'toolSpec': {
                'name': 'open_support_case',
                'description': 'Open a support ticket for the shopper.',
                'inputSchema': {
                    'json': {
                        'type': 'object',
                        'properties': {
                            'case_title': {'type': 'string'},
                            'case_body': {'type': 'string'},
                            'linked_order_ref': {'type': 'string'},
                        },
                        'required': ['case_title', 'case_body'],
                    }
                },
            }
        },
    ]
}

WRITE_TOOLS = {'place_in_cart', 'remove_from_cart', 'clear_cart', 'open_support_case'}


def dispatch(name: str, tool_input: dict, shopper_ref: str) -> dict:
    payload = dict(tool_input or {})
    if name != 'lookup_policies':
        payload.setdefault('shopperRef', shopper_ref)
    return invoke_tool(name, payload)
