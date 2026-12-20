function optionalControl(action: () => void) {
  // 部分浏览器只实现部分媒体操作，单项失败仍允许系统朗读。
  try { action() } catch { /* 不支持此操作 */ }
}

export function speechControls(title: string, artist: string, pause: (paused: boolean) => void, stop: () => void) {
  const audio = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
  const previous = audio?.type
  if (audio) optionalControl(() => { audio.type = 'playback' })
  const media = navigator.mediaSession
  const actions = { play: () => pause(false), pause: () => pause(true), stop }
  const keys = Object.keys(actions) as (keyof typeof actions)[]
  if (media) {
    optionalControl(() => { media.metadata = new MediaMetadata({ title, artist }) })
    for (const key of keys) optionalControl(() => media.setActionHandler(key, actions[key]))
  }
  function state(value: MediaSessionPlaybackState) {
    if (media) optionalControl(() => { media.playbackState = value })
  }
  state('playing')
  return {
    state,
    release() {
      if (audio && previous && audio.type === 'playback') optionalControl(() => { audio.type = previous })
      state('none')
      if (!media) return
      for (const key of keys) optionalControl(() => media.setActionHandler(key, null))
      optionalControl(() => { media.metadata = null })
    },
  }
}

// 系统引擎直接朗读剩余全文，保留段落换行。
export function systemSpeech(synth: SpeechSynthesis, text: string, voice: SpeechSynthesisVoice, rate: number,
  events: {
    started: () => void
    boundary: (offset: number) => void
    finished: () => void
    failed: (error: string) => void
  }) {
  const utterance = new SpeechSynthesisUtterance(text)
  let active = true
  function cancel() {
    active = false
    synth.cancel()
  }
  function start() {
    if (synth.paused) synth.resume()
    utterance.voice = voice
    utterance.lang = voice.lang
    utterance.rate = rate
    utterance.onstart = () => { if (active) events.started() }
    utterance.onboundary = (event) => { if (active) events.boundary(event.charIndex) }
    utterance.onend = () => {
      if (!active) return
      active = false
      events.finished()
    }
    utterance.onerror = (event) => { if (active) events.failed(event.error) }
    synth.speak(utterance)
  }
  return { start, cancel }
}
