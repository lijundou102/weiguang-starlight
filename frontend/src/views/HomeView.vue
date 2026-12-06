<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Compass, Eye, ListChecks, LoaderCircle, Sparkles, UserRound, X } from '@lucide/vue'
import StarField from '@/components/StarField.vue'
import TopBar from '@/components/TopBar.vue'
import StarCard from '@/components/StarCard.vue'
import AuthModal from '@/components/AuthModal.vue'
import ComposeModal from '@/components/ComposeModal.vue'
import ReceiptCard from '@/components/ReceiptCard.vue'
import CareModal from '@/components/CareModal.vue'
import ConstellationDrawer from '@/components/ConstellationDrawer.vue'
import MicroActionDrawer from '@/components/MicroActionDrawer.vue'
import ToastHost from '@/components/ToastHost.vue'
import { useAuthStore } from '@/stores/auth'
import { useStarStore } from '@/stores/stars'
import { useMicroActionStore } from '@/stores/microActions'
import { useUiStore } from '@/stores/ui'
import { playChime } from '@/utils/sound'
import { EMOTION_META, hexAlpha } from '@/utils/format'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const starStore = useStarStore()
const microStore = useMicroActionStore()
const ui = useUiStore()

const ONBOARD_STORAGE_KEY = 'weiguang_onboarded'

const field = ref(null)
const receipt = ref(null)
const showColdStartHint = ref(false)
const showOnboardHint = ref(false)
const tourActive = ref(false)
const tourStar = ref(null)

const tourEmotion = computed(() => EMOTION_META[tourStar.value?.emotion] ?? { label: '温暖', color: '#ebd7a7' })

let receiptTimer = null
let coldStartTimer = null
let onboardTimer = null
let unmounted = false

function dismissOnboard() {
  showOnboardHint.value = false
  clearTimeout(onboardTimer)
  window.removeEventListener('pointerdown', dismissOnboard)
  window.removeEventListener('wheel', dismissOnboard)
}

function maybeTriggerOnboard() {
  if (unmounted) return
  try {
    if (localStorage.getItem(ONBOARD_STORAGE_KEY)) return
    localStorage.setItem(ONBOARD_STORAGE_KEY, '1')
  } catch {
    return
  }
  showOnboardHint.value = true
  onboardTimer = setTimeout(dismissOnboard, 5000)
  window.addEventListener('pointerdown', dismissOnboard, { passive: true, once: true })
  window.addEventListener('wheel', dismissOnboard, { passive: true, once: true })
}

async function fetchStarsWithRetry(maxRetries = 2) {
  let lastErr = null
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (unmounted) return
    let timeoutId
    try {
      await Promise.race([
        starStore.fetchStars(),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('服务唤醒超时')), 22000)
        }),
      ])
      return
    } catch (err) {
      lastErr = err
      if (attempt < maxRetries && !unmounted) {
        await new Promise((r) => setTimeout(r, 1500))
      }
    } finally {
      clearTimeout(timeoutId)
    }
  }
  throw lastErr
}

async function applyFocusQuery() {
  const focusId = Number(route.query.focus)
  if (!Number.isInteger(focusId) || focusId <= 0) return
  if (!starStore.stars.some((s) => s.id === focusId)) return
  await nextTick()
  field.value?.focusStar(focusId)
  starStore.select(focusId).catch(() => {})
  router.replace({ path: '/', query: {} })
}

onMounted(async () => {
  if (!starStore.loaded) {
    coldStartTimer = setTimeout(() => {
      if (!starStore.loaded && !unmounted) showColdStartHint.value = true
    }, 3000)
  }

  const authPromise = auth.init().catch(() => {})
  starStore.connectStream()

  try {
    await fetchStarsWithRetry(2)
    clearTimeout(coldStartTimer)
    showColdStartHint.value = false
    maybeTriggerOnboard()

    await Promise.all([
      authPromise,
      starStore.fetchConstellations().catch(() => {}),
      starStore.fetchPresets().catch(() => {}),
      microStore.fetchToday().catch(() => {}),
    ])
    await applyFocusQuery()
  } catch (e) {
    clearTimeout(coldStartTimer)
    showColdStartHint.value = false
    if (!unmounted) ui.toast(`星空加载失败：${e.message}`, 'error', 5000)
  }
})

onBeforeUnmount(() => {
  unmounted = true
  starStore.disconnectStream()
  clearTimeout(receiptTimer)
  clearTimeout(coldStartTimer)
  dismissOnboard()
})

// 账号切换：重置「已点亮」记录，刷新当前选中星与今日微行动完成态
watch(
  () => auth.user?.id,
  () => {
    starStore.resetLit()
    if (starStore.selectedId != null) starStore.refreshSelected().catch(() => {})
    microStore.fetchToday().catch(() => {})
  },
)

// 取消选中（关闭卡片 / 星星被删除）时相机回到全景
watch(
  () => starStore.selectedId,
  (id, old) => {
    if (id == null && old != null && !receipt.value) field.value?.resetView()
  },
)

// 他人发布的新星：轻提示
watch(
  () => starStore.lastStreamStar,
  (star) => {
    if (star && star.author?.id !== auth.user?.id) ui.toast(`✨ ${star.author?.nickname ?? '有人'} 点亮了一颗新星`)
  },
)

// SSE 收到新星座诞生
watch(
  () => starStore.lastNewConstellation,
  (c) => {
    if (c) ui.toast(`🌌 新星座「${c.name}」在夜空中诞生了！`, 'success', 4000)
  },
)

function onSelect(id) {
  ui.constellationOpen = false
  playChime('select')
  starStore.select(id).catch((e) => ui.toast(e.message, 'error'))
}

function onBlank() {
  if (starStore.selectedId != null) starStore.clearSelection()
}

function openCompose() {
  if (auth.isLoggedIn) ui.composeOpen = true
  else ui.openAuth('guest', () => (ui.composeOpen = true))
}

async function onPublished(star) {
  ui.composeOpen = false
  starStore.clearSelection()
  await nextTick()
  field.value?.focusStar(star.id)
  if (star.resonance?.star?.id) {
    field.value?.showResonanceArc(star.id, star.resonance.star.id, 14000)
  }
  playChime('birth')
  clearTimeout(receiptTimer)
  receiptTimer = setTimeout(() => (receipt.value = star), 1700)
}

function onShowResonanceArc({ fromId, toId }) {
  if (fromId != null && toId != null) {
    field.value?.showResonanceArc(fromId, toId, 12000)
  }
}

async function onFlyToResonantStar(targetStarId) {
  if (!targetStarId) return
  clearTimeout(receiptTimer)
  receipt.value = null
  if (!starStore.stars.some((s) => s.id === targetStarId)) {
    await starStore.fetchStars({ silent: true }).catch(() => {})
  }
  await nextTick()
  playChime('select')
  field.value?.focusStar(targetStarId)
  starStore.select(targetStarId).catch((e) => ui.toast(e.message, 'error'))
}

function onBlocked(payload) {
  // 高危危机拦截：不播放欢快星铃、不触发飞入动画，弹出沉静的微光守护卡片
  ui.openCare(payload)
}

function onFocusConstellation(id) {
  if (id == null) field.value?.resetView()
  else field.value?.focusConstellation(id)
}

function onSelectConstellationLabel(id) {
  starStore.clearSelection()
  starStore.setActiveConstellation(id)
  ui.constellationOpen = true
  field.value?.focusConstellation(id)
}

function onTourChange({ active, currentStar }) {
  tourActive.value = Boolean(active)
  tourStar.value = currentStar || null
}

async function toggleTour() {
  if (tourActive.value) {
    field.value?.stopTour()
    field.value?.resetView()
    return
  }
  if (!starStore.stars.length) {
    ui.toast('星空还在汇聚微光，稍后再开启巡航', 'info')
    return
  }
  starStore.clearSelection()
  ui.constellationOpen = false
  ui.microActionOpen = false
  if (starStore.showConstellations) {
    starStore.showConstellations = false
    starStore.setActiveConstellation(null)
  }
  await nextTick()
  field.value?.startTour()
}

function exitTour() {
  field.value?.stopTour()
  field.value?.resetView()
}

async function openTourStarCard() {
  const id = tourStar.value?.id
  if (!id) return
  field.value?.stopTour()
  await nextTick()
  field.value?.focusStar(id)
  starStore.select(id).catch((e) => ui.toast(e.message, 'error'))
}

function closeReceipt() {
  receipt.value = null
  field.value?.resetView()
}
</script>

<template>
  <main class="night-sky relative h-full w-full overflow-hidden">
    <StarField
      ref="field"
      :stars="starStore.stars"
      :selected-id="starStore.selectedId"
      :constellations="starStore.constellations"
      :show-constellations="starStore.showConstellations"
      :active-constellation-id="starStore.activeConstellationId"
      @select="onSelect"
      @blank="onBlank"
      @select-constellation="onSelectConstellationLabel"
      @tour-change="onTourChange"
    />

    <TopBar :tour-active="tourActive" @toggle-tour="toggleTour" />

    <!-- 左侧轻巧悬浮入口：每日微行动 -->
    <button
      v-if="!ui.microActionOpen"
      class="glass fixed left-4 top-28 z-30 flex items-center gap-2 rounded-full px-3.5 py-2 text-xs text-slate-200 transition hover:border-amber-200/40 hover:text-amber-50 sm:left-7 sm:top-28"
      @click="ui.microActionOpen = true"
    >
      <ListChecks class="h-3.5 w-3.5 text-amber-200" />
      <span>每日微行动</span>
      <span class="rounded-full bg-white/10 px-1.5 py-0.5 text-[11px] tabular-nums text-amber-100">
        {{ microStore.completedCount }}/{{ microStore.totalCount }}
      </span>
    </button>

    <Transition name="fade">
      <p
        v-if="!starStore.loaded"
        class="pointer-events-none absolute inset-x-0 top-1/2 text-center font-serif text-sm tracking-[0.3em] text-slate-400"
      >
        正在点亮星空…
      </p>
    </Transition>

    <!-- 底部操作区（巡航模式时让位给电影字幕条） -->
    <div
      v-if="!tourActive"
      class="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex flex-col items-center gap-3 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] sm:pb-8"
      :class="(starStore.selectedId != null || ui.constellationOpen || ui.microActionOpen) && 'max-md:hidden'"
    >
      <!-- Render 冷启动友好唤醒呼吸胶囊（超过 3 秒未返回时柔和浮现） -->
      <Transition name="fade">
        <div
          v-if="showColdStartHint && !starStore.loaded"
          class="glass flex animate-pulse items-center gap-2 rounded-full border-amber-200/25 px-4 py-2 text-xs tracking-wider text-amber-100/90 shadow-lg"
        >
          <LoaderCircle class="h-3.5 w-3.5 animate-spin text-amber-200" />
          <span>正在唤醒云端微光服务，首次启动约需 20–40 秒…</span>
        </div>
      </Transition>

      <!-- 首次访问 5 秒极简轻引导（仅展示一次，点击或拖动立即淡出） -->
      <Transition name="fade">
        <div
          v-if="showOnboardHint && starStore.loaded"
          class="glass rounded-full border-white/10 px-4 py-1.5 text-center text-[11px] tracking-wider text-amber-50/85 shadow-sm sm:text-xs"
        >
          拖动旋转星系 · 点击星芒阅读故事 · 点下方点亮你的微光
        </div>
      </Transition>

      <button
        class="light-btn pointer-events-auto flex items-center gap-2 rounded-full px-7 py-3.5 font-serif text-[15px] tracking-[0.2em] text-slate-900 transition active:scale-95"
        @click="openCompose"
      >
        <Sparkles class="h-4 w-4" />
        点亮一颗星
      </button>
      <p class="select-none text-[11px] tracking-wider text-slate-500/80">
        <span class="hidden sm:inline">拖动旋转 · 滚轮缩放 · 点击星星聆听善意</span>
        <span class="sm:hidden">单指旋转 · 双指缩放 · 轻触星星</span>
      </p>
    </div>

    <!-- 星海巡航电影字幕条 -->
    <div
      v-if="tourActive"
      class="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex flex-col items-center px-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] sm:pb-8"
    >
      <Transition name="fade" mode="out-in">
        <section
          v-if="tourStar"
          :key="tourStar.id"
          class="glass pointer-events-auto w-full max-w-2xl rounded-3xl border-[#ebd7a7]/25 bg-slate-950/65 px-5 py-4 shadow-[0_0_64px_-20px_rgba(235,215,167,0.45)] sm:px-6 sm:py-5"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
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
                {{ tourStar.author?.nickname ?? '匿名星友' }}
              </span>
            </div>
            <div class="flex items-center gap-1.5">
              <button
                class="flex items-center gap-1 rounded-full border border-[#ebd7a7]/35 bg-[#ebd7a7]/10 px-3 py-1 text-xs text-[#fff4d4] transition hover:bg-[#ebd7a7]/20"
                @click="openTourStarCard"
              >
                <Eye class="h-3.5 w-3.5" /> 查看完整星卡
              </button>
              <button
                class="flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-xs text-slate-300 transition hover:bg-white/10 hover:text-white"
                @click="exitTour"
              >
                <X class="h-3.5 w-3.5" /> 退出巡航
              </button>
            </div>
          </div>

          <p class="mt-3 line-clamp-2 font-serif text-base leading-relaxed text-slate-50 sm:text-lg">
            「{{ tourStar.content }}」
          </p>
          <p v-if="tourStar.aiReply" class="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-slate-300 sm:text-sm">
            <Sparkles class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#ebd7a7]" />
            <span class="line-clamp-2">{{ tourStar.aiReply }}</span>
          </p>
        </section>

        <div
          v-else
          key="tour-transit"
          class="glass pointer-events-auto flex items-center gap-3 rounded-full border-[#ebd7a7]/25 px-4 py-2 text-xs tracking-wider text-amber-50/90"
        >
          <Compass class="h-3.5 w-3.5 animate-spin text-[#ebd7a7]" style="animation-duration: 6s" />
          <span>星海巡航跃迁中 · 拖动或滚轮随时接管</span>
          <button
            class="ml-1 flex items-center gap-1 rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 text-[11px] text-slate-200 transition hover:bg-white/15"
            @click="exitTour"
          >
            <X class="h-3 w-3" /> 退出巡航
          </button>
        </div>
      </Transition>
    </div>

    <StarCard
      @close="starStore.clearSelection()"
      @resonance-arc="onShowResonanceArc"
      @fly-to-star="onFlyToResonantStar"
    />
    <ConstellationDrawer @focus="onFocusConstellation" />
    <MicroActionDrawer @completed="onPublished" @blocked="onBlocked" />
    <ComposeModal @published="onPublished" @blocked="onBlocked" />
    <ReceiptCard :star="receipt" @close="closeReceipt" @fly-to-star="onFlyToResonantStar" />
    <CareModal />
    <AuthModal />
    <ToastHost />
  </main>
</template>
