import { MemoryStore, rateLimiter } from '.'
import { Hono } from '../../hono'

describe('Rate Limiter Middleware', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const ip = (addr: string) => ({ headers: { 'x-forwarded-for': addr } })

  it('allows requests up to the limit, then answers 429', async () => {
    const app = new Hono()
    app.use('*', rateLimiter({ limit: 2, windowMs: 1000 }))
    app.get('/', (c) => c.text('ok'))

    expect((await app.request('/', ip('1.1.1.1'))).status).toBe(200)
    expect((await app.request('/', ip('1.1.1.1'))).status).toBe(200)
    const blocked = await app.request('/', ip('1.1.1.1'))
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Retry-After')).toBe('1')
  })

  it('counts each client separately', async () => {
    const app = new Hono()
    app.use('*', rateLimiter({ limit: 1, windowMs: 1000 }))
    app.get('/', (c) => c.text('ok'))

    expect((await app.request('/', ip('1.1.1.1'))).status).toBe(200)
    expect((await app.request('/', ip('2.2.2.2'))).status).toBe(200)
    expect((await app.request('/', ip('1.1.1.1'))).status).toBe(429)
  })

  it('starts a new window once the old one ends', async () => {
    const app = new Hono()
    app.use('*', rateLimiter({ limit: 1, windowMs: 1000 }))
    app.get('/', (c) => c.text('ok'))

    expect((await app.request('/', ip('1.1.1.1'))).status).toBe(200)
    expect((await app.request('/', ip('1.1.1.1'))).status).toBe(429)
    vi.advanceTimersByTime(1000)
    expect((await app.request('/', ip('1.1.1.1'))).status).toBe(200)
  })

  it('sets RateLimit headers', async () => {
    const app = new Hono()
    app.use('*', rateLimiter({ limit: 3, windowMs: 10_000 }))
    app.get('/', (c) => c.text('ok'))

    const res = await app.request('/', ip('1.1.1.1'))
    expect(res.headers.get('RateLimit-Limit')).toBe('3')
    expect(res.headers.get('RateLimit-Remaining')).toBe('2')
    expect(res.headers.get('RateLimit-Reset')).toBe('10')
  })

  it('omits headers when standardHeaders is false', async () => {
    const app = new Hono()
    app.use('*', rateLimiter({ limit: 3, standardHeaders: false }))
    app.get('/', (c) => c.text('ok'))

    const res = await app.request('/', ip('1.1.1.1'))
    expect(res.headers.get('RateLimit-Limit')).toBeNull()
  })

  it('uses a custom keyGenerator and handler', async () => {
    const app = new Hono()
    app.use(
      '*',
      rateLimiter({
        limit: 1,
        keyGenerator: (c) => c.req.header('x-api-key') ?? 'none',
        handler: (c, info) => c.json({ error: 'slow down', resetAt: info.resetAt }, 429),
      })
    )
    app.get('/', (c) => c.text('ok'))

    const key = { headers: { 'x-api-key': 'k1' } }
    expect((await app.request('/', key)).status).toBe(200)
    const res = await app.request('/', key)
    expect(res.status).toBe(429)
    expect(await res.json()).toMatchObject({ error: 'slow down' })
  })

  it('does not count failed requests with skipFailedRequests', async () => {
    const app = new Hono()
    app.use('*', rateLimiter({ limit: 1, skipFailedRequests: true }))
    app.get('/fail', (c) => c.text('nope', 500))
    app.get('/', (c) => c.text('ok'))

    expect((await app.request('/fail', ip('1.1.1.1'))).status).toBe(500)
    expect((await app.request('/', ip('1.1.1.1'))).status).toBe(200)
    expect((await app.request('/', ip('1.1.1.1'))).status).toBe(429)
  })

  it('accepts a shared store', async () => {
    const store = new MemoryStore()
    const app = new Hono()
    app.use('/a', rateLimiter({ limit: 1, store }))
    app.use('/b', rateLimiter({ limit: 1, store }))
    app.get('/a', (c) => c.text('a'))
    app.get('/b', (c) => c.text('b'))

    expect((await app.request('/a', ip('1.1.1.1'))).status).toBe(200)
    expect((await app.request('/b', ip('1.1.1.1'))).status).toBe(429)
    expect(store.size).toBe(1)
  })

  it('rejects invalid options', () => {
    expect(() => rateLimiter({ limit: 0 })).toThrow('limit must be a positive integer')
    expect(() => rateLimiter({ windowMs: 0 })).toThrow('windowMs must be greater than 0')
  })
})
