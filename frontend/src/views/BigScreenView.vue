<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import QRCode from 'qrcode'
import {
  ArrowLeft,
  Compass,
  Maximize2,
  MessageCircle,
  Minimize2,
  Orbit,
  QrCode,
  Sparkles,
  UserRound,
  Volume2,
  VolumeX,
  X,
} from '@lucide/vue'
import StarField from '@/components/StarField.vue'
import BrandLogo from '@/components/BrandLogo.vue'
import { useStarStore } from '@/stores/stars'
import { useUiStore } from '@/stores/ui'
import { playChime } from '@/utils/sound'
import { EMOTION_META, hexAlpha } from '@/utils/format'

const route = useRoute()
const router = useRouter()
const starStore = useStarStore()
const ui = useUiStore()

const field = ref(null)
const isFullscreen = ref(false)
const qrDataUrl = ref('')
const qrLargeDataUrl = ref('')
const qrModalOpen = ref(false)
const spotlightStar = ref(null)
const newConstellationBanner = ref(null)
const commentBubbles = ref([])
const tourActive = ref(false)
const tourDesired = ref(false)
const tourStar = ref(null)
let tourPausedBySpotlight = false

const MAX_QUEUE_LENGTH = 15
const MAX_COMMENT_BUBBLES = 2
const queue = []
const bubbleTimers = new Map()
let processing = false
let spotlightTimer = null
let constellationTimer = null
let mounted = true

const qrTargetUrl = computed(() => {
  const custom = typeof route.query.qrUrl === 'string' && route.query.qrUrl.trim()
  return custom || window.location.origin
})

const spotlightEmotion = computed(() => EMOTION_META[spotlightStar.value?.emotion] ?? { label: '温暖', color: '#FFB86B' })
const tourEmotion = computed(() => EMOTION_META[tourStar.value?.emotion] ?? { label: '温暖', color: '#ebd7a7' })

async function renderQr() {
  try {
    const [small, large] = await Promise.all([
      QRCode.toDataURL(qrTargetUrl.value, {
        width: 176,
        margin: 1,
        color: { dark: '#0b1024', light: '#fff9ee' },
      }),
      QRCode.toDataURL(qrTargetUrl.value, {
        width: 440,
        margin: 2,
        color: { dark: '#0b1024', light: '#fff9ee' },
      }),
    ])
    qrDataUrl.value = small
    qrLargeDataUrl.value = large
  } catch (e) {
    console.warn('[BigScreen] QR render failed:', e)
  }
}

function getDynamicDwellMs(pendingCount) {
  if (pendingCount > 8) return 2200
  if (pendingCount > 3) return 3200
  return 6000
}

async function processQueue() {
  if (processing || !queue.length || !mounted) return
  processing = true

  while (queue.length && mounted) {
    const star = queue.shift()
    const dwellMs = getDynamicDwellMs(queue.length)
    if (tourActive.value) {
      tourPausedBySpotlight = true
      field.value?.stopTour()
    }
    await nextTick()
    field.value?.focusStar(star.id)
    if (star.resonanceTargetId) {
      field.value?.showResonanceArc(star.id, star.resonanceTargetId, dwellMs + 1200)
    }
    playChime('birth')
    spotlightStar.value = star

    await new Promise((resolve) => {
      spotlightTimer = setTimeout(resolve, dwellMs)
    })

    if (!mounted) break
    spotlightStar.value = null
    // 队列还有下一颗时留出 450ms 卡片淡出间隔，否则恢复巡航或回到全景缓慢巡航
    if (queue.length) {
      await new Promise((resolve) => {
        spotlightTimer = setTimeout(resolve, 450)
      })
    } else if (tourDesired.value) {
      tourPausedBySpotlight = false
      field.value?.startTour()
    } else {
      tourPausedBySpotlight = false
      field.value?.resetView()
    }
  }

  processing = false
}

function pushCommentBubble(evt) {
  const comment = evt?.comment
  if (!comment?.id || !mounted) return
  if (commentBubbles.value.some((b) => b.id === comment.id)) return

  const bubble = {
    id: comment.id,
    nickname: comment.author?.nickname || '某同学',
    content: comment.content,
    starId: evt.starId,
  }
  commentBubbles.value.push(bubble)

  // 最多同时堆叠 2 条，超出自动淘汰最旧项
  while (commentBubbles.value.length > MAX_COMMENT_BUBBLES) {
    const oldest = commentBubbles.value.shift()
    if (oldest) {
      clearTimeout(bubbleTimers.get(oldest.id))
      bubbleTimers.delete(oldest.id)
    }
  }

  const tid = setTimeout(() => {
    commentBubbles.value = commentBubbles.value.filter((b) => b.id !== bubble.id)
    bubbleTimers.delete(bubble.id)
  }, 4000)
  bubbleTimers.set(bubble.id, tid)
}

watch(
  () => starStore.lastNewComment,
  (evt) => {
    if (evt?.comment) pushCommentBubble(evt)
  },
)

function onTourChange({ active, currentStar }) {
  tourActive.value = Boolean(active)
  tourStar.value = currentStar || null
  if (!active && !tourPausedBySpotlight) {
    tourDesired.value = false
  }
}

async function toggleTour() {
  if (tourDesired.value || tourActive.value) {
    tourDesired.value = false
    tourPausedBySpotlight = false
    field.value?.stopTour()
    if (!spotlightStar.value) field.value?.resetView()
    return
  }
  if (!starStore.stars.length) return
  tourDesired.value = true
  tourPausedBySpotlight = false
  if (starStore.showConstellations) {
    starStore.showConstellations = false
    starStore.setActiveConstellation(null)
  }
  await nextTick()
  if (!spotlightStar.value) {
    field.value?.startTour()
  }
}

function onKeydown(e) {
  const tag = e.target?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA') return
  if (e.key === 'q' || e.key === 'Q') {
    e.preventDefault()
    qrModalOpen.value = !qrModalOpen.value
  } else if (e.key === 't' || e.key === 'T') {
    e.preventDefault()
    toggleTour()
  } else if (e.key === 'Escape' && qrModalOpen.value) {
    qrModalOpen.value = false
  }
}

watch(
  () => starStore.lastStreamStar,
  (star) => {
    if (!star || star.id == null) return
    if (!queue.some((s) => s.id === star.id) && spotlightStar.value?.id !== star.id) {
      if (queue.length >= MAX_QUEUE_LENGTH) {
        queue.splice(0, queue.length - MAX_QUEUE_LENGTH + 1)
      }
      queue.push(star)
      processQueue()
    }
  },
)

watch(
  () => starStore.lastNewConstellation,
  (c) => {
    if (!c) return
    const prevShow = starStore.showConstellations
    newConstellationBanner.value = c
    starStore.setActiveConstellation(c.id)
    if (!spotlightStar.value) field.value?.focusConstellation(c.id)
    clearTimeout(constellationTimer)
    constellationTimer = setTimeout(() => {
      newConstellationBanner.value = null
      starStore.setActiveConstellation(null)
      if (!prevShow) starStore.showConstellations = false
      if (!spotlightStar.value) field.value?.resetView()
    }, 6500)
  },
)

function onFullscreenChange() {
  isFullscreen.value = Boolean(document.fullscreenElement)
}

async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen()
    else await document.exitFullscreen()
  } catch {
    /* ignore */
  }
}

onMounted(async () => {
  starStore.showConstellations = false
  starStore.clearSelection()
  starStore.connectStream()
  document.addEventListener('fullscreenchange', onFullscreenChange)
  window.addEventListener('keydown', onKeydown)
  await Promise.all([starStore.fetchStars(), starStore.fetchConstellations(), renderQr()])
})

onBeforeUnmount(() => {
  mounted = false
  clearTimeout(spotlightTimer)
  clearTimeout(constellationTimer)
  for (const tid of bubbleTimers.values()) clearTimeout(tid)
  bubbleTimers.clear()
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  window.removeEventListener('keydown', onKeydown)
  starStore.setActiveConstellation(null)
  starStore.disconnectStream()
})
</script>

<template>
  <main class="night-sky relative h-full w-full overflow-hidden select-none">
    <StarField
      ref="field"
      :stars="starStore.stars"
      :selected-id="spotlightStar?.id ?? null"
      :constellations="starStore.constellations"
      :show-constellations="starStore.showConstellations"
      :active-constellation-id="starStore.activeConstellationId"
      @tour-change="onTourChange"
    />

    <!-- 左上角悬停热区：鼠标移入时淡入极轻控制浮条 -->
    <div class="group fixed left-0 top-0 z-40 h-24 w-80 p-5">
      <div
        class="glass flex w-fit items-center gap-1.5 rounded-full px-2 py-1.5 opacity-15 transition duration-300 group-hover:opacity-100"
      >
        <button
          class="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-slate-200 transition hover:bg-white/10 hover:text-white"
          @click="router.push('/')"
        >
          <ArrowLeft class="h-3.5 w-3.5" /> 返回主页
        </button>
        <button
          class="icon-btn h-8 w-8"
          :class="tourActive && 'text-[#ebd7a7]'"
          :title="tourActive ? '退出星海巡航（快捷键 T）' : '开启星海巡航（快捷键 T）'"
          @click="toggleTour"
        >
          <Compass class="h-4 w-4" :class="tourActive && 'animate-spin'" :style="tourActive ? { animationDuration: '7s' } : undefined" />
        </button>
        <button
          class="icon-btn h-8 w-8"
          :class="starStore.showConstellations && 'text-[#ebd7a7]'"
          :title="starStore.showConstellations ? '返回星系模式' : '切换星图模式'"
          @click="starStore.toggleConstellations"
        >
          <Orbit class="h-4 w-4" />
        </button>
        <button
          class="icon-btn h-8 w-8"
          :class="qrModalOpen && 'text-[#ebd7a7]'"
          title="放大二维码（快捷键 Q）"
          @click="qrModalOpen = !qrModalOpen"
        >
          <QrCode class="h-4 w-4" />
        </button>
        <button
          class="icon-btn h-8 w-8"
          :title="isFullscreen ? '退出全屏' : '浏览器全屏'"
          @click="toggleFullscreen"
        >
          <Minimize2 v-if="isFullscreen" class="h-4 w-4" />
          <Maximize2 v-else class="h-4 w-4" />
        </button>
        <button
          class="icon-btn h-8 w-8"
          :title="ui.soundOn ? '关闭音效' : '开启氛围音效'"
          @click="ui.toggleSound"
        >
          <Volume2 v-if="ui.soundOn" class="h-4 w-4 text-amber-100" />
          <VolumeX v-else class="h-4 w-4" />
        </button>
      </div>
    </div>

    <!-- 顶部居中实时横幅 -->
    <header class="pointer-events-none fixed inset-x-0 top-6 z-30 flex flex-col items-center gap-3 px-4">
      <h1 class="flex items-center gap-3 font-serif text-3xl tracking-[0.35em] text-amber-50 drop-shadow-[0_0_24px_rgba(255,214,150,0.45)] sm:text-4xl">
        <BrandLogo :size="40" />
        微光星空
      </h1>
      <div class="glass flex flex-wrap items-center justify-center gap-x-4 gap-y-1 rounded-full px-5 py-2 text-xs text-slate-300 sm:text-sm">
        <span class="flex items-center gap-2">
          <span
            class="h-2 w-2 rounded-full"
            :class="starStore.streamStatus === 'open' ? 'bg-emerald-300 shadow-[0_0_8px_#6ee7b7]' : 'bg-slate-500'"
          />
          已汇聚 <strong class="font-serif text-base tabular-nums text-amber-100">{{ starStore.total }}</strong> 颗微光
        </span>
        <span class="text-white/15">·</span>
        <span>
          今日点亮 <strong class="font-serif text-base tabular-nums text-amber-100">{{ starStore.todayCount }}</strong> 颗
        </span>
        <span class="text-white/15">·</span>
        <span>
          <strong class="font-serif text-base tabular-nums text-amber-100">{{ starStore.constellations.length }}</strong> 座星座
        </span>
        <span class="text-white/15">·</span>
        <span>
          此刻 <strong class="font-serif text-base tabular-nums text-emerald-200">{{ starStore.onlineCount }}</strong> 人同看星空
        </span>
      </div>

      <!-- 新星座诞生柔光横幅 -->
      <Transition name="toast">
        <div
          v-if="newConstellationBanner"
          class="glass mt-1 flex items-center gap-3 rounded-2xl border-amber-200/35 px-5 py-3 text-sm text-amber-50 shadow-[0_0_40px_-8px_rgba(255,214,150,0.6)]"
        >
          <Orbit class="h-5 w-5 text-amber-200" />
          <div>
            <div class="font-serif tracking-wider">新星座「{{ newConstellationBanner.name }}」诞生</div>
            <div class="mt-0.5 max-w-lg text-xs text-slate-300">{{ newConstellationBanner.story }}</div>
          </div>
        </div>
      </Transition>
    </header>

    <!-- 左侧新星聚焦高光卡片（SSE 队列依次滑出 6 秒） -->
    <Transition name="fade">
      <section
        v-if="spotlightStar"
        :key="spotlightStar.id"
        class="glass fixed bottom-10 left-8 z-30 w-[min(460px,calc(100vw-4rem))] rounded-3xl p-7"
        :style="{
          boxShadow: `0 0 90px -24px ${hexAlpha(spotlightEmotion.color, 0.55)}, inset 0 1px 0 rgba(255,255,255,.08)`,
        }"
      >
        <div class="flex items-center gap-2.5">
          <span
            class="chip !px-3 !py-1 !text-xs"
            :style="{ borderColor: hexAlpha(spotlightEmotion.color, 0.45), color: spotlightEmotion.color }"
          >
            <span
              class="h-2.5 w-2.5 rounded-full"
              :style="{ background: spotlightEmotion.color, boxShadow: `0 0 10px ${spotlightEmotion.color}` }"
            />
            刚刚点亮 · {{ spotlightEmotion.label }}
          </span>
          <span v-if="spotlightStar.constellation" class="chip">
            <Orbit class="h-3.5 w-3.5" /> {{ spotlightStar.constellation.name }}
          </span>
          <span
            v-if="spotlightStar.resonanceTargetId"
            class="chip border-[#ebd7a7]/45 bg-[#ebd7a7]/10 text-[#fff1cc]"
          >
            <Sparkles class="h-3 w-3 text-[#ebd7a7]" /> 灵魂共鸣连线
          </span>
        </div>

        <p class="mt-5 font-serif text-2xl leading-relaxed text-slate-50">
          「{{ spotlightStar.content }}」
        </p>

        <div
          v-if="spotlightStar.aiReply"
          class="mt-5 rounded-2xl border-l-2 bg-white/[0.05] px-5 py-4"
          :style="{ borderColor: spotlightEmotion.color }"
        >
          <div class="mb-1.5 flex items-center gap-1.5 text-xs tracking-[0.2em] text-slate-400">
            <Sparkles class="h-3.5 w-3.5" :style="{ color: spotlightEmotion.color }" /> AI 星语回应
          </div>
          <p class="text-base leading-relaxed text-slate-100">{{ spotlightStar.aiReply }}</p>
        </div>

        <div class="mt-5 flex items-center justify-between text-xs text-slate-400">
          <span class="flex items-center gap-1.5">
            <UserRound class="h-3.5 w-3.5 text-amber-200/80" />
            {{ spotlightStar.author?.nickname ?? '校园星友' }}
          </span>
          <span class="tracking-widest text-amber-100/70">WEIGUANG STARLIGHT</span>
        </div>
      </section>
    </Transition>

    <!-- 大屏星海巡航底部电影字幕条（仅在无 SSE 新星聚焦时展示，避开右下角二维码） -->
    <Transition name="fade" mode="out-in">
      <section
        v-if="tourActive && tourStar && !spotlightStar"
        :key="tourStar.id"
        class="glass fixed bottom-10 left-1/2 z-30 w-[min(600px,calc(100vw-24rem))] -translate-x-1/2 rounded-3xl border-[#ebd7a7]/25 bg-slate-950/65 px-6 py-4 shadow-[0_0_64px_-20px_rgba(235,215,167,0.45)] max-lg:left-8 max-lg:w-[min(460px,calc(100vw-4rem))] max-lg:translate-x-0"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span
              class="chip !py-0.5 !text-[11px]"
              :style="{ borderColor: hexAlpha(tourEmotion.color, 0.4), color: tourEmotion.color }"
            >
              <span
                class="h-1.5 w-1.5 rounded-full"
                :style="{ background: tourEmotion.color, boxShadow: `0 0 8px ${tourEmotion.color}` }"
              />
              AI 感受到「{{ tourEmotion.label }}」
            </span>
            <span class="flex items-center gap-1 text-xs text-slate-400">
              <UserRound class="h-3 w-3 text-[#ebd7a7]/80" />
              {{ tourStar.author?.nickname ?? '校园星友' }}
            </span>
          </div>
          <button
            class="flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[11px] text-slate-300 transition hover:bg-white/10 hover:text-white"
            @click="toggleTour"
          >
            <X class="h-3 w-3" /> 退出巡航 (T)
          </button>
        </div>
        <p class="mt-2.5 line-clamp-2 font-serif text-xl leading-relaxed text-slate-50">
          「{{ tourStar.content }}」
        </p>
        <p v-if="tourStar.aiReply" class="mt-2 flex items-start gap-1.5 text-sm leading-relaxed text-slate-200">
          <Sparkles class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#ebd7a7]" />
          <span class="line-clamp-2">{{ tourStar.aiReply }}</span>
        </p>
      </section>
    </Transition>

    <!-- 左下角实时留言柔光气泡（最多同时堆叠 2 条，4 秒自动淡出，绝不遮挡主视觉） -->
    <div
      class="pointer-events-none fixed left-8 z-30 flex max-w-[min(420px,calc(100vw-4rem))] flex-col gap-2 transition-all duration-500"
      :class="spotlightStar ? 'bottom-[348px]' : 'bottom-10'"
    >
      <TransitionGroup name="fade">
        <div
          v-for="b in commentBubbles"
          :key="b.id"
          class="glass flex items-center gap-2.5 rounded-full border-amber-200/20 bg-slate-950/60 px-4 py-2 text-xs text-slate-200 shadow-[0_0_28px_-8px_rgba(235,215,167,0.4)]"
        >
          <MessageCircle class="h-3.5 w-3.5 shrink-0 text-[#ebd7a7]" />
          <span class="truncate">
            <strong class="font-medium text-amber-100">{{ b.nickname }}</strong>
            <span class="text-slate-400"> 回应了一颗星：</span>
            <span class="text-slate-100">{{ b.content }}</span>
          </span>
        </div>
      </TransitionGroup>
    </div>

    <!-- 右下角扫码点亮卡片（点击或按 Q 键一键放大） -->
    <aside
      role="button"
      tabindex="0"
      title="点击或按 Q 放大二维码"
      class="glass fixed bottom-7 right-7 z-30 flex cursor-pointer items-center gap-4 rounded-3xl p-4 transition duration-300 hover:border-[#ebd7a7]/45 hover:shadow-[0_0_36px_-10px_rgba(235,215,167,0.45)]"
      @click="qrModalOpen = true"
      @keydown.enter="qrModalOpen = true"
    >
      <div class="h-28 w-28 shrink-0 overflow-hidden rounded-2xl bg-[#fff9ee] p-1.5 shadow-inner">
        <img v-if="qrDataUrl" :src="qrDataUrl" alt="扫码点亮一颗星" class="h-full w-full object-contain" />
        <div v-else class="flex h-full w-full items-center justify-center text-slate-700">
          <QrCode class="h-8 w-8" />
        </div>
      </div>
      <div class="max-w-40 pr-1">
        <div class="flex items-center gap-1.5 font-serif text-base tracking-wider text-amber-50">
          <Sparkles class="h-4 w-4 text-amber-200" /> 扫码点亮
        </div>
        <p class="mt-1.5 text-xs leading-relaxed text-slate-300">
          扫码写下小善意 · 现场点亮一颗星
        </p>
        <p class="mt-1.5 truncate text-[10px] text-slate-500" :title="qrTargetUrl">{{ qrTargetUrl }}</p>
        <p class="mt-1 text-[10px] tracking-wider text-[#ebd7a7]/70">点击或按 Q 放大二维码</p>
      </div>
    </aside>

    <!-- 居中超大高清二维码毛玻璃蒙层（适配大班阶梯教室后排扫码） -->
    <Transition name="fade">
      <div
        v-if="qrModalOpen"
        class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-6 backdrop-blur-md"
        @click.self="qrModalOpen = false"
      >
        <div
          class="glass relative flex w-full max-w-lg flex-col items-center rounded-[2rem] border-[#ebd7a7]/30 px-8 py-9 text-center shadow-[0_0_120px_-20px_rgba(235,215,167,0.45)]"
        >
          <button
            class="icon-btn absolute right-5 top-5"
            aria-label="关闭二维码"
            @click="qrModalOpen = false"
          >
            <X class="h-5 w-5" />
          </button>

          <div class="flex items-center gap-2 font-serif text-2xl tracking-[0.18em] text-amber-50 sm:text-3xl">
            <Sparkles class="h-6 w-6 text-[#ebd7a7]" />
            微信 / 浏览器扫码点亮此刻的星
          </div>
          <p class="mt-2 text-sm text-slate-300">无需注册 · 写下今天的一件小善意，即刻飞入现场星空</p>

          <div
            class="mt-6 flex h-72 w-72 items-center justify-center overflow-hidden rounded-3xl bg-[#fff9ee] p-4 shadow-[0_0_60px_-10px_rgba(255,244,212,0.55)] sm:h-80 sm:w-80"
          >
            <img
              v-if="qrLargeDataUrl || qrDataUrl"
              :src="qrLargeDataUrl || qrDataUrl"
              alt="大屏扫码点亮"
              class="h-full w-full object-contain"
            />
            <QrCode v-else class="h-20 w-20 text-slate-700" />
          </div>

          <div class="mt-6 max-w-full truncate rounded-full border border-white/10 bg-white/[0.05] px-5 py-2 font-mono text-sm text-[#ebd7a7]">
            {{ qrTargetUrl }}
          </div>
          <p class="mt-3 text-xs tracking-wider text-slate-400">按 Q、Esc 或点击空白处关闭</p>
        </div>
      </div>
    </Transition>
  </main>
</template>
