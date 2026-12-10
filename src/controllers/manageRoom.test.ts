import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import request from 'supertest'
import app from '../app.js'
import { pool } from '../config/database.js'
import { CAMPUS_TIMEZONE } from '../config/environment.js'
import { zonedTimeToInstant } from '../utils/campusTime.js'
import { signTestToken } from '../test/auth.js'
import {
  cleanUpTestData,
  insertTestReservation,
  insertTestRoom,
  insertTestUser,
  isDatabaseReachable,
  testTag,
} from '../test/database.js'

const databaseReachable = await isDatabaseReachable()
const tag = testTag('manage-room')

const OPERATING_HOURS = {
  monday: { open: '08:00', close: '20:00' },
  tuesday: { open: '08:00', close: '20:00' },
  wednesday: { open: '08:00', close: '20:00' },
  thursday: { open: '08:00', close: '20:00' },
  friday: { open: '08:00', close: '20:00' },
  saturday: { open: '08:00', close: '20:00' },
  sunday: { open: '08:00', close: '20:00' },
}

function roomPayload(overrides: Record<string, unknown> = {}) {
  return {
    name: `${tag}-updated`,
    location: tag,
    capacity: 12,
    description: 'Updated room description.',
    amenities: ['WiFi', 'Projector'],
    availabilityHours: OPERATING_HOURS,
    ...overrides,
  }
}

function futureDate(): string {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() + 7)
  return date.toISOString().slice(0, 10)
}

async function createTestRoom(name: string, isActive = true) {
  return insertTestRoom({
    tag,
    name: `${tag}-${name}`,
    isActive,
    availabilityHours: OPERATING_HOURS,
  })
}

function bookingTime(date: string, hour: number): string {
  return zonedTimeToInstant(date, `${hour}:00`, CAMPUS_TIMEZONE).toISOString()
}

describe('CSYNC-23 administrator room management', {
  skip: !databaseReachable,
}, () => {
  let adminToken: string
  let userToken: string
  let userId: string

  function deactivate(roomId: string) {
    return request(app)
      .post(`/api/rooms/${roomId}/deactivate`)
      .set('authorization', `Bearer ${adminToken}`)
  }

  // Bookings in these tests share a date and time. A user may not hold two
  // overlapping bookings, so each test that books gets its own user.
  async function createBookingUser(name: string) {
    const id = await insertTestUser(tag, `-${name}`)
    return { id, token: signTestToken({ id, role: 'user' }) }
  }

  function getAdminRoom(roomId: string) {
    return request(app)
      .get(`/api/rooms/admin/${roomId}`)
      .set('authorization', `Bearer ${adminToken}`)
  }

  before(async () => {
    await cleanUpTestData(tag)

    const adminId = await insertTestUser(tag, '-admin')
    userId = await insertTestUser(tag, '-user')

    adminToken = signTestToken({
      id: adminId,
      role: 'admin',
    })

    userToken = signTestToken({
      id: userId,
      role: 'user',
    })
  })

  after(async () => {
    await cleanUpTestData(tag)
    await pool.end()
  })

  it('allows administrators to list active and inactive rooms', async () => {
    const activeId = await createTestRoom('active')
    const inactiveId = await createTestRoom('inactive', false)

    const response = await request(app)
      .get('/api/rooms/admin')
      .set('authorization', `Bearer ${adminToken}`)

    assert.equal(response.status, 200)

    const active = response.body.find(
      (room: { id: string }) => room.id === activeId,
    )

    const inactive = response.body.find(
      (room: { id: string }) => room.id === inactiveId,
    )

    assert.equal(active?.isActive, true)
    assert.equal(inactive?.isActive, false)
    assert.equal(active?.upcomingActiveReservationCount, 0)
    assert.equal(inactive?.upcomingActiveReservationCount, 0)
  })

  it('prevents regular users from accessing administrator room lists', async () => {
    const response = await request(app)
      .get('/api/rooms/admin')
      .set('authorization', `Bearer ${userToken}`)

    assert.equal(response.status, 403)
  })

  it('allows administrators to retrieve an inactive room by ID', async () => {
    const roomId = await createTestRoom('admin-details', false)

    const response = await request(app)
      .get(`/api/rooms/admin/${roomId}`)
      .set('authorization', `Bearer ${adminToken}`)

    assert.equal(response.status, 200)
    assert.equal(response.body.id, roomId)
    assert.equal(response.body.isActive, false)
  })

  it('allows administrators to update room information', async () => {
    const roomId = await createTestRoom('editable')

    const response = await request(app)
      .put(`/api/rooms/${roomId}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send(roomPayload())

    assert.equal(response.status, 200)
    assert.equal(response.body.room.name, `${tag}-updated`)
    assert.equal(response.body.room.capacity, 12)
    assert.equal(
      response.body.room.description,
      'Updated room description.',
    )
    assert.deepEqual(
      response.body.room.amenities,
      ['WiFi', 'Projector'],
    )
    assert.equal(response.body.room.isActive, true)

    const stored = await pool.query<{
      name: string
      capacity: number
    }>(
      'SELECT name, capacity FROM rooms WHERE id = $1',
      [roomId],
    )

    assert.equal(stored.rows[0].name, `${tag}-updated`)
    assert.equal(stored.rows[0].capacity, 12)
  })

  it('rejects invalid updates without changing the room', async () => {
    const roomId = await createTestRoom('invalid-update')

    const response = await request(app)
      .put(`/api/rooms/${roomId}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send(roomPayload({ capacity: 0 }))

    assert.equal(response.status, 400)
    assert.ok(response.body.errors.capacity)

    const stored = await pool.query<{ capacity: number }>(
      'SELECT capacity FROM rooms WHERE id = $1',
      [roomId],
    )

    assert.equal(stored.rows[0].capacity, 10)
  })

  it('prevents regular users from editing rooms', async () => {
    const roomId = await createTestRoom('protected-update')

    const response = await request(app)
      .put(`/api/rooms/${roomId}`)
      .set('authorization', `Bearer ${userToken}`)
      .send(roomPayload())

    assert.equal(response.status, 403)

    const stored = await pool.query<{ name: string }>(
      'SELECT name FROM rooms WHERE id = $1',
      [roomId],
    )

    assert.equal(stored.rows[0].name, `${tag}-protected-update`)
  })

  it('deactivates a room and removes it from public searches', async () => {
    const roomId = await createTestRoom('deactivate')

    const response = await request(app)
      .post(`/api/rooms/${roomId}/deactivate`)
      .set('authorization', `Bearer ${adminToken}`)

    assert.equal(response.status, 200)
    assert.equal(response.body.room.isActive, false)

    const stored = await pool.query<{ is_active: boolean }>(
      'SELECT is_active FROM rooms WHERE id = $1',
      [roomId],
    )

    assert.equal(stored.rows[0].is_active, false)

    const catalog = await request(app).get('/api/rooms')

    assert.equal(
      catalog.body.some(
        (room: { id: string }) => room.id === roomId,
      ),
      false,
    )

    const search = await request(app)
      .get('/api/rooms/availability')
      .query({
        date: futureDate(),
        startTime: '14:00',
        endTime: '15:00',
      })

    assert.equal(search.status, 200)
    assert.equal(
      search.body.rooms.some(
        (room: { id: string }) => room.id === roomId,
      ),
      false,
    )
  })

  it('preserves reservation history after room deactivation', async () => {
    const roomId = await createTestRoom('history')
    const past = new Date()
    past.setUTCDate(past.getUTCDate() - 7)
    const pastDate = past.toISOString().slice(0, 10)

    const reservationId = await insertTestReservation({
      userId,
      roomId,
      startUtc: bookingTime(pastDate, 14),
      endUtc: bookingTime(pastDate, 15),
    })

    const response = await request(app)
      .post(`/api/rooms/${roomId}/deactivate`)
      .set('authorization', `Bearer ${adminToken}`)

    assert.equal(response.status, 200)

    const stored = await pool.query<{
      id: string
      room_id: string
    }>(
      'SELECT id, room_id FROM reservations WHERE id = $1',
      [reservationId],
    )

    assert.equal(stored.rows[0]?.id, reservationId)
    assert.equal(stored.rows[0]?.room_id, roomId)
  })

  for (const [name, statuses, count] of [
    ['cancelled and completed bookings', ['cancelled', 'completed'], 0],
    ['one active booking', ['active'], 1],
    ['two active bookings', ['active', 'active'], 2],
  ] as const) {
    it(`applies the deactivation policy with ${name} and preserves reservations`, async () => {
      const roomId = await createTestRoom(`policy-${count}`)
      const { id: bookerId } = await createBookingUser(`policy-${count}`)
      const date = futureDate()
      const expected = []
      for (const [index, status] of statuses.entries()) {
        const id = await insertTestReservation({
          userId: bookerId,
          roomId,
          startUtc: bookingTime(date, 14 + index),
          endUtc: bookingTime(date, 15 + index),
          status,
        })
        expected.push({ id, status })
      }

      const list = await request(app)
        .get('/api/rooms/admin')
        .set('authorization', `Bearer ${adminToken}`)
      assert.equal(list.status, 200)
      const listedRoom = list.body.find((room: { id: string }) => room.id === roomId)
      assert.equal(listedRoom?.upcomingActiveReservationCount, count)

      const details = await getAdminRoom(roomId)
      assert.equal(details.status, 200)
      assert.equal(details.body.upcomingActiveReservationCount, count)

      const response = await deactivate(roomId)
      assert.equal(response.status, count > 0 ? 409 : 200)
      if (count > 0) {
        assert.match(response.body.message, /upcoming active reservations/i)
        assert.equal(response.body.upcomingActiveReservationCount, count)
      }
      assert.equal((await getAdminRoom(roomId)).body.isActive, count > 0)

      const stored = await pool.query(
        'SELECT id, status FROM reservations WHERE room_id = $1 ORDER BY start_time',
        [roomId],
      )
      assert.deepEqual(stored.rows, expected)
    })
  }

  it('returns 404 for malformed or unknown room IDs', async () => {
    assert.equal((await deactivate('invalid-room-id')).status, 404)
    assert.equal((await deactivate(randomUUID())).status, 404)
  })

  it('serializes a concurrent booking and deactivation for the same room', async () => {
    const roomId = await createTestRoom('concurrent-deactivate')
    const { token: bookerToken } = await createBookingUser('concurrent-deactivate')
    const date = futureDate()
    const [booking, deactivation] = await Promise.all([
      request(app)
        .post('/api/reservations')
        .set('authorization', `Bearer ${bookerToken}`)
        .send({ roomId, startTime: bookingTime(date, 14), endTime: bookingTime(date, 15) }),
      deactivate(roomId),
    ])

    const details = await getAdminRoom(roomId)
    assert.equal(details.status, 200)
    if (booking.status === 201) {
      assert.equal(deactivation.status, 409)
      assert.equal(deactivation.body.upcomingActiveReservationCount, 1)
      assert.equal(details.body.isActive, true)
      assert.equal(details.body.upcomingActiveReservationCount, 1)
    } else {
      assert.equal(booking.status, 404)
      assert.equal(deactivation.status, 200)
      assert.equal(details.body.isActive, false)
      const stored = await pool.query('SELECT id FROM reservations WHERE room_id = $1', [roomId])
      assert.equal(stored.rowCount, 0)
    }
  })

  it('prevents regular users from deactivating rooms', async () => {
    const roomId = await createTestRoom('protected-deactivate')

    const response = await request(app)
      .post(`/api/rooms/${roomId}/deactivate`)
      .set('authorization', `Bearer ${userToken}`)

    assert.equal(response.status, 403)

    const stored = await pool.query<{ is_active: boolean }>(
      'SELECT is_active FROM rooms WHERE id = $1',
      [roomId],
    )

    assert.equal(stored.rows[0].is_active, true)
  })

  it('does not report a second deactivation as successful', async () => {
    const roomId = await createTestRoom('repeat-deactivate')

    const endpoint = `/api/rooms/${roomId}/deactivate`

    const first = await request(app)
      .post(endpoint)
      .set('authorization', `Bearer ${adminToken}`)

    const second = await request(app)
      .post(endpoint)
      .set('authorization', `Bearer ${adminToken}`)

    assert.equal(first.status, 200)
    assert.equal(second.status, 404)
  })
})

if (!databaseReachable) {
  await pool.end()
}
