import type { CorsOptions } from 'cors'

const LOCAL_DEVELOPMENT_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://127.0.0.1:5175',
]

function invalidConfiguration(setting: string): never {
  throw new Error(
    `${setting} must contain ${
      setting === 'CORS_ORIGIN' ? 'one' : 'one or more'
    } valid origins: HTTPS for non-local hosts and HTTP only for localhost or 127.0.0.1. Do not include paths or wildcard origins.`,
  )
}

function parseConfiguredOrigins(configured: string, setting: string): string[] {
  const entries = configured.split(',').map((origin) => origin.trim())

  if (
    entries.length === 0 ||
    entries.some((origin) => origin.length === 0) ||
    (setting === 'CORS_ORIGIN' && entries.length !== 1)
  ) {
    invalidConfiguration(setting)
  }

  return entries.map((origin) => {
    let url: URL

    try {
      url = new URL(origin)
    } catch {
      invalidConfiguration(setting)
    }

    const isHttps = url.protocol === 'https:'
    const isLocalHttp =
      url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
    const isOriginOnly =
      url.pathname === '/' &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password

    if ((!isHttps && !isLocalHttp) || !isOriginOnly) {
      invalidConfiguration(setting)
    }

    return url.origin
  })
}

export function getAllowedOrigins(): string[] {
  const canonical = process.env.CORS_ALLOWED_ORIGINS
  const legacy = process.env.CORS_ORIGIN
  const configured = canonical ?? legacy
  const setting =
    canonical !== undefined ? 'CORS_ALLOWED_ORIGINS' : 'CORS_ORIGIN'

  if (configured !== undefined) {
    return [...new Set(parseConfiguredOrigins(configured, setting))]
  }

  const environment = process.env.NODE_ENV ?? 'development'
  if (environment === 'development' || environment === 'test') {
    return [...LOCAL_DEVELOPMENT_ORIGINS]
  }

  throw new Error(
    `CORS_ALLOWED_ORIGINS must be configured when NODE_ENV is "${environment}". Set it to a comma-separated list of valid origins.`,
  )
}

export function getCorsOptions(): CorsOptions {
  return {
    origin: getAllowedOrigins(),
    methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
  }
}
