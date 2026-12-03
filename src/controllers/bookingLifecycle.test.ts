import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import request from 'supertest'

import app from '../app.js'
import { pool } from '../config/database.js'
import { signTestToken } from '../test/auth.js'
import {
  cleanUpTestData,
  insertTestRoom,
  insertTestUser,
  isDatabaseReachable,
  testTag,
} from '../test/database.js'

const databaseReachable = await isDatabaseReachable()
const tag = testTag('booking-lifecycle')

const OPENING_HOURS = Object.fromEntries(
  [
    'sunday',
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'saturday',
  ].map((day) => [
    day,
    { open: '08:00', close: '20:00' },
  ]),
)

// Keep the test within the booking system's 30-day advance limit.
const bookingDate = new Date()
bookingDate.setUTCDate(bookingDate.getUTCDate() + 7)
bookingDate.setUTCHours(15, 0, 0, 0)

const endDate = new Date(bookingDate)
endDate.setUTCHours(16, 0, 0, 0)

const startTime = bookingDate.toISOString()
const endTime = endDate.toISOString()

// Convert our UTC instants to the campus-local date and times
// expected by the availability-search endpoint.
const campusFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Indiana/Indianapolis',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function campusParts(date: Date) {
  const parts = Object.fromEntries(
    campusFormatter
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  )

  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  }
}

const searchStart = campusParts(bookingDate)
const searchEnd = campusParts(endDate)

describe(
  'CSYNC-28 complete booking lifecycle',
  { skip: !databaseReachable },
  () => {
    let roomId: string
    let firstUserId: string
    let firstToken: string
    let secondToken: string

    before(async () => {
      await cleanUpTestData(tag)

      firstUserId = await insertTestUser(tag, '-first')
      const secondUserId = await insertTestUser(tag, '-second')

      firstToken = signTestToken({
        id: firstUserId,
        role: 'user',
      })

      secondToken = signTestToken({
        id: secondUserId,
        role: 'user',
      })

      roomId = await insertTestRoom({
        tag,
        name: `${tag}-room`,
        availabilityHours: OPENING_HOURS,
      })
    })

    after(async () => {
      await cleanUpTestData(tag)
      await pool.end()
    })

    it('completes search, book, conflict, cancel, and rebook', async () => {
      // 1. Confirm the room is available.
      const initialSearch = await request(app)
        .get('/api/rooms/availability')
        .query({
          date: searchStart.date,
          startTime: searchStart.time,
          endTime: searchEnd.time,
        })

      assert.equal(initialSearch.status, 200)
      assert.ok(
        initialSearch.body.rooms.some(
          (room: { id: string }) => room.id === roomId,
        ),
        'The room should initially be available.',
      )

      // 2. The first user books the room.
      const booking = await request(app)
        .post('/api/reservations')
        .set('authorization', `Bearer ${firstToken}`)
        .send({
          roomId,
          startTime,
          endTime,
        })

      assert.equal(booking.status, 201)
      assert.equal(booking.body.reservation.roomId, roomId)

      const reservationId = booking.body.reservation.id as string
      assert.ok(reservationId)

      // 3. Another user cannot book the same slot.
      const conflict = await request(app)
        .post('/api/reservations')
        .set('authorization', `Bearer ${secondToken}`)
        .send({
          roomId,
          startTime,
          endTime,
        })

      assert.equal(conflict.status, 409)

      // 4. The first user's reservation appears as upcoming.
      const upcoming = await request(app)
        .get('/api/reservations/me')
        .set('authorization', `Bearer ${firstToken}`)

      assert.equal(upcoming.status, 200)
      assert.ok(
        upcoming.body.upcoming.some(
          (reservation: { id: string }) =>
            reservation.id === reservationId,
        ),
      )

      // 5. The owner cancels the reservation through the API.
      const cancellation = await request(app)
        .post(`/api/reservations/me/${reservationId}/cancel`)
        .set('authorization', `Bearer ${firstToken}`)

      assert.equal(cancellation.status, 200)
      assert.equal(cancellation.body.reservation.status, 'cancelled')

      // 6. The cancelled reservation remains in history.
      const history = await request(app)
        .get('/api/reservations/me')
        .set('authorization', `Bearer ${firstToken}`)

      assert.equal(history.status, 200)

      const cancelled = history.body.past.find(
        (reservation: { id: string }) =>
          reservation.id === reservationId,
      )

      assert.ok(cancelled)
      assert.equal(cancelled.status, 'cancelled')

      // 7. Another user can now book the freed slot.
      const rebooking = await request(app)
        .post('/api/reservations')
        .set('authorization', `Bearer ${secondToken}`)
        .send({
          roomId,
          startTime,
          endTime,
        })

      assert.equal(rebooking.status, 201)
      assert.notEqual(
        rebooking.body.reservation.id,
        reservationId,
      )

      // Both reservation records still exist.
      const stored = await pool.query<{
        id: string
        status: string
      }>(
        `SELECT id, status
           FROM reservations
          WHERE room_id = $1`,
        [roomId],
      )

      assert.equal(stored.rows.length, 2)

      const original = stored.rows.find(
        (reservation) => reservation.id === reservationId,
      )

      assert.equal(original?.status, 'cancelled')
    })
  },
)

if (!databaseReachable) {
  await pool.end()
}
