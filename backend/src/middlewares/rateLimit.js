import { ErrorCode, fail } from '../utils/response.js'

const RATE_LIMIT_MESSAGE = '操作太频繁啦，请稍作片刻再试'

/**
 * 轻量内存滑动窗口限流中间件（零外部依赖）
 * - 支持 Render 等反向代理（配合 app.set('trust proxy', 1) 读取真实客户端 IP）
 * - 支持 DISABLE_RATE_LIMIT=true 供全链路自动化测试开关使用
 */
export function createRateLimiter({ windowMs, max, keyPrefix = 'rl' }) {
  const buckets = new Map()

  // 定期清理过期记录，防止长时间运行内存增长
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - windowMs
    for (const [key, timestamps] of buckets.entries()) {
      const valid = timestamps.filter((t) => t > cutoff)
      if (valid.length === 0) buckets.delete(key)
      else buckets.set(key, valid)
    }
  }, Math.max(30_000, Math.min(windowMs, 120_000)))
  cleanupTimer.unref?.()

  return function rateLimitMiddleware(req, res, next) {
    if (process.env.DISABLE_RATE_LIMIT === 'true') {
      return next()
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown'
    const key = `${keyPrefix}:${ip}`
    const now = Date.now()
    const cutoff = now - windowMs

    const prev = buckets.get(key) || []
    const valid = prev.filter((t) => t > cutoff)

    if (valid.length >= max) {
      buckets.set(key, valid)
      const retryAfterSec = Math.max(1, Math.ceil((valid[0] + windowMs - now) / 1000))
      res.setHeader('Retry-After', String(retryAfterSec))
      return fail(res, ErrorCode.TOO_MANY_REQUESTS, RATE_LIMIT_MESSAGE, 429)
    }

    valid.push(now)
    buckets.set(key, valid)
    return next()
  }
}

// 预置接口限流策略
export const guestAuthLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 10,
  keyPrefix: 'auth:guest',
})

export const createStarLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 5,
  keyPrefix: 'stars:create',
})

export const createCommentLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 12,
  keyPrefix: 'comments:create',
})

export const monthlyReviewLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 5,
  keyPrefix: 'profile:monthly-review',
})
