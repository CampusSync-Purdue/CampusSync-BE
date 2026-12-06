import { pool } from '../config/database.js'
import type { OperatingHours, RoomSummary } from '../types/room.js'
import type { NewRoomInput } from '../validation/roomValidation.js'
import {
  countUpcomingActiveReservationsForRoom,
  UPCOMING_ACTIVE_RESERVATION_FILTER,
} from './reservationRepository.js'

/**
 * Database access for rooms. This is the only module that knows how rooms are
 * queried, so the services above it never build SQL.
 */

type RoomRow = {
  id: string
  name: string
  location: string
  capacity: number
  description: string
  amenities: string[]
  availability_hours: OperatingHours
  is_active: boolean
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const ROOM_COLUMNS = `
  id,
  name,
  location,
  capacity,
  description,
  amenities,
  availability_hours
`

const ADMIN_ROOM_COLUMNS = `
  ${ROOM_COLUMNS},
  is_active
`

type AdminRoomRow = RoomRow & { upcoming_active_reservation_count: number }

const UPCOMING_RESERVATION_COUNTS_JOIN = `
  LEFT JOIN (
    SELECT room_id, COUNT(*)::int AS upcoming_active_reservation_count
      FROM reservations
     WHERE ${UPCOMING_ACTIVE_RESERVATION_FILTER}
     GROUP BY room_id
  ) AS reservation_counts ON reservation_counts.room_id = rooms.id
`

const ADMIN_ROOM_COLUMNS_WITH_COUNT = `
  ${ADMIN_ROOM_COLUMNS},
  COALESCE(upcoming_active_reservation_count, 0) AS upcoming_active_reservation_count
`

function toRoomSummary(row: RoomRow): RoomSummary {
  return {
    id: row.id,
    name: row.name,
    location: row.location,
    // `capacity` is an INTEGER, which pg returns as a number, but a driver
    // configured to return strings for numerics should not corrupt the type.
    capacity: Number(row.capacity),
    description: row.description,
    amenities: row.amenities ?? [],
    availabilityHours: row.availability_hours ?? {},
  }
}

function toAdminRoomSummary(row: AdminRoomRow) {
  return {
    ...toRoomSummary(row),
    isActive: row.is_active,
    upcomingActiveReservationCount: row.upcoming_active_reservation_count,
  }
}

/** Every active room, ordered by name. */
export async function findActiveRooms(): Promise<RoomSummary[]> {
  const result = await pool.query<RoomRow>(
    `SELECT ${ROOM_COLUMNS} FROM rooms WHERE is_active ORDER BY name`,
  )

  return result.rows.map(toRoomSummary)
}

/**
 * One active room by id, or null when no active room has that id.
 *
 * An inactive room is treated as absent rather than hidden, so the catalog
 * and this lookup agree about which rooms exist.
 *
 * A malformed id cannot match any room, so the uuid shape is checked before
 * the query rather than letting Postgres raise a cast error.
 */
export async function findActiveRoomById(
  roomId: string,
): Promise<RoomSummary | null> {
  if (!UUID_PATTERN.test(roomId)) {
    return null
  }

  const result = await pool.query<RoomRow>(
    `SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = $1 AND is_active`,
    [roomId],
  )

  return result.rows[0] ? toRoomSummary(result.rows[0]) : null
}

/**
 * Active rooms with no active reservation overlapping the requested window.
 *
 * The overlap test uses the same half-open range, `[start, end)`, as the
 * `reservations_room_id_tstzrange_excl` exclusion constraint, so a room this
 * returns is a room the database will accept a booking for. A reservation
 * ending exactly when the requested window begins does not overlap it.
 *
 * Cancelled and completed reservations are ignored: only `active` rows hold a
 * room, which is also the condition the exclusion constraint is limited to.
 *
 * Operating hours are not applied here. They are campus-local recurring wall
 * clock values, so they are filtered above this layer by
 * `isWithinOperatingHours`.
 *
 * @param startUtc the window's start, as an absolute UTC instant
 * @param endUtc the window's end, as an absolute UTC instant
 */
export async function findRoomsFreeBetween(
  startUtc: string,
  endUtc: string,
): Promise<RoomSummary[]> {
  const result = await pool.query<RoomRow>(
    `SELECT ${ROOM_COLUMNS}
       FROM rooms
      WHERE is_active
        AND NOT EXISTS (
              SELECT 1
                FROM reservations
               WHERE reservations.room_id = rooms.id
                 AND reservations.status = 'active'
                 AND tstzrange(reservations.start_time, reservations.end_time, '[)')
                     && tstzrange($1::timestamptz, $2::timestamptz, '[)')
            )
      ORDER BY name`,
    [startUtc, endUtc],
  )

  return result.rows.map(toRoomSummary)
}

/**
 * Creates a room and returns it.
 *
 * `is_active` is not a parameter: a newly created room is always active, so
 * it reaches the catalog and the availability search straight away (US-13).
 */
export async function insertRoom(room: NewRoomInput): Promise<RoomSummary> {
  const result = await pool.query<RoomRow>(
    `INSERT INTO rooms
       (name, location, capacity, description, amenities, availability_hours, is_active)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, TRUE)
     RETURNING ${ROOM_COLUMNS}`,
    [
      room.name,
      room.location,
      room.capacity,
      room.description,
      room.amenities,
      JSON.stringify(room.availabilityHours),
    ],
  )

  return toRoomSummary(result.rows[0])
}

/** Returns active and inactive rooms for administrator management. */
export async function findAllRooms() {
  const result = await pool.query<AdminRoomRow>(
    `SELECT ${ADMIN_ROOM_COLUMNS_WITH_COUNT}
       FROM rooms
       ${UPCOMING_RESERVATION_COUNTS_JOIN}
      ORDER BY name`,
  )

  return result.rows.map(toAdminRoomSummary)
}

/** Finds a room regardless of whether it is active. */
export async function findRoomById(roomId: string) {
  if (!UUID_PATTERN.test(roomId)) {
    return null
  }

  const result = await pool.query<AdminRoomRow>(
    `SELECT ${ADMIN_ROOM_COLUMNS_WITH_COUNT}
       FROM rooms
       ${UPCOMING_RESERVATION_COUNTS_JOIN}
      WHERE rooms.id = $1`,
    [roomId],
  )

  const row = result.rows[0]

  return row ? toAdminRoomSummary(row) : null
}


/**
 * Updates a room's details without changing its active status.
 * Returns null if the room does not exist.
 */
export async function updateRoom(
  roomId: string,
  room: NewRoomInput,
) {
  if (!UUID_PATTERN.test(roomId)) {
    return null
  }

  const result = await pool.query<RoomRow>(
    `UPDATE rooms
        SET name = $2,
            location = $3,
            capacity = $4,
            description = $5,
            amenities = $6,
            availability_hours = $7::jsonb,
            updated_at = NOW()
      WHERE id = $1
      RETURNING ${ADMIN_ROOM_COLUMNS}`,
    [
      roomId,
      room.name,
      room.location,
      room.capacity,
      room.description,
      room.amenities,
      JSON.stringify(room.availabilityHours),
    ],
  )

  const row = result.rows[0]

  return row
    ? {
        ...toRoomSummary(row),
        isActive: row.is_active,
      }
    : null
}

export type RoomDeactivationResult =
  | { status: 'not_found' }
  | { status: 'blocked'; upcomingActiveReservationCount: number }
  | { status: 'deactivated'; room: RoomSummary & { isActive: boolean } }

/** Deactivates a room with no upcoming active reservations. */
export async function deactivateRoom(roomId: string): Promise<RoomDeactivationResult> {
  if (!UUID_PATTERN.test(roomId)) {
    return { status: 'not_found' }
  }

  const client = await pool.connect()
  let discardClient = false

  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    const { rows: [room] } = await client.query<Pick<RoomRow, 'is_active'>>(
      'SELECT is_active FROM rooms WHERE id = $1 FOR UPDATE',
      [roomId],
    )

    let result: RoomDeactivationResult = { status: 'not_found' }
    if (room?.is_active) {
      // A separate statement sees bookings committed while this transaction waited for the lock.
      const upcomingActiveReservationCount = await countUpcomingActiveReservationsForRoom(roomId, client)
      if (upcomingActiveReservationCount > 0) {
        result = { status: 'blocked', upcomingActiveReservationCount }
      } else {
        const { rows: [updated] } = await client.query<RoomRow>(
          `UPDATE rooms
              SET is_active = FALSE, updated_at = NOW()
            WHERE id = $1
            RETURNING ${ADMIN_ROOM_COLUMNS}`,
          [roomId],
        )
        result = {
          status: 'deactivated',
          room: { ...toRoomSummary(updated), isActive: updated.is_active },
        }
      }
    }

    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      discardClient = true
    }
    throw error
  } finally {
    client.release(discardClient)
  }
}
