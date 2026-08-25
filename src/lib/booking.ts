import { prisma } from '@/lib/db';
import { normalizePhone } from '@/lib/phone';
import { log } from '@/lib/log';

export type CreateBookingInput = {
  clinicId: number;
  doctorId: number;
  serviceId?: number | null;
  slotDatetime: Date;
  durationMin?: number;
  reasonForVisit?: string;
  patientName: string;
  patientPhone: string;
  source: string; // 'public_booking' | 'chatbot' | ... — recorded on the CardEvent
};

export type CreateBookingResult =
  | { ok: true; cardPublicId: string }
  | { ok: false; error: string };

/**
 * Core booking-creation logic. Pulled out of the HTTP route so it has
 * exactly one implementation — the double-booking guard, phone
 * normalization, and DB-constraint fallback all live here once, instead of
 * being reimplemented (and potentially drifting) in every caller.
 *
 * Callers still own their own request-level concerns: rate limiting,
 * idempotency keys, and auth are HTTP/channel-specific and stay in the
 * caller (see api/public/booking/route.ts and the chatbot tool).
 */
export async function createBooking(input: CreateBookingInput): Promise<CreateBookingResult> {
  const {
    clinicId,
    doctorId,
    serviceId,
    slotDatetime,
    durationMin,
    reasonForVisit,
    patientName,
    patientPhone,
    source,
  } = input;

  if (isNaN(slotDatetime.getTime())) return { ok: false, error: 'invalid_slot' };
  if (slotDatetime.getTime() < Date.now() - 60_000) {
    return { ok: false, error: 'slot_in_past' };
  }

  const doctor = await prisma.doctor.findFirst({
    where: { id: doctorId, clinicId, active: true },
  });
  if (!doctor) return { ok: false, error: 'doctor_not_found' };

  if (serviceId) {
    const svc = await prisma.service.findFirst({
      where: { id: serviceId, clinicId, active: true },
    });
    if (!svc) return { ok: false, error: 'service_not_found' };
  }

  const phone = normalizePhone(patientPhone);
  const name = patientName.trim();
  if (!phone) return { ok: false, error: 'invalid_phone' };
  if (!name) return { ok: false, error: 'invalid_name' };

  const patient = await prisma.patient.upsert({
    where: { clinicId_phone: { clinicId, phone } },
    update: { name },
    create: { clinicId, name, phone },
  });

  // See booking/route.ts for the full explanation — app-level check plus a
  // DB-level partial unique index is what actually closes the race.
  const conflict = await prisma.card.findFirst({
    where: {
      clinicId,
      doctorId,
      slotDatetime,
      state: 'active',
      type: { in: ['request', 'appointment'] },
    },
    select: { id: true },
  });
  if (conflict) return { ok: false, error: 'slot_taken' };

  let card;
  try {
    card = await prisma.card.create({
      data: {
        clinicId,
        patientId: patient.id,
        doctorId,
        serviceId: serviceId ?? null,
        type: 'request',
        state: 'active',
        reasonForVisit: (reasonForVisit ?? '').slice(0, 1000),
        slotDatetime,
        durationMin: durationMin || doctor.consultationDurationMin || 15,
        events: {
          create: {
            clinicId,
            fromType: null,
            toType: 'request',
            fromState: null,
            toState: 'active',
            payload: { source },
          },
        },
      },
      select: { id: true, publicId: true },
    });
  } catch (e) {
    if (String((e as { code?: string }).code) === 'P2002') {
      return { ok: false, error: 'slot_taken' };
    }
    throw e;
  }

  log.info('booking.created', { clinicId, cardId: card.id, doctorId, source });

  return { ok: true, cardPublicId: card.publicId };
}
