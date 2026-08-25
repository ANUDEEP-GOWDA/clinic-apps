import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { resolveClinicForPublicRequest } from '@/lib/tenant';
import { check, clientKey } from '@/lib/rate-limit';
import { withIdempotency } from '@/lib/idempotency';
import { normalizePhone } from '@/lib/phone';
import { log } from '@/lib/log';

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
    // Confirm doctor (and optional service) belong to this clinic.
    const doctor = await prisma.doctor.findFirst({
      where: { id: body.doctorId, clinicId: clinic.id, active: true },
    });
    if (!doctor) return { ok: false as const, error: 'doctor_not_found' };

    if (body.serviceId) {
      const svc = await prisma.service.findFirst({
        where: { id: body.serviceId, clinicId: clinic.id, active: true },
      });
      if (!svc) return { ok: false as const, error: 'service_not_found' };
    }

    const phone = normalizePhone(body.patient.phone);
    const name = body.patient.name.trim();
    if (!phone) return { ok: false as const, error: 'invalid_phone' };

    // Patient is unique per (clinic, phone). Upsert.
    const patient = await prisma.patient.upsert({
      where: { clinicId_phone: { clinicId: clinic.id, phone } },
      update: { name },
      create: { clinicId: clinic.id, name, phone },
    });

    // Guard against double-booking: reject if this doctor already has a
    // live (request/appointment, active) card at the exact same slot.
    // This is a best-effort check, not a hard guarantee — two requests
    // landing in the same instant can both pass it (classic check-then-act
    // race). The `20260824000000_unique_active_slot` migration adds a
    // partial unique index at the DB level, which is what actually closes
    // the race; this check just gives most callers a clean error instead
    // of a raw constraint-violation 500.
    const conflict = await prisma.card.findFirst({
      where: {
        clinicId: clinic.id,
        doctorId: body.doctorId,
        slotDatetime: slotDate,
        state: 'active',
        type: { in: ['request', 'appointment'] },
      },
      select: { id: true },
    });
    if (conflict) return { ok: false as const, error: 'slot_taken' };

    let card;
    try {
      card = await prisma.card.create({
        data: {
          clinicId: clinic.id,
          patientId: patient.id,
          doctorId: body.doctorId,
          serviceId: body.serviceId ?? null,
          type: 'request',
          state: 'active',
          reasonForVisit: (body.reasonForVisit ?? '').slice(0, 1000),
          slotDatetime: slotDate,
          durationMin: body.durationMin || doctor.consultationDurationMin || 15,
          events: {
            create: {
              clinicId: clinic.id,
              fromType: null,
              toType: 'request',
              fromState: null,
              toState: 'active',
              payload: { source: 'public_booking' },
            },
          },
        },
        select: { id: true, publicId: true },
      });
    } catch (e) {
      // P2010/23505-style unique violation from the DB-level partial index
      // (see migration) — the rare case where two requests raced past the
      // findFirst check above. Treat identically to the app-level check.
      if (String((e as { code?: string }).code) === 'P2002') {
        return { ok: false as const, error: 'slot_taken' };
      }
      throw e;
    }

    log.info('booking.created', {
      clinicId: clinic.id,
      cardId: card.id,
      doctorId: body.doctorId,
    });

    return { ok: true as const, cardPublicId: card.publicId };
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true, cardPublicId: result.cardPublicId, replayed });
}
