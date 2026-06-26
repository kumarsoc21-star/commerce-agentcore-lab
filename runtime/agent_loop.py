"""AgentCore Runtime agent loop - Converse + Gateway tools + Memory events."""

from __future__ import annotations

from bedrock_client import GEN_MODEL_ID, runtime
from memory_client import memory_hint, record_event
from tool_registry import TOOL_CONFIG, WRITE_TOOLS, dispatch

SYSTEM_PROMPT = (
    'You are Converse Commerce, a friendly gift-store assistant for Devscraft. '
    'Use Gateway tools for catalog search, cart changes, support tickets, and policy lookup. '
    'When the shopper wants products, call find_products with dept_label for the category '
    '(Apple, Samsung, Ebooks, Gift Cards, Accessories, Smart Home) plus any price limit. '
    'For policy questions, call lookup_policies and answer only from returned excerpts. '
    'Before place_in_cart, remove_from_cart, clear_cart, or open_support_case, call the tool once; '
    'if the result is confirmation_required, ask the shopper to confirm in plain language (yes or confirm). '
    'Never mention confirmWrites, API parameters, or other internal implementation details to the shopper. '
    'When removing cart items, call read_cart first to resolve itemSku. '
    'The shopperRef is injected into tool calls automatically. Keep replies concise.'
)


def _text_of(message: dict) -> str:
    return ''.join(block['text'] for block in message['content'] if 'text' in block)


def _extract_listings(tool_trace: list) -> list:
    for step in reversed(tool_trace):
        result = step.get('result')
        if step.get('name') == 'find_products' and isinstance(result, list):
            return result
    return []


def _extract_sources(tool_trace: list) -> list:
    for step in reversed(tool_trace):
        result = step.get('result')
        if step.get('name') != 'lookup_policies' or not isinstance(result, dict):
            continue
        if result.get('outcome') != 'ok':
            continue
        sources = []
        for excerpt in result.get('excerpts') or []:
            sources.append(
                {
                    'docRef': excerpt.get('docRef', 'policy'),
                    'sectionLabel': excerpt.get('sectionLabel', 'policy'),
                    'excerpt': (excerpt.get('bodyText') or '')[:500],
                }
            )
        return sources
    return []


def _tool_result_outcome(messages: list, assistant_idx: int, tool_use_id: str) -> dict | None:
    for msg in messages[assistant_idx + 1 :]:
        if msg.get('role') != 'user':
            break
        for block in msg.get('content', []):
            tool_result = block.get('toolResult')
            if not tool_result or tool_result.get('toolUseId') != tool_use_id:
                continue
            for part in tool_result.get('content', []):
                payload = part.get('json') or {}
                result = payload.get('result')
                if isinstance(result, dict):
                    return result
    return None


def _find_pending_writes(messages: list) -> list[dict]:
    pending = []
    for idx, msg in enumerate(messages):
        if msg.get('role') != 'assistant':
            continue
        for block in msg.get('content', []):
            tool_use = block.get('toolUse')
            if not tool_use:
                continue
            name = tool_use['name']
            if name not in WRITE_TOOLS:
                continue
            outcome = _tool_result_outcome(messages, idx, tool_use['toolUseId'])
            if isinstance(outcome, dict) and outcome.get('outcome') == 'confirmation_required':
                pending.append(
                    {
                        'name': name,
                        'input': dict(tool_use.get('input') or {}),
                        'tool_use_id': tool_use['toolUseId'],
                    }
                )
    return pending


def _patch_tool_result(messages: list, tool_use_id: str, result: dict) -> None:
    for msg in messages:
        if msg.get('role') != 'user':
            continue
        for block in msg.get('content', []):
            tool_result = block.get('toolResult')
            if tool_result and tool_result.get('toolUseId') == tool_use_id:
                tool_result['content'] = [{'json': {'result': result}}]
                return


def _apply_confirmed_writes(messages: list, shopper_ref: str, tool_trace: list) -> list[dict]:
    executed = []
    for pending in _find_pending_writes(messages):
        result = dispatch(pending['name'], pending['input'], shopper_ref)
        _patch_tool_result(messages, pending['tool_use_id'], result)
        entry = {
            'name': pending['name'],
            'input': pending['input'],
            'phase': 'executed',
            'result': result,
        }
        tool_trace.append(entry)
        executed.append(entry)
    return executed


def run_agent_turn(
    utterance: str,
    shopper_ref: str = 'demo-shopper',
    session_id: str = 'runtime-session',
    confirm_writes: bool = False,
    transcript=None,
    max_turns: int = 6,
) -> dict:
    messages = list(transcript or [])
    tool_trace: list = []

    if confirm_writes:
        _apply_confirmed_writes(messages, shopper_ref, tool_trace)

    record_event(session_id, shopper_ref, 'user', utterance)
    messages.append({'role': 'user', 'content': [{'text': utterance}]})

    for _ in range(max_turns):
        resp = runtime.converse(
            modelId=GEN_MODEL_ID,
            system=[{'text': SYSTEM_PROMPT}],
            messages=messages,
            toolConfig=TOOL_CONFIG,
            inferenceConfig={'maxTokens': 800, 'temperature': 0.3},
        )
        assistant_msg = resp['output']['message']
        messages.append(assistant_msg)

        if resp['stopReason'] != 'tool_use':
            reply = _text_of(assistant_msg)
            record_event(session_id, shopper_ref, 'assistant', reply)
            return {
                'reply': reply,
                'listings': _extract_listings(tool_trace),
                'sources': _extract_sources(tool_trace),
                'toolTrace': tool_trace,
                'transcript': messages,
                'memoryHint': memory_hint(session_id, shopper_ref),
            }

        tool_result_blocks = []
        for block in assistant_msg['content']:
            if 'toolUse' not in block:
                continue
            tu = block['toolUse']
            name, tool_input = tu['name'], dict(tu.get('input') or {})

            if name in WRITE_TOOLS and not confirm_writes:
                result = {
                    'outcome': 'confirmation_required',
                    'action': name,
                    'details': tool_input,
                    'shopperMessage': 'Ask the shopper to reply yes or confirm to proceed. Do not mention internal API fields.',
                }
                tool_trace.append({'name': name, 'input': tool_input, 'phase': 'awaiting_confirmation'})
            else:
                result = dispatch(name, tool_input, shopper_ref)
                tool_trace.append({'name': name, 'input': tool_input, 'phase': 'executed', 'result': result})

            tool_result_blocks.append(
                {'toolResult': {'toolUseId': tu['toolUseId'], 'content': [{'json': {'result': result}}]}}
            )
        messages.append({'role': 'user', 'content': tool_result_blocks})

    reply = '(stopped: too many tool turns)'
    return {
        'reply': reply,
        'listings': _extract_listings(tool_trace),
        'sources': _extract_sources(tool_trace),
        'toolTrace': tool_trace,
        'transcript': messages,
        'memoryHint': memory_hint(session_id, shopper_ref),
    }
