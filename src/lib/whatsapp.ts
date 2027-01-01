/**
 * Meta WhatsApp Cloud API client.
 *
 * All sends go through here. Each send writes a WhatsappMessage row scoped
 * to the clinic. If WHATSAPP env vars are missing, sends short-circuit with
 * `whatsapp_not_configured` — the route layer treats this as "best-effort,
 * keep going" rather than failing the whole transaction.
 *
 * Templates required (register in Meta Business Manager):
 *   appointment_confirm_request    params: [patient_name, doctor_name, slot_label, publicId]
 *                                  (with Quick Reply button → payload "CONFIRM_CARD_<publicId>")
 *   appointment_reminder_1d        params: [patient_name, doctor_name, slot_label]
 *   appointment_reminder_12h       params: [patient_name, doctor_name, slot_label]
 *   appointment_reminder_4h        params: [patient_name, doctor_name, slot_label]
 *   payment_request                params: [patient_name, amount_str, doctor_name, payment_link]
 *   payment_receipt                params: [patient_name, amount_str, bill_number]
 */
import { prisma } from './db';
import { env } from './env';
import { log } from './log';
import { normalizePhone } from './phone';
import { decryptSecret } from './credential-cipher';

type SendResult = { ok: true; waMessageId?: string } | { ok: false; error: string };

export async function getWhatsappCredentials(clinicId: number): Promise<{
  phoneNumberId: string;
  accessToken: string;
  verifyToken: string | null;
} | null> {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: {
      whatsappPhoneNumberId: true,
      whatsappAccessToken: true,
      whatsappVerifyToken: true,
    },
  });
  const phoneNumberId = clinic?.whatsappPhoneNumberId || env.META_WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = decryptSecret(clinic?.whatsappAccessToken ?? null) || env.META_WHATSAPP_TOKEN;
  if (!phoneNumberId || !accessToken) return null;
  return {
    phoneNumberId,
    accessToken,
    verifyToken: decryptSecret(clinic?.whatsappVerifyToken ?? null) || env.META_WHATSAPP_VERIFY_TOKEN || null,
  };
}

async function endpoint(clinicId: number): Promise<{ url: string; token: string } | null> {
  const credentials = await getWhatsappCredentials(clinicId);
  if (!credentials) return null;
  return {
    url: `https://graph.facebook.com/v20.0/${credentials.phoneNumberId}/messages`,
    token: credentials.accessToken,
  };
}

async function rawSend(body: Record<string, unknown>): Promise<SendResult> {
  const ep = endpoint();
function normalizePhone(phone: string): string {
  return phone.replace(/[^\d+]/g, '');
}

async function rawSend(clinicId: number, body: Record<string, unknown>): Promise<SendResult> {
  const ep = await endpoint(clinicId);
  if (!ep) return { ok: false, error: 'whatsapp_not_configured' };
  try {
    const res = await fetch(ep.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ep.token}`,
      },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as {
      messages?: Array<{ id: string }>;
      error?: { message?: string };
    };
    if (!res.ok || json.error) {
      return { ok: false, error: json.error?.message || `http_${res.status}` };
    }
    return { ok: true, waMessageId: json.messages?.[0]?.id };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function sendTemplate(opts: {
  clinicId: number;
  phone: string;
  templateName: string;
  bodyParams: string[];
  buttonPayload?: string;
  language?: string;
  patientId?: number;
  cardId?: number;
}): Promise<SendResult> {
  const to = normalizePhone(opts.phone);
  if (!to) return { ok: false, error: 'invalid_phone' };

  const lang = opts.language ?? 'en_US';
  const components: Array<Record<string, unknown>> = [];

  if (opts.bodyParams.length > 0) {
    components.push({
      type: 'body',
      parameters: opts.bodyParams.map((t) => ({ type: 'text', text: t })),
    });
  }
  if (opts.buttonPayload) {
    components.push({
      type: 'button',
      sub_type: 'quick_reply',
      index: '0',
      parameters: [{ type: 'payload', payload: opts.buttonPayload }],
    });
  }

  const result = await rawSend(opts.clinicId, {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template: {
      name: opts.templateName,
      language: { code: lang },
      components,
    },
  });

  await prisma.whatsappMessage.create({
    data: {
      clinicId: opts.clinicId,
      direction: 'out',
      patientId: opts.patientId,
      cardId: opts.cardId,
      waMessageId: result.ok ? result.waMessageId : null,
      templateName: opts.templateName,
      body: `[template:${opts.templateName}] ${opts.bodyParams.join(' | ')}`,
      status: result.ok ? 'sent' : 'failed',
      rawPayload: result as object,
    },
  }).catch((e) => log.error('wa.log_failed', { err: String(e) }));

  return result;
}

export async function sendText(opts: {
  clinicId: number;
  phone: string;
  text: string;
  patientId?: number;
  cardId?: number;
}): Promise<SendResult> {
  const to = normalizePhone(opts.phone);
  if (!to) return { ok: false, error: 'invalid_phone' };

  const result = await rawSend({
  const result = await rawSend(opts.clinicId, {
    messaging_product: 'whatsapp',
    to,
    type: 'text',
    text: { body: opts.text },
  });

  await prisma.whatsappMessage.create({
    data: {
      clinicId: opts.clinicId,
      direction: 'out',
      patientId: opts.patientId,
      cardId: opts.cardId,
      waMessageId: result.ok ? result.waMessageId : null,
      templateName: null,
      body: opts.text,
      status: result.ok ? 'sent' : 'failed',
      rawPayload: result as object,
    },
  }).catch((e) => log.error('wa.log_failed', { err: String(e) }));

  return result;
}

export function formatSlotForMessage(d: Date, _timezone: string): string {
  return d.toLocaleString('en-US', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}
