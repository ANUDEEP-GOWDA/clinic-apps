/**
 * Phone normalization.
 *
 * Why this exists:
 *   Patients type phone numbers in every format imaginable — "98765 43210",
 *   "+91-98765-43210", "091 98765 43210". Meanwhile Meta's WhatsApp webhook
 *   always sends `from` as bare E.164 digits with country code, no "+"
 *   (e.g. "919876543210"). If we store whatever the patient typed, inbound
 *   webhook matching (`prisma.patient.findMany({ where: { phone } })`) and
 *   outbound sends silently fail for any number that isn't already in that
 *   exact shape.
 *
 *   Normalizing once, at the point a phone number enters the system, means
 *   every downstream comparison (patient lookup, WhatsApp send, WhatsApp
 *   inbound match, Payment.customerPhone) is comparing the same shape.
 *
 * Convention adopted here: store phones as E.164 digits, no "+", no spaces
 * (e.g. "919876543210"). Default country code is India (91) since the app
 * defaults timezone to Asia/Kolkata — override via defaultCountryCode if a
 * clinic serves another country.
 */

const DEFAULT_COUNTRY_CODE = '91';

/**
 * Normalize a user-entered phone number to bare E.164 digits (no "+").
 * Returns null if the input doesn't look like a phone number at all.
 */
export function normalizePhone(
  raw: string,
  defaultCountryCode = DEFAULT_COUNTRY_CODE
): string | null {
  if (!raw) return null;
  let digits = raw.replace(/[^\d]/g, '');
  if (digits.length < 6) return null; // too short to be a real number

  // Legacy trunk-prefix style ("0" + 10-digit number, e.g. "09876543210") —
  // common habit from STD-dialing conventions. Strip the leading 0 before
  // the length checks below so it's treated as the bare 10-digit number it
  // actually is, not misread as "already has a country code".
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  // Already has a country code (10 local digits + 1-3 digit code).
  if (digits.length > 10) return digits;

  // Bare 10-digit local number (typical Indian mobile) — prefix default code.
  if (digits.length === 10) return `${defaultCountryCode}${digits}`;

  // Anything else (shorter local numbers, landlines without STD code, etc.)
  // — return as-is rather than guess wrong; caller can decide.
  return digits;
}

/** Same as normalizePhone but for display: adds a leading "+". */
export function toDisplayPhone(e164Digits: string): string {
  return e164Digits.startsWith('+') ? e164Digits : `+${e164Digits}`;
}
