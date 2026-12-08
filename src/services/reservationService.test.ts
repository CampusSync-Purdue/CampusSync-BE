import assert from 'node:assert/strict'
import { it } from 'node:test'
import { pool } from '../config/database.js'
import { CAMPUS_TIMEZONE } from '../config/environment.js'
import { db } from '../db/index.js'
import { RoomUnavailableForBookingError } from '../repositories/reservationRepository.js'
import { zonedTimeToInstant } from '../utils/campusTime.js'
import { createReservation, RoomNotFoundError } from './reservationService.js'

it('reports a room that becomes unavailable after the initial lookup as not found', async (t) => {
  const roomId = '00000000-0000-4000-8000-000000000001'
  const userId = '00000000-0000-4000-8000-000000000002'
  const lookup = t.mock.method(pool, 'query', async () => ({
    rows: [{
      id: roomId,
      name: 'Study room',
      location: 'Library',
      capacity: 4,
      description: '',
      amenities: [],
      availability_hours: { monday: { open: '08:00', close: '20:00' } },
    }],
  }))
  const transaction = t.mock.method(db, 'transaction', async () => {
    throw new RoomUnavailableForBookingError()
  })

  await assert.rejects(createReservation(userId, {
    roomId,
    startTime: zonedTimeToInstant('2027-01-04', '10:00', CAMPUS_TIMEZONE),
    endTime: zonedTimeToInstant('2027-01-04', '11:00', CAMPUS_TIMEZONE),
  }), RoomNotFoundError)

  assert.equal(lookup.mock.callCount(), 1)
  assert.equal(transaction.mock.callCount(), 1)
})
