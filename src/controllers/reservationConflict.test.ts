
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import jwt from 'jsonwebtoken'
import request from 'supertest'

import app from '../app.js'
import { pool } from '../config/database.js'
import { JWT_SECRET } from '../config/environment.js'
import {
  cleanUpTestData,
  insertTestReservation,
  insertTestRoom,
  insertTestUser,
  isDatabaseReachable,
  testTag,
} from '../test/database.js'

const databaseReachable = await isDatabaseReachable()
const tag = testTag('booking-conflicts')

const OPENING_HOURS = Object.fromEntries(
  [
    'sunday',
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'saturday',
  ].map((day) => [day, { open: '08:00', close: '20:00' }]),
)

// Use a future date so these tests remain valid as time passes.
const bookingDate = new Date()
bookingDate.setUTCDate(bookingDate.getUTCDate() + 7)

function at(hour: number, minute = 0): string {
  const date = new Date(bookingDate)
  date.setUTCHours(hour, minute, 0, 0)
  return date.toISOString()
}

function createToken(userId: string) {
  return jwt.sign(
    {
      id: userId,
      email: `${tag}@example.test`,
      name: 'Test User',
      role: 'user',
    },
    JWT_SECRET,
    { expiresIn: '1h' },
  )
}

function book(
  token: string,
  roomId: string,
  startTime: string,
  endTime: string,
) {
  return request(app)
    .post('/api/reservations')
    .set('Authorization', `Bearer ${token}`)
    .send({ roomId, startTime, endTime })
}

async function createRoom(name: string): Promise<string> {
  return insertTestRoom({
    tag,
    name: `${tag}-${name}`,
    availabilityHours: OPENING_HOURS,
  })
}

async function countReservations(roomId: string): Promise<number> {
  const result = await pool.query<{ count: string }>(
    'SELECT COUNT(*) AS count FROM reservations WHERE room_id = $1',
    [roomId],
  )

  return Number(result.rows[0].count)
}

describe('POST /api/reservations booking conflicts', {
  skip: !databaseReachable,
}, () => {
  // Each test gets its own users. A user may not hold two overlapping
  // bookings in any rooms, so sharing users would let tests collide.
  async function createUsers(name: string) {
    const firstUserId = await insertTestUser(tag, `-${name}-first`)
    const secondUserId = await insertTestUser(tag, `-${name}-second`)

    return {
      firstUserId,
      firstToken: createToken(firstUserId),
      secondToken: createToken(secondUserId),
    }
  }

  before(async () => {
    await cleanUpTestData(tag)
  })

  after(async () => {
    await cleanUpTestData(tag)
    await pool.end()
  })

  it('rejects a partially overlapping reservation', async () => {
    const roomId = await createRoom('partial')
    const { firstUserId, secondToken } = await createUsers('partial')

    await insertTestReservation({
      userId: firstUserId,
      roomId,
      startUtc: at(15),
      endUtc: at(16),
    })

    const response = await book(
      secondToken,
      roomId,
      at(15, 30),
      at(16, 30),
    )

    assert.equal(response.status, 409)
    assert.match(response.body.message, /already booked/i)
    assert.equal(response.body.conflict, 'room')
    assert.ok(response.body.errors.startTime)
    assert.equal(await countReservations(roomId), 1)
  })

  it('rejects an identical reservation window', async () => {
    const roomId = await createRoom('identical')
    const { firstUserId, secondToken } = await createUsers('identical')

    await insertTestReservation({
      userId: firstUserId,
      roomId,
      startUtc: at(15),
      endUtc: at(16),
    })

    const response = await book(
      secondToken,
      roomId,
      at(15),
      at(16),
    )

    assert.equal(response.status, 409)
    assert.equal(await countReservations(roomId), 1)
  })

  it('rejects a booking that surrounds an existing reservation', async () => {
    const roomId = await createRoom('surrounding')
    const { firstUserId, secondToken } = await createUsers('surrounding')

    await insertTestReservation({
      userId: firstUserId,
      roomId,
      startUtc: at(15),
      endUtc: at(16),
    })

    const response = await book(
      secondToken,
      roomId,
      at(14, 30),
      at(16, 30),
    )

    assert.equal(response.status, 409)
    assert.equal(await countReservations(roomId), 1)
  })

  it('allows back-to-back reservations', async () => {
    const roomId = await createRoom('back-to-back')
    const { firstUserId, secondToken } = await createUsers('back-to-back')

    await insertTestReservation({
      userId: firstUserId,
      roomId,
      startUtc: at(15),
      endUtc: at(16),
    })

    const response = await book(
      secondToken,
      roomId,
      at(16),
      at(17),
    )

    assert.equal(response.status, 201)
    assert.equal(response.body.reservation.roomId, roomId)
    assert.equal(await countReservations(roomId), 2)
  })

  it('allows a new booking after the previous one is cancelled', async () => {
    const roomId = await createRoom('cancelled')
    const { firstUserId, secondToken } = await createUsers('cancelled')

    const reservationId = await insertTestReservation({
      userId: firstUserId,
      roomId,
      startUtc: at(15),
      endUtc: at(16),
    })

    await pool.query(
      "UPDATE reservations SET status = 'cancelled' WHERE id = $1",
      [reservationId],
    )

    const response = await book(
      secondToken,
      roomId,
      at(15),
      at(16),
    )

    assert.equal(response.status, 201)
    assert.equal(await countReservations(roomId), 2)
  })

  it('allows only one of two simultaneous conflicting bookings', async () => {
    const roomId = await createRoom('concurrent')
    const { firstToken, secondToken } = await createUsers('concurrent')

    const [first, second] = await Promise.all([
      book(firstToken, roomId, at(15), at(16)),
      book(secondToken, roomId, at(15), at(16)),
    ])

    const statuses = [first.status, second.status].sort()

    assert.deepEqual(statuses, [201, 409])
    assert.equal(await countReservations(roomId), 1)

    const conflict = first.status === 409 ? first : second
    assert.match(conflict.body.message, /already booked/i)
  })

  describe('one user booking several rooms', () => {
    it('rejects an overlapping booking in a different room', async () => {
      const firstRoomId = await createRoom('user-overlap-first')
      const secondRoomId = await createRoom('user-overlap-second')
      const { firstUserId } = await createUsers('user-overlap')
      const token = createToken(firstUserId)

      await insertTestReservation({
        userId: firstUserId,
        roomId: firstRoomId,
        startUtc: at(15),
        endUtc: at(16),
      })

      const response = await book(token, secondRoomId, at(15, 30), at(16, 30))

      assert.equal(response.status, 409)
      assert.match(response.body.message, /you already have a booking/i)
      assert.equal(response.body.conflict, 'user')
      assert.ok(response.body.errors.startTime)
      assert.equal(await countReservations(secondRoomId), 0)
    })

    it('allows back-to-back bookings in different rooms', async () => {
      const firstRoomId = await createRoom('user-adjacent-first')
      const secondRoomId = await createRoom('user-adjacent-second')
      const { firstUserId } = await createUsers('user-adjacent')
      const token = createToken(firstUserId)

      await insertTestReservation({
        userId: firstUserId,
        roomId: firstRoomId,
        startUtc: at(15),
        endUtc: at(16),
      })

      const response = await book(token, secondRoomId, at(16), at(17))

      assert.equal(response.status, 201)
      assert.equal(await countReservations(secondRoomId), 1)
    })

    it('allows the time again once the earlier booking is cancelled', async () => {
      const firstRoomId = await createRoom('user-cancelled-first')
      const secondRoomId = await createRoom('user-cancelled-second')
      const { firstUserId } = await createUsers('user-cancelled')
      const token = createToken(firstUserId)

      const reservationId = await insertTestReservation({
        userId: firstUserId,
        roomId: firstRoomId,
        startUtc: at(15),
        endUtc: at(16),
      })
      await pool.query(
        "UPDATE reservations SET status = 'cancelled' WHERE id = $1",
        [reservationId],
      )

      const response = await book(token, secondRoomId, at(15), at(16))

      assert.equal(response.status, 201)
    })

    it('allows only one of two simultaneous bookings by the same user', async () => {
      const firstRoomId = await createRoom('user-concurrent-first')
      const secondRoomId = await createRoom('user-concurrent-second')
      const { firstUserId } = await createUsers('user-concurrent')
      const token = createToken(firstUserId)

      const [first, second] = await Promise.all([
        book(token, firstRoomId, at(15), at(16)),
        book(token, secondRoomId, at(15), at(16)),
      ])

      const statuses = [first.status, second.status].sort()
      assert.deepEqual(statuses, [201, 409])

      const conflict = first.status === 409 ? first : second
      assert.match(conflict.body.message, /you already have a booking/i)

      const stored = await pool.query<{ count: string }>(
        "SELECT COUNT(*) AS count FROM reservations WHERE user_id = $1 AND status = 'active'",
        [firstUserId],
      )
      assert.equal(Number(stored.rows[0].count), 1)
    })
  })
})

if (!databaseReachable) {
  await pool.end()
}
