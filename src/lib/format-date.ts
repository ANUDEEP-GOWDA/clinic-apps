/**
 * Date/time formatting, pinned to Asia/Kolkata (IST).
 *
 * Why this exists:
 *   `date.toLocaleString()` without an explicit `timeZone` uses the
 *   *runtime's* local timezone. In a Next.js app that's rendered on both
 *   server and client, that's two different runtimes — the server
 *   (container, usually UTC) and the browser (whatever the visitor's OS
 *   is set to). Same Date object, two different rendered strings, and
 *   React's hydration throws:
 *     "Text content does not match server-rendered HTML"
 *
 *   Beyond the React warning, it's also just wrong for this app: a clinic
 *   in India scheduling a 2:45 PM appointment wants EVERY viewer — the
 *   doctor's dashboard, the patient's confirmation page, a WhatsApp
 *   reminder — to agree it's 2:45 PM IST. Appointment time is a fact about
 *   the clinic, not a preference of whoever happens to be looking at the
 *   screen right now.
 *
 * Use these instead of calling toLocaleString/toLocaleDateString/
 * toLocaleTimeString directly anywhere a Date crosses the server/client
 * boundary (which in a Next.js app is effectively everywhere).
 */

const IST = 'Asia/Kolkata';

export function formatDateTime(d: Date | string): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleString('en-US', {
    timeZone: IST,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatDate(d: Date | string): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleDateString('en-US', {
    timeZone: IST,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

export function formatTime(d: Date | string): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleTimeString('en-US', {
    timeZone: IST,
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** For ₹ amount + "paid on" style timestamps, includes the date only, en-IN locale. */
export function formatDateIN(d: Date | string): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleDateString('en-IN', { timeZone: IST });
}

export function formatDateTimeIN(d: Date | string): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleString('en-IN', { timeZone: IST });
}
