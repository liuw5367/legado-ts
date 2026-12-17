import { edgeTextLimit } from '../../shared/edge-speech.ts'
import { speechControls } from './reader-speech-playback.ts'

// 合并短句，限制单次云端请求时长和响应体积。片段来自 readerSpeechChunks。
export function audioParts(chunks: string[]) {
  const parts: string[] = []
  let part = ''
  for (const chunk of chunks) {
    if (part && part.length + chunk.length + 1 > edgeTextLimit) {
      parts.push(part)
      part = ''
    }
    part = part ? part + '\n' + chunk : chunk
  }
  if (part) parts.push(part)
  return parts
}

export function edgePlayer(chunks: string[], title: string, artist: string, rate: number,
  load: (text: string, signal: AbortSignal) => Promise<Blob>,
  events: {
    preparing: (message: string) => void
    progress: (ratio: number) => void
    status: (value: 'speaking' | 'paused') => void
    error: (message: string) => void
    done: () => void
    stop: () => void
  }) {
  const parts = audioParts(chunks)
  const buffers: Blob[] = []
  const audio = new Audio()
  const controller = new AbortController()
  const { signal } = controller
  let url = ''
  let controls: ReturnType<typeof speechControls> | undefined
  function release() {
    controller.abort()
    controls?.release()
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    if (url) URL.revokeObjectURL(url)
  }
  function state() {
    if (signal.aborted || audio.ended || audio.error) return
    controls?.state(audio.paused ? 'paused' : 'playing')
    events.status(audio.paused ? 'paused' : 'speaking')
  }
  audio.onplaying = audio.onpause = state
  audio.ontimeupdate = () => {
    if (!signal.aborted && audio.duration > 0) events.progress(audio.currentTime / audio.duration)
  }
  audio.onended = () => { if (!signal.aborted) events.done() }
  audio.onerror = () => {
    if (!signal.aborted) events.error('音频无法播放，请结束朗读后重新生成。')
  }
  async function play() {
    try {
      while (buffers.length < parts.length) {
        events.preparing(`正在生成音频 ${buffers.length + 1}/${parts.length}，请保持前台`)
        const blob = await load(parts[buffers.length]!, signal)
        if (signal.aborted) return
        buffers.push(blob)
      }
      // 所有片段使用相同编码，作为单个 MP3 交给系统，锁屏后无需网页切段。
      if (!url) {
        url = URL.createObjectURL(new Blob(buffers, { type: 'audio/mpeg' }))
        audio.src = url
        audio.defaultPlaybackRate = audio.playbackRate = rate
      }
      controls ??= speechControls(title, artist, pause => pause ? audio.pause() : void play(), events.stop)
      await audio.play()
    } catch (error) {
      if (signal.aborted) return
      controls?.release()
      controls = undefined
      events.error(url ? '音频已生成，请点击重试朗读以播放。' : error instanceof Error ? error.message : '在线语音生成失败。')
    }
  }
  return { play, release, pause: () => audio.pause(), setRate(value: number) {
    rate = value
    audio.defaultPlaybackRate = audio.playbackRate = value
  } }
}
