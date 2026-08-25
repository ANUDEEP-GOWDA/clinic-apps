'use client';

import { useEffect, useRef, useState } from 'react';

type Message = { role: 'user' | 'assistant'; content: string };

const GREETING: Message = {
  role: 'assistant',
  content: "Hi! I can answer questions about the clinic or help you book an appointment. What can I help with?",
};

export default function ChatWidget({ clinicSlug }: { clinicSlug: string }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([GREETING]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, open]);

  async function send() {
    const text = input.trim();
    if (!text || sending) return;

    const next = [...messages, { role: 'user' as const, content: text }];
    setMessages(next);
    setInput('');
    setSending(true);
    setError(null);

    try {
      const res = await fetch(`/api/public/chatbot?clinic=${encodeURIComponent(clinicSlug)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: next }),
      });

      if (res.status === 503) {
        setUnavailable(true);
        setSending(false);
        return;
      }
      if (res.status === 429) {
        setError("You're sending messages a bit fast — give it a moment and try again.");
        setSending(false);
        return;
      }
      if (!res.ok) {
        setError('Something went wrong. Please try again, or call the clinic directly.');
        setSending(false);
        return;
      }

      const data = (await res.json()) as { reply: string };
      setMessages((prev) => [...prev, { role: 'assistant', content: data.reply }]);
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setSending(false);
    }
  }

  if (unavailable) return null; // no key configured — fail silently, no broken UI for visitors

  return (
    <div className="fixed bottom-5 right-5 z-50">
      {open ? (
        <div className="w-[92vw] max-w-sm h-[70vh] max-h-[560px] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
          <div
            className="px-4 py-3 flex items-center justify-between text-white"
            style={{ backgroundColor: 'var(--color-primary, #0f172a)' }}
          >
            <span className="font-medium text-sm">Chat with us</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close chat"
              className="text-white/80 hover:text-white text-lg leading-none"
            >
              ×
            </button>
          </div>

          <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-3 space-y-2 bg-slate-50">
            {messages.map((m, i) => (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[85%] rounded-xl px-3 py-2 text-sm whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'text-white rounded-br-sm'
                      : 'bg-white border border-slate-200 text-slate-800 rounded-bl-sm'
                  }`}
                  style={m.role === 'user' ? { backgroundColor: 'var(--color-primary, #0f172a)' } : undefined}
                >
                  {m.content}
                </div>
              </div>
            ))}
            {sending ? (
              <div className="flex justify-start">
                <div className="bg-white border border-slate-200 rounded-xl rounded-bl-sm px-3 py-2 text-sm text-slate-400">
                  Typing…
                </div>
              </div>
            ) : null}
            {error ? <p className="text-xs text-red-600 px-1">{error}</p> : null}
          </div>

          <div className="border-t border-slate-200 p-2 flex gap-2 bg-white">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Type a message…"
              disabled={sending}
              className="flex-1 min-w-0 rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300"
            />
            <button
              type="button"
              onClick={send}
              disabled={sending || !input.trim()}
              className="rounded-lg px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
              style={{ backgroundColor: 'var(--color-primary, #0f172a)' }}
            >
              Send
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open chat"
          className="rounded-full w-14 h-14 shadow-xl text-white flex items-center justify-center text-2xl hover:scale-105 transition"
          style={{ backgroundColor: 'var(--color-primary, #0f172a)' }}
        >
          💬
        </button>
      )}
    </div>
  );
}
