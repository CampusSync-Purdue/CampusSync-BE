import cors from 'cors'
import express from 'express'
import { getCorsOptions } from './config/cors.js'
import { errorHandler } from './middleware/errorHandler.js'
import { requestLogger } from './middleware/requestLogger.js'
import authRoutes from './routes/authRoutes.js'
import authSessionRoutes from './routes/auth.routes.js'
import reservationRoutes from './routes/reservationRoutes.js'
import roomRoutes from './routes/roomRoutes.js'

const app = express()

// Render runs the API behind one reverse proxy that sets X-Forwarded-For.
// Trusting exactly one hop lets express-rate-limit see each client's real IP
// without letting clients spoof it. Local development has no proxy, so the
// setting stays off outside production.
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1)
}

app.use(requestLogger)
app.use(cors(getCorsOptions()))

app.use(express.json())
// Registration (POST /api/auth/register) and session endpoints
// (login, logout, /me) both mount under /api/auth.
app.use('/api/auth', authRoutes)
app.use('/api/auth', authSessionRoutes)
app.use('/api/rooms', roomRoutes)
app.use('/api/reservations', reservationRoutes)

app.get('/api/health', (_request, response) => {
  response.status(200).json({
    status: 'ok',
    message: 'CampusSync API is running',
  })
})

app.use('/api', (_request, response) => {
  response.status(404).json({
    message: 'Not found.',
  })
})

app.use(errorHandler)

export default app
