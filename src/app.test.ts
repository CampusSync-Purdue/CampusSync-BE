import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import express from 'express'
import request from 'supertest'
import app from './app.js'
import { errorHandler } from './middleware/errorHandler.js'

describe('API request errors', () => {
  it('returns a JSON 404 for an unknown API route', async () => {
    const response = await request(app).get('/api/not-a-route')

    assert.equal(response.status, 404)
    assert.match(response.type, /json/)
    assert.deepEqual(response.body, { message: 'Not found.' })
  })

  it('returns 400 for a missing login body', async () => {
    const response = await request(app).post('/api/auth/login')

    assert.equal(response.status, 400)
    assert.deepEqual(response.body, {
      message: 'Email and password are required.',
    })
  })

  it('returns 400 for null, non-object, or incomplete login input', async () => {
    const invalidBodies = [
      { body: 'null', message: 'Invalid request body.' },
      { body: '[]', message: 'Email and password are required.' },
      {
        body: '{"email":123,"password":true}',
        message: 'Email and password are required.',
      },
      {
        body: '{"email":"student@example.test"}',
        message: 'Email and password are required.',
      },
      {
        body: '{"password":"Password1"}',
        message: 'Email and password are required.',
      },
    ]

    for (const { body, message } of invalidBodies) {
      const response = await request(app)
        .post('/api/auth/login')
        .set('Content-Type', 'application/json')
        .send(body)

      assert.equal(response.status, 400, `expected 400 for ${body}`)
      assert.deepEqual(response.body, {
        message,
      })
    }
  })

  it('returns a safe JSON 400 for malformed JSON', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":')

    assert.equal(response.status, 400)
    assert.match(response.type, /json/)
    assert.deepEqual(response.body, { message: 'Invalid request body.' })
  })

  it('returns a safe JSON 500 for unexpected errors', async () => {
    const errorApp = express()
    errorApp.get('/unexpected', (_request, _response, next) => {
      next(new Error('sensitive database failure'))
    })
    errorApp.use(errorHandler)

    const response = await request(errorApp).get('/unexpected')
    const responseText = JSON.stringify(response.body)

    assert.equal(response.status, 500)
    assert.match(response.type, /json/)
    assert.deepEqual(response.body, { message: 'Internal server error.' })
    assert.ok(!responseText.includes('sensitive database failure'))
  })
})
