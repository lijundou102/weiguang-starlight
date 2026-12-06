import { ErrorCode, fail } from '../utils/response.js'

const RATE_LIMIT_MESSAGE = '操作太频繁啦，请稍作片刻再试'

/**
 * 轻量内存滑动窗口限流中间件（零外部依赖）
 * - 支持 Render 等反向代理（配合 app.set('trust proxy', 1) 读取真实客户端 IP）
 * - 支持自定义 keyGenerator：已鉴权接口按 req.user.id 限流，避免阶梯教室校园网同出口 IP 互相误杀
 * - 支持 DISABLE_RATE_LIMIT=true 供全链路自动化测试开关使用
 */
const defaultIpKey = (req) => req.ip || req.socket?.remoteAddress || 'unknown'

export const userOrIpKeyGenerator = (req) =>
  req.user?.id != null ? `u:${req.user.id}` : `ip:${defaultIpKey(req)}`

export function createRateLimiter({ windowMs, max, keyPrefix = 'rl', keyGenerator = defaultIpKey }) {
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

    const identity = keyGenerator(req) || defaultIpKey(req)
    const key = `${keyPrefix}:${identity}`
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
// 阶梯教室大班现场百人共用校园网出口 IP 扫码，放宽访客快登至每 10 分钟 120 次
export const guestAuthLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 120,
  keyPrefix: 'auth:guest',
})

// 以下已鉴权写入与 AI 接口均按 req.user.id 限流（未登录才回退 IP），杜绝校园网同 IP 误杀
export const createStarLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 5,
  keyPrefix: 'stars:create',
  keyGenerator: userOrIpKeyGenerator,
})

export const createCommentLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 12,
  keyPrefix: 'comments:create',
  keyGenerator: userOrIpKeyGenerator,
})

export const monthlyReviewLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 5,
  keyPrefix: 'profile:monthly-review',
  keyGenerator: userOrIpKeyGenerator,
})
