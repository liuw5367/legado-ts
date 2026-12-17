import { edgeTextLimit } from '../../shared/edge-speech.ts'
import { speechControls } from './reader-speech-playback.ts'

// 合并短句，限制单次云端请求时长和响应体积。片段来自 readerSpeechChunks。
export function audioParts(chunks: string[]) {
  const parts: string[] = []
  let part = ''
  for (const chunk of chunks) {
    if (part && part.length + chunk.length + 1 > (parts.length ? edgeTextLimit : 180)) {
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
    status: (value: 'starting' | 'speaking' | 'paused') => void
    error: (message: string) => void
    done: () => void
    stop: () => void
  }) {
  const parts = audioParts(chunks)
  const ready: Blob[] = []
  const total = parts.reduce((sum, text) => sum + text.length, 0)
  let generated = 0
  let completed = 0
  let playingLength = 0
  let pending: Promise<void> | undefined
  let failure = ''
  let paused = false
  let waiting = false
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
    if (signal.aborted || !url || audio.ended || audio.error) return
    paused = audio.paused
    controls?.state(audio.paused ? 'paused' : 'playing')
    events.status(audio.paused ? 'paused' : 'speaking')
  }
  audio.onplaying = audio.onpause = state
  audio.ontimeupdate = () => {
    if (!signal.aborted && url && audio.duration > 0) {
      events.progress((completed + playingLength * audio.currentTime / audio.duration) / total)
    }
  }
  audio.onended = () => {
    if (signal.aborted || !url) return
    URL.revokeObjectURL(url)
    url = ''
    completed += playingLength
    events.progress(completed / total)
    if (completed === total) events.done()
    else if (!paused) void play()
  }
  audio.onerror = () => {
    if (!signal.aborted) events.error('音频无法播放，请结束朗读后重新生成。')
  }
  // 始终只有一个合成请求。预取失败时先播完已生成的内容，再提示重试。
  function preload() {
    if (signal.aborted || pending || failure || generated === parts.length) return
    events.preparing(`正在生成音频 ${generated + 1}/${parts.length}`)
    pending = load(parts[generated]!, signal).then(blob => {
      if (signal.aborted) return
      ready.push(blob)
      generated++
      if (generated === parts.length) events.preparing('剩余音频已生成，等待衔接')
    }).catch(error => {
      failure = error instanceof Error && error.message ? error.message : '在线语音生成失败。'
      if (!signal.aborted) events.preparing('后续音频生成失败')
    }).finally(() => {
      pending = undefined
      preload()
    })
  }

  function pause() {
    paused = true
    audio.pause()
    if (!url) {
      controls?.state('paused')
      events.status('paused')
    }
  }

  async function play() {
    if (signal.aborted) return
    paused = false
    if (waiting) return
    try {
      if (!url) {
        if (!ready.length && !failure) {
          waiting = true
          events.status('starting')
          preload()
          await pending
          waiting = false
          if (signal.aborted || paused) return
        }
        if (!ready.length) {
          const message = failure
          failure = ''
          events.error(message)
          return
        }
        // 每次衔接时合并已就绪的连续片段，最后一组可直接播放到章末。
        playingLength = parts.slice(generated - ready.length, generated).reduce((sum, text) => sum + text.length, 0)
        url = URL.createObjectURL(new Blob(ready.splice(0), { type: 'audio/mpeg' }))
        audio.src = url
        audio.defaultPlaybackRate = audio.playbackRate = rate
        if (generated === parts.length) events.preparing('')
      }
      controls ??= speechControls(title, artist, shouldPause => shouldPause ? pause() : void play(), events.stop)
      await audio.play()
    } catch (error) {
      if (signal.aborted || paused) return
      controls?.release()
      controls = undefined
      events.error(url ? '音频已生成，请点击重试朗读以播放。' : error instanceof Error ? error.message : '在线语音生成失败。')
    }
  }
  return { play, release, pause, setRate(value: number) {
    rate = value
    audio.defaultPlaybackRate = audio.playbackRate = value
  } }
}
