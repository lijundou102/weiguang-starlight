import { Router } from 'express'
import { requireAuth } from '../middleware/auth.js'
import { monthlyReviewLimiter } from '../middlewares/rateLimit.js'
import { success } from '../utils/response.js'
import { createMonthlyReview, getProfileOverview } from '../services/profile.service.js'

const router = Router()

router.use(requireAuth)

// GET /api/profile/overview?month=YYYY-MM
router.get('/overview', async (req, res) => {
  success(res, await getProfileOverview(req.user.id, req.query.month))
})

// POST /api/profile/monthly-review（每 IP 每 5 分钟最多 5 次）
router.post('/monthly-review', monthlyReviewLimiter, async (req, res) => {
  success(res, await createMonthlyReview(req.user.id, req.body?.month))
})

export default router
