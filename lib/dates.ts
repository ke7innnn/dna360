/* ============================================================
   IST (Asia/Kolkata, UTC+05:30) calendar date helpers.

   Vercel runs in UTC, which is 5.5 hours behind IST between 00:00 and
   05:30. All class booking cutoffs, 4-hour cancel windows, and streaks
   must compute calendar dates explicitly in IST rather than server local time.
   ============================================================ */

const IST_OFFSET_MS = 330 * 60 * 1000
const DAY_MS = 86400 * 1000

/** YYYY-MM-DD for the given Date in IST (Asia/Kolkata). */
export function toLocalDateStr(d: Date = new Date()): string {
  const ist = new Date(d.getTime() + IST_OFFSET_MS)
  const y = ist.getUTCFullYear()
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0')
  const day = String(ist.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Parse a YYYY-MM-DD string as IST midnight (not UTC midnight). */
export function parseLocalDate(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00+05:30`)
}

/** IST YYYY-MM-DD date string `offset` days from `from`. */
export function localDateOffset(offset: number, from: Date = new Date()): string {
  const baseStr = toLocalDateStr(from)
  const baseMs = parseLocalDate(baseStr).getTime()
  return toLocalDateStr(new Date(baseMs + offset * DAY_MS))
}

/** IST Date for a session date ("YYYY-MM-DD") + "HH:MM" start time. */
export function sessionStartDate(dateStr: string, startTime: string): Date {
  const [hhRaw, mmRaw] = startTime.split(':').map(Number)
  const hh = String(hhRaw || 0).padStart(2, '0')
  const mm = String(mmRaw || 0).padStart(2, '0')
  return new Date(`${dateStr}T${hh}:${mm}:00+05:30`)
}

/** "07:00" -> "7:00 AM" */
export function formatTime12h(hhmm: string): string {
  const [hh, mm] = hhmm.split(':').map(Number)
  const suffix = hh >= 12 ? 'PM' : 'AM'
  const h12 = hh % 12 === 0 ? 12 : hh % 12
  return `${h12}:${String(mm || 0).padStart(2, '0')} ${suffix}`
}
