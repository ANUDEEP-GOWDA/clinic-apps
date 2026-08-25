import { NextRequest, NextResponse } from 'next/server';
import { resolveClinicForPublicRequest } from '@/lib/tenant';
import { check, clientKey } from '@/lib/rate-limit';
import { withIdempotency } from '@/lib/idempotency';
import { createBooking } from '@/lib/booking';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type BookingPayload = {
  doctorId: number;
  serviceId?: number | null;
  slotDatetime: string;
  durationMin?: number;
  reasonForVisit?: string;
  patient: { name: string; phone: string };
};

/**
 * POST /api/public/booking?clinic=<slug>
 *
 * Public-facing. Creates a Card in `request` state for the named clinic.
 * - Clinic is resolved from URL/header — never trusted from body.
 * - Idempotent via X-Idempotency-Key (Stripe-style).
 * - Rate-limited per IP.
 *
 * Returns: { ok: true, cardPublicId } so the booker can poll/cancel by
 * publicId without exposing the integer id.
 */
export async function POST(req: NextRequest) {
  if (!check(clientKey(req, 'booking'), { capacity: 6, refillPerMinute: 3 })) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }

  const clinic = await resolveClinicForPublicRequest(req);
  if (!clinic) return NextResponse.json({ error: 'clinic_not_found' }, { status: 404 });

  let body: BookingPayload;
  try {
    body = (await req.json()) as BookingPayload;
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  if (!body.doctorId || !body.slotDatetime || !body.patient?.name || !body.patient?.phone) {
    return NextResponse.json({ error: 'missing_fields' }, { status: 400 });
  }
  const slotDate = new Date(body.slotDatetime);
  if (isNaN(slotDate.getTime())) return NextResponse.json({ error: 'invalid_slot' }, { status: 400 });
  if (slotDate.getTime() < Date.now() - 60_000) {
    return NextResponse.json({ error: 'slot_in_past' }, { status: 400 });
  }

  const { result, replayed } = await withIdempotency(req, 'booking', async () => {
    return createBooking({
      clinicId: clinic.id,
      doctorId: body.doctorId,
      serviceId: body.serviceId ?? null,
      slotDatetime: slotDate,
      durationMin: body.durationMin,
      reasonForVisit: body.reasonForVisit,
      patientName: body.patient.name,
      patientPhone: body.patient.phone,
      source: 'public_booking',
    });
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true, cardPublicId: result.cardPublicId, replayed });
}