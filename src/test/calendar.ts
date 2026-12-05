import { addDays } from '../utils/campusTime.js'
import { campusLocalToUtc } from '../utils/dateTime.js'

/**
 * Date helpers for tests that search availability.
 *
 * An availability search is refused once its window has passed, so a test may
 * not pin a calendar date: a date that was comfortably in the future when the
 * test was written becomes a 400 the moment it slips into the past. These
 * helpers pick the date at run time instead, and derive every instant from it
 * so the result follows daylight saving rather than assuming a fixed offset.
 */

/** Sunday is 0, matching `Date.prototype.getUTCDay`. */
export const SUNDAY = 0
export const WEDNESDAY = 3

/**
 * The next date falling on `weekday`, at least `minDaysAhead` days from today.
 * The result always sits inside the 30-day booking horizon.
 */
export function nextWeekday(weekday: number, minDaysAhead = 2): string {
  const date = new Date()

  // Midday UTC keeps the arithmetic clear of both midnights, so the date never
  // shifts under a timezone offset.
  date.setUTCHours(12, 0, 0, 0)
  date.setUTCDate(date.getUTCDate() + minDaysAhead)

  while (date.getUTCDay() !== weekday) {
    date.setUTCDate(date.getUTCDate() + 1)
  }

  return date.toISOString().slice(0, 10)
}

/** The absolute UTC instant for a campus-local wall-clock time on `date`. */
export function campusInstant(date: string, time: string): string {
  return campusLocalToUtc(`${date}T${time}:00`)
}

export { addDays }
