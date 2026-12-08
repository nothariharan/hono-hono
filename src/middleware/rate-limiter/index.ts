/**
 * @module
 * Rate Limiter Middleware for Hono.
 */

import type { Context } from '../../context'
import { HTTPException } from '../../http-exception'
import type { MiddlewareHandler } from '../../types'

export type RateLimitInfo = {
  limit: number
  remaining: number
  resetAt: number
}

export interface RateLimitStore {
  /**
   * Count one hit for `key` and return the state of its current window.
   */
  increment(key: string, windowMs: number): Promise<{ count: number; resetAt: number }>
  /**
   * Undo one hit for `key`, used by `skipFailedRequests`.
   */
  decrement(key: string): Promise<void>
}

type WindowEntry = { count: number; resetAt: number }

/**
 * Fixed-window store kept in process memory. Good for a single instance;
 * use a shared store (Redis, KV, Durable Objects) when running several.
 */
export class MemoryStore implements RateLimitStore {
  #windows = new Map<string, WindowEntry>()

  async increment(key: string, windowMs: number): Promise<WindowEntry> {
    const now = Date.now()
    const entry = this.#windows.get(key)
    if (!entry || entry.resetAt <= now) {
      const fresh = { count: 1, resetAt: now + windowMs }
      this.#windows.set(key, fresh)
      return { ...fresh }
    }
    entry.count++
    return { ...entry }
  }

  async decrement(key: string): Promise<void> {
    const entry = this.#windows.get(key)
    if (entry && entry.count > 0) {
      entry.count--
    }
  }

  get size(): number {
    return this.#windows.size
  }
}

export type RateLimiterOptions = {
  /** Length of one window in milliseconds. Default: 60_000. */
  windowMs?: number
  /** Requests allowed per key in one window. Default: 60. */
  limit?: number
  /** Derives the key a request is counted under. Defaults to the client IP. */
  keyGenerator?: (c: Context) => string | Promise<string>
  /** Where hits are counted. Default: a new `MemoryStore`. */
  store?: RateLimitStore
  /** Send `RateLimit-*` headers on every response. Default: true. */
  standardHeaders?: boolean
  /** Don't count requests that end with a status >= 400. Default: false. */
  skipFailedRequests?: boolean
  /** Response for a request over the limit. Default: 429 with `Retry-After`. */
  handler?: (c: Context, info: RateLimitInfo) => Response | Promise<Response>
}

const defaultKeyGenerator = (c: Context): string => {
  const forwarded = c.req.header('x-forwarded-for')
  if (forwarded) {
    return forwarded.split(',')[0].trim()
  }
  return c.req.header('x-real-ip') ?? 'anonymous'
}

const secondsUntil = (resetAt: number): number =>
  Math.max(0, Math.ceil((resetAt - Date.now()) / 1000))

/**
 * Rate Limiter Middleware for Hono.
 *
 * Counts requests per key in fixed windows and answers 429 once a key goes
 * over `limit` in the current window.
 *
 * @param {RateLimiterOptions} [options] - The options for the rate limiter.
 * @returns {MiddlewareHandler} The middleware handler function.
 *
 * @example
 * ```ts
 * const app = new Hono()
 *
 * app.use(
 *   '/api/*',
 *   rateLimiter({
 *     windowMs: 60_000,
 *     limit: 100,
 *   })
 * )
 * ```
 */
export const rateLimiter = (options: RateLimiterOptions = {}): MiddlewareHandler => {
  const windowMs = options.windowMs ?? 60_000
  const limit = options.limit ?? 60
  const keyGenerator = options.keyGenerator ?? defaultKeyGenerator
  const store = options.store ?? new MemoryStore()
  const standardHeaders = options.standardHeaders ?? true

  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error('rateLimiter: limit must be a positive integer')
  }
  if (!(windowMs > 0)) {
    throw new Error('rateLimiter: windowMs must be greater than 0')
  }

  return async function rateLimiter(c, next) {
    const key = await keyGenerator(c)
    const { count, resetAt } = await store.increment(key, windowMs)
    const info: RateLimitInfo = {
      limit,
      remaining: Math.max(0, limit - count),
      resetAt,
    }

    if (count > limit) {
      if (options.handler) {
        c.res = await options.handler(c, info)
      } else {
        const res = new Response('Too Many Requests', { status: 429 })
        res.headers.set('Retry-After', String(secondsUntil(resetAt)))
        throw new HTTPException(429, { res })
      }
    } else {
      await next()
      if (options.skipFailedRequests && c.res.status >= 400) {
        await store.decrement(key)
        info.remaining = Math.min(limit, info.remaining + 1)
      }
    }

    if (standardHeaders) {
      c.res.headers.set('RateLimit-Limit', String(info.limit))
      c.res.headers.set('RateLimit-Remaining', String(info.remaining))
      c.res.headers.set('RateLimit-Reset', String(secondsUntil(info.resetAt)))
    }
  }
}
