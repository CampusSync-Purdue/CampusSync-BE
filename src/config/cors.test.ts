import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import cors from 'cors'
import express from 'express'
import request from 'supertest'
import { getAllowedOrigins, getCorsOptions } from './cors.js'

const originalAllowedOrigins = process.env.CORS_ALLOWED_ORIGINS
const originalOrigin = process.env.CORS_ORIGIN
const originalNodeEnv = process.env.NODE_ENV

afterEach(() => {
  if (originalAllowedOrigins === undefined) {
    delete process.env.CORS_ALLOWED_ORIGINS
  } else {
    process.env.CORS_ALLOWED_ORIGINS = originalAllowedOrigins
  }

  if (originalOrigin === undefined) {
    delete process.env.CORS_ORIGIN
  } else {
    process.env.CORS_ORIGIN = originalOrigin
  }

  if (originalNodeEnv === undefined) {
    delete process.env.NODE_ENV
  } else {
    process.env.NODE_ENV = originalNodeEnv
  }
})

function clearOriginConfiguration() {
  delete process.env.CORS_ALLOWED_ORIGINS
  delete process.env.CORS_ORIGIN
}

function createCorsTestApp() {
  const app = express()
  app.use(cors(getCorsOptions()))
  app.get('/resource', (_request, response) => {
    response.status(200).json({ ok: true })
  })
  return app
}

describe('CORS configuration', () => {
  it('uses the documented local origins by default in development and test', async () => {
    const localOrigins = [
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:5175',
      'http://127.0.0.1:5173',
      'http://127.0.0.1:5174',
      'http://127.0.0.1:5175',
    ]

    for (const environment of ['development', 'test']) {
      clearOriginConfiguration()
      process.env.NODE_ENV = environment
      assert.deepEqual(getAllowedOrigins(), localOrigins)

      const app = createCorsTestApp()
      for (const origin of localOrigins) {
        const response = await request(app).get('/resource').set('Origin', origin)
        assert.equal(response.headers['access-control-allow-origin'], origin)
      }
    }
  })

  it('uses only explicitly configured production origins', async () => {
    process.env.NODE_ENV = 'production'
    delete process.env.CORS_ORIGIN
    process.env.CORS_ALLOWED_ORIGINS =
      'https://campussync.onrender.com, https://admin.campussync.example'

    assert.deepEqual(getAllowedOrigins(), [
      'https://campussync.onrender.com',
      'https://admin.campussync.example',
    ])

    const app = createCorsTestApp()
    const response = await request(app)
      .get('/resource')
      .set('Origin', 'https://campussync.onrender.com')

    assert.equal(response.headers['access-control-allow-origin'], 'https://campussync.onrender.com')
  })

  it('excludes loopback origins unless they are explicitly listed', async () => {
    process.env.NODE_ENV = 'production'
    delete process.env.CORS_ORIGIN
    process.env.CORS_ALLOWED_ORIGINS = 'https://campussync.onrender.com'

    const app = createCorsTestApp()
    for (const origin of [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'https://untrusted.example',
    ]) {
      const response = await request(app).get('/resource').set('Origin', origin)
      assert.equal(response.headers['access-control-allow-origin'], undefined)
    }

    process.env.CORS_ALLOWED_ORIGINS =
      'https://campussync.onrender.com,http://localhost:5173'
    assert.deepEqual(getAllowedOrigins(), [
      'https://campussync.onrender.com',
      'http://localhost:5173',
    ])
  })

  it('fails closed with an actionable error when production has no origin configuration', () => {
    process.env.NODE_ENV = 'production'
    clearOriginConfiguration()

    assert.throws(
      getAllowedOrigins,
      /CORS_ALLOWED_ORIGINS must be configured when NODE_ENV is "production"/,
    )
    assert.throws(createCorsTestApp, /CORS_ALLOWED_ORIGINS must be configured/)
  })

  it('does not fall back to development origins for malformed explicit configuration', () => {
    process.env.NODE_ENV = 'development'
    process.env.CORS_ORIGIN = 'https://legacy.example'

    for (const invalid of [
      '',
      '*',
      'https://valid.example,,https://also-valid.example',
      'http://example.com',
      'https://example.com/path',
    ]) {
      process.env.CORS_ALLOWED_ORIGINS = invalid
      assert.throws(getAllowedOrigins, /CORS_ALLOWED_ORIGINS must contain/)
    }

    delete process.env.CORS_ALLOWED_ORIGINS
    process.env.CORS_ORIGIN = 'https://valid.example,https://also-valid.example'
    assert.throws(getAllowedOrigins, /CORS_ORIGIN must contain one valid origin/)
  })

  it('treats the legacy origin as explicit and gives the canonical setting precedence', () => {
    process.env.NODE_ENV = 'production'
    delete process.env.CORS_ALLOWED_ORIGINS
    process.env.CORS_ORIGIN = 'https://legacy.example'

    assert.deepEqual(getAllowedOrigins(), ['https://legacy.example'])

    process.env.CORS_ALLOWED_ORIGINS = 'https://campussync.onrender.com'
    assert.deepEqual(getAllowedOrigins(), ['https://campussync.onrender.com'])
  })

  it('allows Authorization and Content-Type in OPTIONS preflight requests', async () => {
    process.env.NODE_ENV = 'production'
    delete process.env.CORS_ORIGIN
    process.env.CORS_ALLOWED_ORIGINS = 'https://campussync.onrender.com'

    const response = await request(createCorsTestApp())
      .options('/resource')
      .set('Origin', 'https://campussync.onrender.com')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type')

    assert.equal(response.status, 204)
    assert.equal(
      response.headers['access-control-allow-origin'],
      'https://campussync.onrender.com',
    )
    assert.match(response.headers['access-control-allow-methods'], /POST/)
    assert.match(response.headers['access-control-allow-headers'], /Authorization/i)
    assert.match(response.headers['access-control-allow-headers'], /Content-Type/i)
  })
})
