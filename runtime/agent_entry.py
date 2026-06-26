"""AgentCore Runtime entrypoint for Devscraft commerce assistant."""

from __future__ import annotations

from bedrock_agentcore import BedrockAgentCoreApp

from agent_loop import run_agent_turn

app = BedrockAgentCoreApp()


@app.entrypoint
def handler(payload, context):
    prompt = (payload or {}).get('prompt') or (payload or {}).get('utterance') or ''
    shopper_ref = (payload or {}).get('shopperRef') or 'demo-shopper'
    session_id = (payload or {}).get('sessionId') or getattr(context, 'session_id', None) or 'runtime-session'
    confirm_writes = bool((payload or {}).get('confirmWrites'))
    transcript = (payload or {}).get('transcript')

    if not prompt.strip():
        return {'reply': 'Please send a prompt or utterance.', 'listings': [], 'sources': [], 'toolTrace': []}

    return run_agent_turn(
        prompt.strip(),
        shopper_ref=shopper_ref,
        session_id=session_id,
        confirm_writes=confirm_writes,
        transcript=transcript,
    )


if __name__ == '__main__':
    app.run()
