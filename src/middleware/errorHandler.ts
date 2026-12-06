import type { ErrorRequestHandler } from 'express'
import { writeLog } from '../services/loggerService.js'

interface HttpError extends Error {
  status?: number
  statusCode?: number
  type?: string
}

function getStatusCode(error: HttpError): number {
  const statusCode = error.statusCode ?? error.status

  return typeof statusCode === 'number' &&
    Number.isInteger(statusCode) &&
    statusCode >= 400 &&
    statusCode < 500
    ? statusCode
    : 500
}

function getSafeMessage(statusCode: number): string {
  switch (statusCode) {
    case 400:
      return 'Invalid request body.'
    case 401:
      return 'Authentication is required.'
    case 403:
      return 'You do not have permission to access this resource.'
    case 404:
      return 'Not found.'
    case 409:
      return 'The request conflicts with existing data.'
    default:
      return statusCode < 500 ? 'Invalid request.' : 'Internal server error.'
  }
}

/**
 * Global error handler. It logs diagnostic error details but returns only a
 * safe message to clients. Request bodies and headers are never logged.
 */
export const errorHandler: ErrorRequestHandler = (error: HttpError, request, response, next) => {
  const statusCode = getStatusCode(error)
  const isMalformedJson = error.type === 'entity.parse.failed'

  writeLog(
    {
      level: 'error',
      timestamp: new Date().toISOString(),
      method: request.method,
      path: request.path,
      statusCode,
      errorName: error.name,
      errorMessage: isMalformedJson ? 'Malformed JSON request body.' : error.message,
      stack: isMalformedJson ? undefined : error.stack,
      headersAlreadySent: response.headersSent,
    },
    true,
  )

  if (response.headersSent) {
    next(error)
    return
  }

  response.status(statusCode).json({ message: getSafeMessage(statusCode) })
}
