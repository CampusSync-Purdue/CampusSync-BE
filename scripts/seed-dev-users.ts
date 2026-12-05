import 'dotenv/config'
import bcrypt from 'bcryptjs'
import { eq } from 'drizzle-orm'
import { pool } from '../src/config/database.js'
import { db } from '../src/db/index.js'
import { users } from '../src/db/schema.js'

/*
 * Local-only sign-ins, so a developer can look at the signed-in pages without
 * inventing an account or reusing the bootstrap administrator's password.
 *
 * These passwords are deliberately in the repository: they are worth nothing
 * outside a local database. Never run this against a deployed environment —
 * it refuses to run unless DATABASE_URL points at localhost.
 */
const DEV_USERS = [
  {
    name: 'Dev Admin',
    email: 'dev.admin@campussync.test',
    password: 'DevAdmin!2345',
    role: 'admin' as const,
  },
  {
    name: 'Dev Student',
    email: 'dev.student@campussync.test',
    password: 'DevStudent!2345',
    role: 'user' as const,
  },
]

function isLocalDatabase(url: string | undefined): boolean {
  if (!url) {
    return false
  }

  try {
    const { hostname } = new URL(url)

    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  } catch {
    return false
  }
}

async function seedDevUsers(): Promise<void> {
  if (!isLocalDatabase(process.env.DATABASE_URL)) {
    throw new Error(
      'seed-dev-users only runs against a local database. DATABASE_URL must point at localhost.',
    )
  }

  try {
    for (const devUser of DEV_USERS) {
      const passwordHash = await bcrypt.hash(devUser.password, 12)

      const [existing] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, devUser.email))
        .limit(1)

      if (existing) {
        // Reset the password and role so a stale row cannot lock anyone out.
        await db
          .update(users)
          .set({ passwordHash, role: devUser.role, name: devUser.name })
          .where(eq(users.id, existing.id))

        console.log(`Updated ${devUser.role}: ${devUser.email}`)
        continue
      }

      await db.insert(users).values({
        name: devUser.name,
        email: devUser.email,
        passwordHash,
        role: devUser.role,
      })

      console.log(`Created ${devUser.role}: ${devUser.email}`)
    }
  } finally {
    await pool.end()
  }
}

await seedDevUsers()
