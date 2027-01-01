-- Prevents two "live" cards (type request or appointment, state active)
-- from occupying the same doctor + slotDatetime within a clinic.
--
-- Why a partial index instead of a plain @@unique in schema.prisma:
--   Cancelled/rejected/completed cards must NOT block rebooking that slot,
--   and slotDatetime is nullable for other card types (consultations don't
--   necessarily carry one). A plain unique constraint can't express "only
--   when active AND type in (...)" — Postgres partial indexes can.
--
-- This is the actual race-closer. The application-level check in
-- /api/public/booking (SELECT before INSERT) catches the common case and
-- gives a clean "slot_taken" error; this index is what makes it impossible
-- to slip through even if two requests land in the same instant. The route
-- catches the resulting unique-violation (Prisma error P2002) and returns
-- the same "slot_taken" error to the caller.
CREATE UNIQUE INDEX IF NOT EXISTS "Card_active_slot_unique"
  ON "Card" ("clinicId", "doctorId", "slotDatetime")
  WHERE "state" = 'active' AND "type" IN ('request', 'appointment');
