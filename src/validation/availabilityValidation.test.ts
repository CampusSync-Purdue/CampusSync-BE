import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { validateAvailabilityQuery } from './availabilityValidation.js'

/**
 * A fixed "now" the day before the dates these tests use, so the window rules
 * (not in the past, not beyond the booking horizon) judge them the same way
 * whenever the suite runs.
 */
const AT = { now: new Date('2026-10-20T12:00:00Z') }

function errorsFor(query: unknown) {
  const result = validateAvailabilityQuery(query, AT)

  assert.equal(result.valid, false, 'expected the query to be rejected')

  return result.valid === false ? result.errors : {}
}

const VALID = { date: '2026-10-21', startTime: '14:00', endTime: '16:00' }

describe('validateAvailabilityQuery', () => {
  it('accepts a well-formed query', () => {
    const result = validateAvailabilityQuery(VALID, AT)

    assert.equal(result.valid, true)
  })

  it('converts the campus-local window to UTC instants', () => {
    const result = validateAvailabilityQuery(VALID, AT)

    assert.equal(result.valid, true)

    if (result.valid) {
      // October is EDT, UTC-04:00, so 14:00 local is 18:00Z.
      assert.equal(result.value.startUtc, '2026-10-21T18:00:00.000Z')
      assert.equal(result.value.endUtc, '2026-10-21T20:00:00.000Z')
    }
  })

  it('keeps the campus-local values the caller supplied', () => {
    const result = validateAvailabilityQuery(VALID, AT)

    if (result.valid) {
      assert.equal(result.value.date, '2026-10-21')
      assert.equal(result.value.startTime, '14:00')
      assert.equal(result.value.endTime, '16:00')
    }
  })

  it('trims surrounding whitespace', () => {
    const result = validateAvailabilityQuery({
      date: ' 2026-10-21 ',
      startTime: ' 14:00 ',
      endTime: ' 16:00 ',
    }, AT)

    assert.equal(result.valid, true)
  })

  it('requires every field', () => {
    const errors = errorsFor({})

    assert.ok(errors.date)
    assert.ok(errors.startTime)
    assert.ok(errors.endTime)
  })

  it('rejects a malformed date', () => {
    assert.ok(errorsFor({ ...VALID, date: '21-10-2026' }).date)
  })

  it('rejects a date that matches the pattern but does not exist', () => {
    assert.ok(errorsFor({ ...VALID, date: '2026-02-30' }).date)
  })

  it('rejects a malformed time', () => {
    assert.ok(errorsFor({ ...VALID, startTime: '2pm' }).startTime)
  })

  it('rejects an hour outside the 24-hour clock', () => {
    assert.ok(errorsFor({ ...VALID, startTime: '24:00' }).startTime)
    assert.ok(errorsFor({ ...VALID, endTime: '25:00' }).endTime)
  })

  it('requires the end time to be after the start time', () => {
    assert.ok(errorsFor({ ...VALID, startTime: '16:00', endTime: '14:00' }).endTime)
  })

  it('rejects an end time equal to the start time', () => {
    assert.ok(errorsFor({ ...VALID, startTime: '14:00', endTime: '14:00' }).endTime)
  })

  it('rejects a local time that does not exist because clocks moved forward', () => {
    // 2026-03-08 02:30 is skipped by the spring-forward transition.
    assert.ok(
      errorsFor({ date: '2026-03-08', startTime: '02:30', endTime: '03:30' }).startTime,
    )
  })

  it('rejects a window longer than a reservation may run', () => {
    // 09:00 to 17:00 is eight hours, well over the three-hour limit.
    assert.ok(
      errorsFor({ date: '2026-10-21', startTime: '09:00', endTime: '17:00' }).endTime,
    )
  })

  it('accepts a window exactly at the duration limit', () => {
    const result = validateAvailabilityQuery({
      date: '2026-10-21',
      startTime: '14:00',
      endTime: '17:00',
    }, AT)

    assert.equal(result.valid, true)
  })

  it('rejects an ambiguous local time that occurs twice when clocks move back', () => {
    // 2026-11-01 01:30 happens twice during the fall-back transition.
    assert.ok(
      errorsFor({ date: '2026-11-01', startTime: '01:30', endTime: '01:45' }).startTime,
    )
  })

  
  it('accepts all optional room filters together', () => {
    const result = validateAvailabilityQuery({
      ...VALID,
      location: 'Library',
      minCapacity: '8',
      amenities: 'WiFi, Whiteboard',
    }, AT)

    assert.equal(result.valid, true)

    if (result.valid) {
      assert.equal(result.value.location, 'Library')
      assert.equal(result.value.minCapacity, 8)
      assert.deepEqual(result.value.amenities, ['WiFi', 'Whiteboard'])
    }
  })

  it('accepts a search without optional room filters', () => {
    const result = validateAvailabilityQuery(VALID, AT)

    assert.equal(result.valid, true)

    if (result.valid) {
      assert.equal(result.value.location, undefined)
      assert.equal(result.value.minCapacity, undefined)
      assert.equal(result.value.amenities, undefined)
    }
  })

  it('rejects a non-numeric minimum capacity', () => {
    const errors = errorsFor({ ...VALID, minCapacity: 'abc' })

    assert.ok(errors.minCapacity)
  })

  it('rejects zero or negative minimum capacity', () => {
    assert.ok(errorsFor({ ...VALID, minCapacity: '0' }).minCapacity)
    assert.ok(errorsFor({ ...VALID, minCapacity: '-5' }).minCapacity)
  })

  it('rejects fractional minimum capacity', () => {
    const errors = errorsFor({ ...VALID, minCapacity: '2.5' })

    assert.ok(errors.minCapacity)
  })

  it('rejects a location exceeding 100 characters', () => {
    const errors = errorsFor({
      ...VALID,
      location: 'A'.repeat(101),
    })

    assert.ok(errors.location)
  })

  it('rejects a date that has already passed', () => {
    const errors = errorsFor({ ...VALID, date: '2020-01-01' })

    assert.ok(errors.date)
  })

  it('rejects a window earlier today that has already started', () => {
    // 09:00 EDT on 2026-10-21 is 13:00Z, two hours before this "now".
    const result = validateAvailabilityQuery(
      { date: '2026-10-21', startTime: '09:00', endTime: '10:00' },
      { now: new Date('2026-10-21T15:00:00Z') },
    )

    assert.equal(result.valid, false)

    if (!result.valid) {
      assert.ok(result.errors.startTime)
    }
  })

  it('accepts a window later today', () => {
    // 14:00 EDT on 2026-10-21 is 18:00Z, three hours after this "now".
    const result = validateAvailabilityQuery(VALID, {
      now: new Date('2026-10-21T15:00:00Z'),
    })

    assert.equal(result.valid, true)
  })

  it('rejects a date beyond the booking horizon', () => {
    const errors = errorsFor({ ...VALID, date: '2027-10-21' })

    assert.ok(errors.date)
  })

  it('accepts the last date inside the booking horizon', () => {
    const result = validateAvailabilityQuery(
      { date: '2026-11-19', startTime: '14:00', endTime: '16:00' },
      AT,
    )

    assert.equal(result.valid, true)
  })

  it('rejects more than 20 amenities', () => {
    const errors = errorsFor({
      ...VALID,
      amenities: Array.from(
        { length: 21 },
        (_, index) => `Amenity${index + 1}`,
      ).join(','),
    })

    assert.ok(errors.amenities)
  })

})
