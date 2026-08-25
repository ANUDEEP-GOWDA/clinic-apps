import { NextRequest, NextResponse } from 'next/server';
import { resolveClinicForPublicRequest } from '@/lib/tenant';
import { check, clientKey } from '@/lib/rate-limit';
import { env } from '@/lib/env';
import { log } from '@/lib/log';
import { TOOL_DEFINITIONS, runTool } from '@/lib/chatbot/tools';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ChatMessage = { role: 'user' | 'assistant'; content: string };

const SYSTEM_PROMPT = `You are the booking assistant embedded on a medical clinic's public website.

Rules:
- Only answer using information returned by your tools. Never invent clinic hours, doctor names, prices, or appointment availability.
- To book an appointment you MUST have: a doctor, a specific date+time slot the patient picked from real available slots, the patient's full name, and the patient's phone number — all stated explicitly by the patient in this conversation. Never guess or auto-fill any of these.
- If the patient asks something unrelated to this clinic (medical advice, other topics), politely redirect them to book an appointment or contact the clinic directly. You are not a medical professional and must not diagnose or give medical advice.
- Keep responses short and conversational — this is a chat widget, not an essay.
- If booking fails (e.g. slot_taken), tell the patient plainly and offer to check other times.`;

// Small, fixed cap — this is a widget conversation, not an open-ended chat.
// Keeps both latency and cost bounded per turn.
const MAX_TOOL_ROUNDS = 4;

export async function POST(req: NextRequest) {
  if (!check(clientKey(req, 'chatbot'), { capacity: 20, refillPerMinute: 10 })) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }

  if (!env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'chatbot_not_configured' }, { status: 503 });
  }

  const clinic = await resolveClinicForPublicRequest(req);
  if (!clinic) return NextResponse.json({ error: 'clinic_not_found' }, { status: 404 });

  let body: { messages?: ChatMessage[] };
  try {
    body = (await req.json()) as { messages?: ChatMessage[] };
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  const incoming = Array.isArray(body.messages) ? body.messages : [];
  if (incoming.length === 0) {
    return NextResponse.json({ error: 'missing_messages' }, { status: 400 });
  }
  // Cap conversation length sent per request — the widget resends full
  // history each turn (see ChatWidget.tsx), so bound it defensively.
  const trimmed = incoming.slice(-20).map((m) => ({
    role: m.role,
    content: String(m.content ?? '').slice(0, 4000),
  }));

  const anthropicMessages: Array<{ role: 'user' | 'assistant'; content: unknown }> = trimmed.map(
    (m) => ({ role: m.role, content: m.content })
  );

  try {
    let finalText = '';
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-sonnet-4-6',
          max_tokens: 1024,
          system: SYSTEM_PROMPT,
          messages: anthropicMessages,
          tools: TOOL_DEFINITIONS,
        }),
      });

      if (!res.ok) {
        log.error('chatbot.api_error', { status: res.status, clinicId: clinic.id });
        return NextResponse.json({ error: 'chatbot_upstream_error' }, { status: 502 });
      }

      const data = await res.json();
      const content: Array<Record<string, unknown>> = data.content ?? [];

      const toolUses = content.filter((b) => b.type === 'tool_use');
      const textBlocks = content.filter((b) => b.type === 'text');
      finalText = textBlocks.map((b) => b.text as string).join('\n');

      if (toolUses.length === 0 || data.stop_reason !== 'tool_use') {
        // Model is done — no more tools to run this turn.
        break;
      }

      // Record the assistant turn (including tool_use blocks) then run
      // every requested tool and feed results back for the next round.
      anthropicMessages.push({ role: 'assistant', content });

      const toolResults = await Promise.all(
        toolUses.map(async (tu) => {
          const result = await runTool(
            tu.name as string,
            (tu.input as Record<string, unknown>) ?? {},
            { clinicId: clinic.id }
          );
          return {
            type: 'tool_result',
            tool_use_id: tu.id as string,
            content: JSON.stringify(result),
          };
        })
      );

      anthropicMessages.push({ role: 'user', content: toolResults });
    }

    return NextResponse.json({ reply: finalText || "Sorry, I couldn't process that — could you rephrase?" });
  } catch (e) {
    log.error('chatbot.exception', { err: String(e), clinicId: clinic.id });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
