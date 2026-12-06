<script setup>
import { computed } from 'vue'
import { ArrowRight, Orbit, Share2, Sparkles } from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { useUiStore } from '@/stores/ui'
import { EMOTION_META, hexAlpha } from '@/utils/format'

const props = defineProps({ star: { type: Object, default: null } })
const emit = defineEmits(['close', 'fly-to-star'])
const ui = useUiStore()

const emotion = computed(() => EMOTION_META[props.star?.emotion] ?? { label: '', color: '#ffffff' })
const resonance = computed(() => (props.star?.resonance?.star ? props.star.resonance : null))
const resonanceEmotion = computed(
  () => EMOTION_META[resonance.value?.star?.emotion] ?? { label: '温暖', color: '#ebd7a7' },
)

async function share() {
  const s = props.star
  const text = `我在「微光星空」点亮了一颗微光（AI 感受到「${emotion.value.label}」）：「${s.content}」\n星语：${s.aiReply}`
  try {
    if (navigator.share) {
      await navigator.share({ title: '微光星空', text, url: location.origin })
    } else {
      await navigator.clipboard.writeText(`${text}\n${location.origin}`)
      ui.toast('星语已复制，去分享这份微光吧', 'success')
    }
  } catch (e) {
    if (e?.name !== 'AbortError') ui.toast('分享失败，请稍后再试', 'error')
  }
}
</script>

<template>
  <BaseModal :open="!!star" :width="resonance ? 'sm:max-w-md' : 'sm:max-w-sm'" @close="emit('close')">
    <div v-if="star" class="flex flex-col items-center pt-2 text-center">
      <div class="relative mb-4 h-16 w-16 sm:h-20 sm:w-20">
        <div
          class="orb-pulse absolute inset-0 rounded-full"
          :style="{
            background: `radial-gradient(circle, #fff 0%, ${emotion.color} 28%, ${hexAlpha(emotion.color, 0.25)} 55%, transparent 72%)`,
            boxShadow: `0 0 60px ${hexAlpha(emotion.color, 0.55)}`,
          }"
        />
      </div>

      <p class="text-[11px] tracking-[0.3em] text-slate-400">你的星星已升起</p>
      <h3 class="mt-1.5 font-serif text-lg tracking-wider" :style="{ color: emotion.color }">AI 感受到「{{ emotion.label }}」</h3>
      <p v-if="star.constellation" class="mt-1.5 flex items-center gap-1 text-xs text-slate-400">
        <Orbit class="h-3 w-3" /> 加入了「{{ star.constellation.name }}」
      </p>

      <div class="mt-4 w-full rounded-2xl bg-white/[0.04] px-5 py-3.5" :style="{ boxShadow: `inset 0 0 0 1px ${hexAlpha(emotion.color, 0.18)}` }">
        <p class="font-serif text-[15px] leading-relaxed text-slate-100">{{ star.aiReply }}</p>
        <p class="mt-2.5 line-clamp-2 text-xs text-slate-500">—— 关于「{{ star.content }}」</p>
      </div>

      <!-- 双星灵魂共鸣区块 -->
      <div
        v-if="resonance"
        class="mt-3.5 w-full rounded-2xl border border-[#ebd7a7]/30 bg-gradient-to-b from-[#ebd7a7]/[0.09] to-white/[0.02] px-4 py-3.5 text-left shadow-[0_0_32px_-12px_rgba(235,215,167,0.35)]"
      >
        <div class="flex items-center justify-between gap-2 text-xs">
          <span class="flex items-center gap-1.5 font-medium tracking-wider text-[#fff1cc]">
            <Sparkles class="h-3.5 w-3.5 text-[#ebd7a7]" />
            双星灵魂共鸣 · {{ resonance.similarityScore }}% 契合
          </span>
          <span class="flex items-center gap-1 text-[11px] text-slate-400">
            <span
              class="h-1.5 w-1.5 rounded-full"
              :style="{ background: resonance.star.colorHex || resonanceEmotion.color }"
            />
            {{ resonance.star.authorNickname || '匿名星旅' }}
          </span>
        </div>

        <p class="mt-1.5 text-xs leading-relaxed text-[#ebd7a7]/90">{{ resonance.reason }}</p>
        <p class="mt-2 line-clamp-2 rounded-xl bg-black/25 px-3 py-2 font-serif text-xs leading-relaxed text-slate-200">
          「{{ resonance.star.content }}」
        </p>

        <button
          class="mt-3 flex w-full items-center justify-center gap-1.5 rounded-full border border-[#ebd7a7]/45 bg-[#ebd7a7]/15 px-4 py-2 text-xs font-medium tracking-wider text-[#fff4d4] transition hover:bg-[#ebd7a7]/25 active:scale-[0.99]"
          @click="emit('fly-to-star', resonance.star.id)"
        >
          飞向 TA 的星去回应 <ArrowRight class="h-3.5 w-3.5" />
        </button>
      </div>

      <div class="mt-5 flex w-full gap-2">
        <button class="btn-ghost flex-1" @click="share"><Share2 class="h-4 w-4" /> 分享</button>
        <button class="btn-primary flex-1" @click="emit('close')">留念并关闭</button>
      </div>
    </div>
  </BaseModal>
</template>
