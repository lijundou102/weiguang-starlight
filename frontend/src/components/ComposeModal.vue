<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Lightbulb, LoaderCircle, Mic, MicOff, Send, Shuffle } from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { useStarStore } from '@/stores/stars'
import { useUiStore } from '@/stores/ui'

const emit = defineEmits(['published', 'blocked'])
const starStore = useStarStore()
const ui = useUiStore()

const MIN = 5
const MAX = 200
const PROMPTS = [
  '今天有谁对你笑了一下吗？',
  '食堂、图书馆或路上，有没有一个让你心头一暖的瞬间？',
  '最近有人帮了你一个小忙吗？',
  '今天的天空是什么颜色的？',
  '你今天为别人做了什么小小的好事？',
  '有没有一件小事，让你觉得"今天真不错"？',
  '最近有什么让你偷偷开心了很久？',
]

const SpeechRecognitionCtor =
  typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition || null : null
const voiceSupported = Boolean(SpeechRecognitionCtor)

const content = ref('')
const loading = ref(false)
const error = ref('')
const promptIdx = ref(0)
const textarea = ref(null)

const listening = ref(false)
const voiceHint = ref('')
let recognition = null
let voiceBaseText = ''

const len = computed(() => content.value.trim().length)
const valid = computed(() => len.value >= MIN && len.value <= MAX)

function stopVoice({ abort = false } = {}) {
  const rec = recognition
  recognition = null
  listening.value = false
  if (!rec) return
  try {
    if (abort) rec.abort()
    else rec.stop()
  } catch {
    /* ignore */
  }
}

function toggleVoice() {
  if (listening.value) {
    stopVoice()
    return
  }

  voiceHint.value = ''
  error.value = ''

  if (!SpeechRecognitionCtor) {
    const msg = '当前浏览器暂不支持语音，直接打字即可'
    voiceHint.value = msg
    ui.toast(msg, 'info')
    return
  }

  try {
    const rec = new SpeechRecognitionCtor()
    rec.lang = 'zh-CN'
    rec.interimResults = true
    rec.continuous = false
    rec.maxAlternatives = 1

    voiceBaseText = content.value
    recognition = rec
    listening.value = true

    rec.onresult = (event) => {
      if (recognition !== rec) return
      let transcript = ''
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0]?.transcript || ''
      }
      const merged = `${voiceBaseText}${transcript}`.slice(0, MAX)
      content.value = merged
      if (merged.length >= MAX) {
        stopVoice()
      }
    }

    rec.onerror = (event) => {
      if (recognition !== rec) return
      const code = event?.error
      if (code === 'aborted') return
      const msgMap = {
        'not-allowed': '麦克风权限被拒绝，请在浏览器允许访问麦克风，或直接打字',
        'service-not-allowed': '麦克风权限未开启，请允许访问后重试，或直接打字',
        'no-speech': '没有听到声音，可以靠近麦克风再试一次',
        'audio-capture': '未检测到可用麦克风设备，直接打字即可',
        network: '语音识别服务网络波动，请稍后重试或直接打字',
      }
      const msg = msgMap[code] || '当前浏览器暂不支持语音，直接打字即可'
      voiceHint.value = msg
      ui.toast(msg, 'info')
    }

    rec.onend = () => {
      if (recognition === rec) {
        recognition = null
        listening.value = false
      }
    }

    rec.start()
  } catch {
    stopVoice({ abort: true })
    const msg = '当前浏览器暂不支持语音，直接打字即可'
    voiceHint.value = msg
    ui.toast(msg, 'info')
  }
}

watch(
  () => ui.composeOpen,
  async (open) => {
    if (!open) {
      stopVoice({ abort: true })
      voiceHint.value = ''
      return
    }
    error.value = ''
    voiceHint.value = ''
    promptIdx.value = Math.floor(Math.random() * PROMPTS.length)
    await nextTick()
    textarea.value?.focus()
  },
)

onBeforeUnmount(() => {
  stopVoice({ abort: true })
})

function nextPrompt() {
  promptIdx.value = (promptIdx.value + 1) % PROMPTS.length
}

async function submit() {
  if (!valid.value || loading.value) return
  stopVoice()
  loading.value = true
  error.value = ''
  try {
    const res = await starStore.publish(content.value.trim())
    if (res.blocked) {
      content.value = ''
      ui.composeOpen = false
      emit('blocked', res)
      return
    }
    if (res.status !== 'APPROVED') {
      error.value = '这颗星还需要再温柔一点点，换个说法试试吧'
      return
    }
    content.value = ''
    emit('published', res)
  } catch (e) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}

function onKeydown(e) {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
}
</script>

<template>
  <BaseModal :open="ui.composeOpen" title="写下今日微光" @close="ui.composeOpen = false">
    <div class="mb-3 flex items-start gap-2 rounded-xl bg-amber-200/[0.06] px-3 py-2.5 text-xs text-amber-100/80">
      <Lightbulb class="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span class="flex-1">{{ PROMPTS[promptIdx] }}</span>
      <button class="shrink-0 text-amber-100/60 transition hover:text-amber-50" title="换一个" @click="nextPrompt">
        <Shuffle class="h-3.5 w-3.5" />
      </button>
    </div>

    <div class="relative">
      <textarea
        ref="textarea"
        v-model="content"
        :maxlength="MAX"
        rows="5"
        class="field resize-none pb-8 font-serif text-[15px] leading-relaxed"
        placeholder="把今天遇到的小确幸、小善意写下来，它会变成星空里的一颗星…"
        @keydown="onKeydown"
      />
      <span
        class="absolute bottom-3 right-3 text-[11px] tabular-nums"
        :class="len > 0 && len < MIN ? 'text-amber-300/80' : len >= MAX ? 'text-rose-300' : 'text-slate-500'"
      >
        {{ len }} / {{ MAX }}
      </span>
    </div>

    <!-- 语音点亮输入条（浏览器原生 SpeechRecognition + 无缝兜底） -->
    <div class="mt-2.5 flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2.5">
        <button
          type="button"
          class="flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition active:scale-95"
          :class="
            listening
              ? 'border-[#ebd7a7]/65 bg-[#ebd7a7]/15 text-[#fff4d4] shadow-[0_0_24px_-4px_rgba(235,215,167,0.6)]'
              : voiceSupported
                ? 'border-white/10 bg-white/[0.04] text-slate-200 hover:border-[#ebd7a7]/40 hover:bg-[#ebd7a7]/10 hover:text-amber-50'
                : 'border-white/10 bg-white/[0.02] text-slate-500 hover:text-slate-300'
          "
          :aria-pressed="listening"
          :title="listening ? '点击停止语音输入' : '语音说出今日微光'"
          @click="toggleVoice"
        >
          <Mic v-if="voiceSupported" class="h-3.5 w-3.5" :class="listening && 'animate-pulse text-[#ebd7a7]'" />
          <MicOff v-else class="h-3.5 w-3.5" />
          <span>{{ listening ? '停止聆听' : '语音输入' }}</span>
        </button>

        <!-- 聆听中动态声波小条与轻提示 -->
        <div v-if="listening" class="flex items-center gap-2 text-xs text-[#ebd7a7]">
          <span class="voice-bars flex h-3.5 items-end gap-[2.5px]" aria-hidden="true">
            <span class="voice-bar" />
            <span class="voice-bar" />
            <span class="voice-bar" />
            <span class="voice-bar" />
          </span>
          <span>正在聆听，说出今天的小微光…</span>
        </div>
        <span v-else-if="voiceHint" class="text-[11px] text-amber-200/80">{{ voiceHint }}</span>
      </div>
    </div>

    <p class="mt-2 min-h-4 text-xs" :class="error ? 'text-rose-300' : 'text-slate-500'">
      {{ error || (len > 0 && len < MIN ? `再多写 ${MIN - len} 个字吧` : '⌘/Ctrl + Enter 快速发布') }}
    </p>

    <div class="mt-4 flex justify-end gap-2">
      <button class="btn-ghost" @click="ui.composeOpen = false">再想想</button>
      <button class="btn-primary" :disabled="!valid || loading" @click="submit">
        <LoaderCircle v-if="loading" class="h-4 w-4 animate-spin" />
        <Send v-else class="h-4 w-4" />
        {{ loading ? '星星正在诞生…' : '点亮它' }}
      </button>
    </div>

    <p class="mt-3 text-center text-[11px] tracking-wide text-slate-500/75">
      公开发布后将汇入星系展示，请勿填写个人隐私信息
    </p>
  </BaseModal>
</template>

<style scoped>
.voice-bar {
  width: 2.5px;
  border-radius: 9999px;
  background: #ebd7a7;
  animation: voiceWave 0.9s ease-in-out infinite;
}
.voice-bar:nth-child(1) {
  height: 45%;
  animation-delay: 0s;
}
.voice-bar:nth-child(2) {
  height: 90%;
  animation-delay: 0.16s;
}
.voice-bar:nth-child(3) {
  height: 65%;
  animation-delay: 0.32s;
}
.voice-bar:nth-child(4) {
  height: 80%;
  animation-delay: 0.48s;
}
@keyframes voiceWave {
  0%,
  100% {
    transform: scaleY(0.35);
    opacity: 0.6;
  }
  50% {
    transform: scaleY(1);
    opacity: 1;
  }
}
</style>
