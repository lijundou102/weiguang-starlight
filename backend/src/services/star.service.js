import { Prisma } from '@prisma/client'
import prisma from '../lib/prisma.js'
import { analyzeStar, moderateComment, selectResonantStar } from './ai.service.js'
import { assignOrFormConstellation } from './constellation.service.js'
import { broadcast } from './sse.service.js'
import { randomSpherePosition } from '../utils/sphere.js'
import { AppError, ErrorCode } from '../utils/response.js'
import { CRISIS_CARE_MESSAGE, CRISIS_HOTLINES, ENCOURAGEMENT_PRESETS } from '../constants/index.js'

const starInclude = {
  user: { select: { id: true, nickname: true } },
  constellation: { select: { id: true, name: true, themeTag: true } },
  _count: { select: { comments: { where: { status: 'APPROVED' } } } },
}

export function serializeComment(c) {
  return {
    id: c.id,
    starId: c.starId,
    content: c.content,
    createdAt: c.createdAt,
    author: c.user ? { id: c.user.id, nickname: c.user.nickname } : null,
  }
}

/** 统一的星星输出结构（对外不暴露 userId 以外的用户信息） */
export function serializeStar(star) {
  return {
    id: star.id,
    content: star.content,
    aiReply: star.aiReply,
    emotion: star.emotion,
    colorHex: star.colorHex,
    themeTag: star.themeTag,
    posX: star.posX,
    posY: star.posY,
    posZ: star.posZ,
    lightCount: star.lightCount,
    commentCount: star._count?.comments ?? star.commentCount ?? 0,
    status: star.status,
    createdAt: star.createdAt,
    author: star.user ? { id: star.user.id, nickname: star.user.nickname } : null,
    constellation: star.constellation ?? null,
  }
}

export async function listApprovedStars() {
  const stars = await prisma.star.findMany({
    where: { status: 'APPROVED' },
    include: starInclude,
    orderBy: { createdAt: 'asc' },
  })
  return stars.map(serializeStar)
}

/** 单星详情：APPROVED 对所有人可见；其他状态仅作者 / ADMIN 可见。附带 litByMe 与 APPROVED comments */
export async function getStarDetail(starId, viewer) {
  const star = await prisma.star.findUnique({ where: { id: starId }, include: starInclude })
  const canSeeHidden = viewer && (viewer.role === 'ADMIN' || viewer.id === star?.userId)
  if (!star || (star.status !== 'APPROVED' && !canSeeHidden)) {
    throw new AppError(ErrorCode.NOT_FOUND, '星星不存在', 404)
  }

  const [enc, comments] = await Promise.all([
    viewer
      ? prisma.encouragement.findUnique({
          where: { starId_userId: { starId, userId: viewer.id } },
          select: { id: true },
        })
      : null,
    prisma.comment.findMany({
      where: { starId, status: 'APPROVED' },
      include: { user: { select: { id: true, nickname: true } } },
      orderBy: { createdAt: 'asc' },
    }),
  ])

  return {
    ...serializeStar(star),
    litByMe: Boolean(enc),
    commentCount: comments.length,
    comments: comments.map(serializeComment),
  }
}

/** 删除星星：仅作者本人或 ADMIN */
export async function deleteStar(starId, viewer) {
  const star = await prisma.star.findUnique({ where: { id: starId }, select: { id: true, userId: true, status: true } })
  if (!star) throw new AppError(ErrorCode.NOT_FOUND, '星星不存在', 404)
  if (viewer.role !== 'ADMIN' && viewer.id !== star.userId) {
    throw new AppError(ErrorCode.FORBIDDEN, '只能删除自己的星星', 403)
  }
  await prisma.star.delete({ where: { id: starId } })
  if (star.status === 'APPROVED') broadcast('star:remove', { starId })
  return { id: starId }
}

export async function createStar(userId, content) {
  const analysis = await analyzeStar(content)
  const aiFallback = Boolean(analysis.aiFallback)
  const pos = randomSpherePosition()

  // 危机干预分支：留痕入库为 FLAGGED，不进公共星空，不发 SSE，返回守护文案与求助热线
  if (analysis.riskLevel === 'CRISIS') {
    await prisma.star.create({
      data: {
        userId,
        content,
        aiReply: CRISIS_CARE_MESSAGE,
        emotion: analysis.emotion,
        colorHex: analysis.colorHex,
        themeTag: analysis.themeTag,
        ...pos,
        status: 'FLAGGED',
        constellationId: null,
      },
    })
    return {
      blocked: true,
      riskLevel: 'CRISIS',
      careMessage: CRISIS_CARE_MESSAGE,
      hotlines: CRISIS_HOTLINES,
      aiFallback,
    }
  }

  const created = await prisma.star.create({
    data: {
      userId,
      content,
      aiReply: analysis.aiReply,
      emotion: analysis.emotion,
      colorHex: analysis.colorHex,
      themeTag: analysis.themeTag,
      ...pos,
      status: 'APPROVED',
      constellationId: null,
    },
    include: starInclude,
  })

  // 自动归座或满 5 颗触发 AI 新建星座
  const { constellation } = await assignOrFormConstellation(created)
  const serialized = serializeStar({ ...created, constellation })

  // 双星灵魂共鸣匹配（5s 超时 + 本地无缝降级，绝不阻塞发星或抛错）
  const resonance = await findResonantStar(created).catch((err) => {
    console.warn('[star.service] findResonantStar failed silently:', err.message)
    return null
  })

  broadcast('star:new', {
    ...serialized,
    resonanceTargetId: resonance?.star?.id ?? null,
  })
  return { ...serialized, aiFallback, resonance }
}

// ---------------- 双星灵魂共鸣（多维特征预筛 + AI 精选） ----------------

const STOP_CHARS = new Set(
  '的了在我是有也很和就都一个这那啊呢吧吗呀着过到说看把被给让会要能去来又还很太真好吗，。！？、；：""\'\'（）()【】[]…—-~～· \t\n\r'.split(''),
)

function extractTokens(text = '') {
  const cleaned = String(text)
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]/g, '')
  const tokens = new Set()
  for (const m of cleaned.match(/[a-z0-9]{2,}/g) || []) tokens.add(m)
  const zh = cleaned.replace(/[a-z0-9]/g, '')
  for (let i = 0; i < zh.length - 1; i++) {
    const a = zh[i]
    const b = zh[i + 1]
    if (!STOP_CHARS.has(a) && !STOP_CHARS.has(b)) {
      tokens.add(a + b)
    }
  }
  return tokens
}

function scoreCandidate(source, sourceTokens, candidate, recencyRank, totalCount) {
  let score = 0
  if (source.themeTag && source.themeTag === candidate.themeTag) score += 38
  if (source.emotion && source.emotion === candidate.emotion) score += 26

  const candTokens = extractTokens(candidate.content)
  if (sourceTokens.size > 0 && candTokens.size > 0) {
    let overlap = 0
    for (const tk of sourceTokens) {
      if (candTokens.has(tk)) overlap += 1
    }
    const union = sourceTokens.size + candTokens.size - overlap
    const jaccard = union > 0 ? overlap / union : 0
    score += Math.min(30, overlap * 9 + jaccard * 20)
  }

  const recencyBonus = totalCount > 1 ? ((totalCount - recencyRank) / totalCount) * 6 : 3
  score += recencyBonus
  return score
}

/**
 * 为指定星星寻找最契合的共鸣双星：
 * - 查询最近 25 颗非本星 APPROVED 星星（优先其他作者，全库仅同一作者时回退）
 * - 多维特征打分取 Top 5，再交由 AI（5s 超时 + 本地降级）选出最佳 1 颗
 */
export async function findResonantStar(sourceStar) {
  if (!sourceStar?.id) return null

  const recent = await prisma.star.findMany({
    where: {
      status: 'APPROVED',
      id: { not: sourceStar.id },
    },
    include: {
      user: { select: { id: true, nickname: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 25,
  })
  if (!recent.length) return null

  const otherUsers = sourceStar.userId != null ? recent.filter((s) => s.userId !== sourceStar.userId) : recent
  const pool = otherUsers.length ? otherUsers : recent

  const sourceTokens = extractTokens(sourceStar.content)
  const scored = pool
    .map((cand, idx) => ({
      ...cand,
      _score: scoreCandidate(sourceStar, sourceTokens, cand, idx, pool.length),
    }))
    .sort((a, b) => b._score - a._score)

  const top5 = scored.slice(0, 5)
  const picked = await selectResonantStar(sourceStar, top5)
  if (!picked) return null

  const target = top5.find((c) => c.id === picked.targetStarId) || top5[0]
  return {
    star: {
      id: target.id,
      content: target.content,
      emotion: target.emotion,
      colorHex: target.colorHex,
      themeTag: target.themeTag,
      authorNickname: target.user?.nickname || '匿名星旅',
      createdAt: target.createdAt,
    },
    similarityScore: picked.similarityScore,
    reason: picked.reason,
  }
}

export async function getStarResonance(starId) {
  const star = await prisma.star.findUnique({
    where: { id: starId },
    include: { user: { select: { id: true, nickname: true } } },
  })
  if (!star || star.status !== 'APPROVED') {
    throw new AppError(ErrorCode.NOT_FOUND, '星星不存在', 404)
  }
  return findResonantStar(star)
}

export async function encourageStar(userId, starId, presetId) {
  const preset = ENCOURAGEMENT_PRESETS.find((p) => p.id === presetId)
  if (!preset) {
    throw new AppError(ErrorCode.BAD_REQUEST, 'presetId 无效，仅支持预设鼓励语', 400, {
      presets: ENCOURAGEMENT_PRESETS,
    })
  }

  let txResult
  try {
    txResult = await prisma.$transaction(async (tx) => {
      const star = await tx.star.findUnique({ where: { id: starId }, select: { id: true, status: true } })
      if (!star || star.status !== 'APPROVED') {
        throw new AppError(ErrorCode.NOT_FOUND, '星星不存在', 404)
      }

      const existed = await tx.encouragement.findUnique({
        where: { starId_userId: { starId, userId } },
        select: { id: true },
      })
      if (existed) {
        throw new AppError(ErrorCode.CONFLICT, '你已经点亮过这颗星星啦', 409)
      }

      const encouragement = await tx.encouragement.create({
        data: { starId, userId, presetText: preset.text },
      })
      const updated = await tx.star.update({
        where: { id: starId },
        data: { lightCount: { increment: 1 } },
        select: { lightCount: true },
      })
      return { encouragement, updated }
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new AppError(ErrorCode.CONFLICT, '你已经点亮过这颗星星啦', 409)
    }
    throw err
  }

  const { encouragement, updated } = txResult
  const payload = {
    starId,
    lightCount: updated.lightCount,
    encouragement: { id: encouragement.id, presetText: encouragement.presetText, createdAt: encouragement.createdAt },
  }
  // 严格在原子事务成功提交之后再触发 SSE 广播，杜绝脏广播或计数偏差
  broadcast('star:light', { starId, lightCount: updated.lightCount })
  return payload
}

// ---------------- 星语回响（实时留言） ----------------

export async function createComment(userId, starId, content) {
  const star = await prisma.star.findUnique({ where: { id: starId }, select: { id: true, status: true } })
  if (!star || star.status !== 'APPROVED') {
    throw new AppError(ErrorCode.NOT_FOUND, '星星不存在', 404)
  }

  const { decision, aiFallback: rawFallback } = await moderateComment(content)
  const aiFallback = Boolean(rawFallback)

  if (decision === 'CRISIS') {
    await prisma.comment.create({ data: { starId, userId, content, status: 'FLAGGED' } })
    return {
      blocked: true,
      riskLevel: 'CRISIS',
      careMessage: CRISIS_CARE_MESSAGE,
      hotlines: CRISIS_HOTLINES,
      aiFallback,
    }
  }

  if (decision === 'UNFRIENDLY') {
    await prisma.comment.create({ data: { starId, userId, content, status: 'FLAGGED' } })
    return {
      blocked: true,
      riskLevel: 'UNFRIENDLY',
      message: '这片星空希望保持温柔，换一句更友善的话再发吧',
      aiFallback,
    }
  }

  const created = await prisma.comment.create({
    data: { starId, userId, content, status: 'APPROVED' },
    include: { user: { select: { id: true, nickname: true } } },
  })
  const commentCount = await prisma.comment.count({ where: { starId, status: 'APPROVED' } })
  const comment = serializeComment(created)

  broadcast('star:comment', { starId, comment, commentCount })
  return { comment, commentCount, aiFallback }
}

export async function deleteComment(starId, commentId, viewer) {
  const comment = await prisma.comment.findUnique({
    where: { id: commentId },
    include: { star: { select: { userId: true } } },
  })
  if (!comment || comment.starId !== starId) {
    throw new AppError(ErrorCode.NOT_FOUND, '留言不存在', 404)
  }
  const canDelete =
    viewer.role === 'ADMIN' || comment.userId === viewer.id || comment.star?.userId === viewer.id
  if (!canDelete) {
    throw new AppError(ErrorCode.FORBIDDEN, '无权删除该留言', 403)
  }

  await prisma.comment.delete({ where: { id: commentId } })
  const commentCount = await prisma.comment.count({ where: { starId, status: 'APPROVED' } })
  if (comment.status === 'APPROVED') {
    broadcast('star:comment:remove', { starId, commentId, commentCount })
  }
  return { id: commentId, starId, commentCount }
}
