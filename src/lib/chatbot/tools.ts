import { prisma } from '@/lib/db';
import { getFreeSlots } from '@/lib/slots';
import { createBooking } from '@/lib/booking';
import { formatDate, formatTime } from '@/lib/format-date';

/**
 * Chatbot tool layer.
 *
 * The LLM never gets direct database access — it can only call these
 * specific, narrow functions, every one of them scoped to a single
 * clinicId resolved server-side from the URL (never trusted from the
 * conversation). This is the same trust boundary the public booking route
 * already uses (see resolveClinicForPublicRequest) — the bot is just
 * another public, anonymous caller with the same limits.
 *
 * Deliberately NOT exposed to this bot: any other patient's data, any
 * clinic other than the one the widget is embedded on, any write other
 * than creating a new booking request. A staff-facing bot (future work)
 * would get a different, wider toolset behind real authentication —
 * this file is patient-facing only.
 */

export type ToolContext = { clinicId: number };

export const TOOL_DEFINITIONS = [
  {
    name: 'get_clinic_info',
    description:
      "Get the clinic's name, address, phone, working hours, and about text. Use this for any question about hours, location, contact info, or general clinic info.",
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'list_services_and_doctors',
    description:
      'List the services the clinic offers and the doctors available, including consultation duration. Use this to answer questions about what the clinic treats, pricing hints, or who the doctors are, and to find IDs needed for booking.',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'get_available_slots',
    description:
      'Get free appointment slots for a specific doctor on a specific date. Call list_services_and_doctors first if you do not already know the doctorId.',
    input_schema: {
      type: 'object' as const,
      properties: {
        doctorId: { type: 'number', description: 'The doctor ID from list_services_and_doctors' },
        date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
      },
      required: ['doctorId', 'date'],
    },
  },
  {
    name: 'book_appointment',
    description:
      "Book an appointment. Only call this after confirming the doctor, date, time, and getting the patient's name and phone number from them explicitly in the conversation — never invent or guess these values.",
    input_schema: {
      type: 'object' as const,
      properties: {
        doctorId: { type: 'number' },
        serviceId: { type: 'number', description: 'Optional' },
        slotDatetime: { type: 'string', description: 'ISO datetime of the chosen slot, exactly as returned by get_available_slots' },
        patientName: { type: 'string' },
        patientPhone: { type: 'string' },
        reasonForVisit: { type: 'string', description: 'Optional, brief' },
      },
      required: ['doctorId', 'slotDatetime', 'patientName', 'patientPhone'],
    },
  },
];

export async function runTool(
  name: string,
  input: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  switch (name) {
    case 'get_clinic_info': {
      const [clinic, settings] = await Promise.all([
        prisma.clinic.findUnique({ where: { id: ctx.clinicId }, select: { name: true } }),
        prisma.settings.findUnique({ where: { clinicId: ctx.clinicId } }),
      ]);
      return {
        name: clinic?.name,
        tagline: settings?.tagline,
        about: settings?.about,
        address: settings?.address,
        phone: settings?.phone,
        email: settings?.email,
        workingHours: settings?.workingHours,
      };
    }

    case 'list_services_and_doctors': {
      const [services, doctors] = await Promise.all([
        prisma.service.findMany({
          where: { clinicId: ctx.clinicId, active: true },
          select: { id: true, name: true, description: true },
          orderBy: { displayOrder: 'asc' },
        }),
        prisma.doctor.findMany({
          where: { clinicId: ctx.clinicId, active: true, acceptingAppointments: true },
          select: {
            id: true,
            name: true,
            specialties: true,
            qualifications: true,
            consultationDurationMin: true,
          },
          orderBy: { displayOrder: 'asc' },
        }),
      ]);
      return { services, doctors };
    }

    case 'get_available_slots': {
      const doctorId = Number(input.doctorId);
      const dateStr = String(input.date ?? '');
      const [y, m, d] = dateStr.split('-').map(Number);
      if (!doctorId || !y || !m || !d) return { error: 'invalid_input' };

      const settings = await prisma.settings.findUnique({ where: { clinicId: ctx.clinicId } });
      const tz = settings?.timezone || 'Asia/Kolkata';
      const anchor = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));

      const slots = await getFreeSlots({ clinicId: ctx.clinicId, doctorId, date: anchor, timezone: tz });
      // Give the model human-readable labels too, so it doesn't have to
      // reason about ISO strings when talking to the patient.
      return {
        date: formatDate(anchor),
        slots: slots.map((s) => ({ datetime: s.datetime, label: formatTime(s.datetime) })),
      };
    }

    case 'book_appointment': {
      const doctorId = Number(input.doctorId);
      const slotDatetime = new Date(String(input.slotDatetime ?? ''));
      const patientName = String(input.patientName ?? '');
      const patientPhone = String(input.patientPhone ?? '');
      if (!doctorId || isNaN(slotDatetime.getTime()) || !patientName || !patientPhone) {
        return { error: 'invalid_input' };
      }

      const result = await createBooking({
        clinicId: ctx.clinicId,
        doctorId,
        serviceId: input.serviceId ? Number(input.serviceId) : null,
        slotDatetime,
        reasonForVisit: input.reasonForVisit ? String(input.reasonForVisit) : undefined,
        patientName,
        patientPhone,
        source: 'chatbot',
      });
      return result;
    }

    default:
      return { error: 'unknown_tool' };
  }
}
