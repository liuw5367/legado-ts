import { Volume2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { chapterCharacterCount } from '../lib/reader-interactions.ts'
import { readerSpeechChunks } from '../lib/reader-speech.ts'
import type { ReaderAnchor } from '../lib/reader-pagination.ts'
import { AnimatedDialog } from './ui/animated-dialog.tsx'
import { Button } from './ui/button.tsx'

const settingsKey = 'reader-speech-settings-v1'
const ticks = [0.75, 1, 1.25, 1.5, 1.75, 2]
const defaultSettings = { rate: 1, voiceURI: '' }

function readSettings(): typeof defaultSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(settingsKey) ?? 'null')
    return {
      rate: typeof stored?.rate === 'number' && stored.rate >= 0.75 && stored.rate <= 2 ? stored.rate : 1,
      voiceURI: typeof stored?.voiceURI === 'string' ? stored.voiceURI : '',
    }
  } catch { return defaultSettings }
}

type Playback = {
  chunks: string[]
  index: number
  finishedCharacters: number
  paused: boolean
  utterance?: SpeechSynthesisUtterance | undefined
  timer?: number
}

export function ReaderSpeech({ texts, unavailable, getStart }: {
  texts: readonly string[]
  unavailable: string
  getStart: () => ReaderAnchor | undefined
}) {
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState(readSettings)
  const options = useRef(settings)
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [status, setStatus] = useState<'idle' | 'starting' | 'speaking' | 'paused' | 'done' | 'error'>('idle')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState({ read: 0, total: 0 })
  const toggleRef = useRef<HTMLButtonElement>(null)
  const session = useRef<Playback | null>(null)
  const synth = typeof SpeechSynthesisUtterance === 'undefined' ? undefined : window.speechSynthesis

  useEffect(() => {
    if (!synth || !open) return
    const read = () => setVoices(synth.getVoices())
    read()
    synth.addEventListener('voiceschanged', read)
    return () => synth.removeEventListener('voiceschanged', read)
  }, [synth, open])

  useLayoutEffect(() => {
    setOpen(false)
    setProgress({ read: 0, total: 0 })
    setStatus('idle')
    setError('')
    return () => {
      const current = session.current
      session.current = null
      if (current?.utterance) {
        window.clearTimeout(current.timer)
        synth?.cancel()
      }
    }
  }, [synth, texts, unavailable])

  function selectVoice(available: SpeechSynthesisVoice[], voiceURI: string) {
    if (voiceURI) return available.find((voice) => voice.voiceURI === voiceURI)
    const local = available.filter((voice) => voice.localService)
    return local.find((voice) => voice.lang.toLowerCase().startsWith('zh'))
      ?? local.find((voice) => voice.default) ?? local[0]
  }

  function updateSettings(next: typeof settings) {
    options.current = next
    setSettings(next)
  }

  function saveSettings() {
    try { localStorage.setItem(settingsKey, JSON.stringify(options.current)) } catch { /* 浏览器禁用存储时仍可使用本次设置。 */ }
  }

  function fail(current: Playback, message: string) {
    window.clearTimeout(current.timer)
    current.utterance = undefined
    current.paused = false
    synth?.cancel()
    setError(message)
    setStatus('error')
  }

  function armTimeout(current: Playback, utterance: SpeechSynthesisUtterance, duration: number) {
    window.clearTimeout(current.timer)
    current.timer = window.setTimeout(() => {
      if (session.current === current && current.utterance === utterance && !current.paused) {
        fail(current, '语音引擎没有响应，请重试或更换发音人。')
      }
    }, duration)
  }

  function speak(current: Playback) {
    if (!synth || session.current !== current || current.paused) return
    const text = current.chunks[current.index]
    if (text === undefined) {
      session.current = null
      setStatus('done')
      return
    }

    const { voiceURI, rate } = options.current
    const voice = selectVoice(synth.getVoices(), voiceURI)
    if (!voice) {
      fail(current, voiceURI ? '所选发音人不可用，请重新选择。' : '没有可用的本机语音，请选择一个可用的发音人。')
      return
    }

    const utterance = new SpeechSynthesisUtterance(text)
    utterance.voice = voice
    utterance.lang = voice.lang
    utterance.rate = rate
    current.utterance = utterance
    // 停止、切章或重试后，旧语音引擎回调可能仍然抵达。
    const isCurrent = () => session.current === current && current.utterance === utterance
    utterance.onstart = () => {
      if (!isCurrent() || current.paused) return
      setStatus('speaking')
      armTimeout(current, utterance, 90_000)
    }
    // 部分语音只上报片段结束。词边界可用时细化进度，重试期间保留已显示的进度。
    utterance.onboundary = (event) => {
      if (!isCurrent() || current.paused) return
      const read = current.finishedCharacters + chapterCharacterCount(text.slice(0, event.charIndex))
      setProgress((previous) => read > previous.read ? { ...previous, read } : previous)
    }
    utterance.onend = () => {
      if (!isCurrent()) return
      window.clearTimeout(current.timer)
      current.utterance = undefined
      current.finishedCharacters += chapterCharacterCount(text)
      const read = current.finishedCharacters
      setProgress((previous) => ({ ...previous, read }))
      current.index++
      speak(current)
    }
    utterance.onerror = (event) => {
      if (!isCurrent()) return
      const message = event.error === 'network' ? '联网语音连接失败，请重试或更换发音人。'
        : event.error === 'voice-unavailable' || event.error === 'language-unavailable' ? '所选发音人不可用，请重新选择。'
          : '朗读中断，请重试或更换发音人。'
      fail(current, message)
    }
    armTimeout(current, utterance, 12_000)
    if (synth.paused) synth.resume()
    synth.speak(utterance)
  }

  function start() {
    const point = getStart()
    const chunks = point ? readerSpeechChunks(texts, point) : []
    if (!chunks.length) {
      setError('当前位置到章末没有可朗读的正文。')
      setStatus('error')
      return
    }
    const current = { chunks, index: 0, finishedCharacters: 0, paused: false }
    setProgress({ read: 0, total: chunks.reduce((total, chunk) => total + chapterCharacterCount(chunk), 0) })
    session.current = current
    setError('')
    setStatus('starting')
    speak(current)
  }

  function stop() {
    const current = session.current
    session.current = null
    window.clearTimeout(current?.timer)
    if (current?.utterance) synth?.cancel()
    setProgress({ read: 0, total: 0 })
    setError('')
    setStatus('idle')
  }

  function togglePause() {
    const current = session.current
    if (!current || !synth) return
    current.paused = !current.paused
    if (current.paused) {
      window.clearTimeout(current.timer)
      synth.pause()
      setStatus('paused')
    } else {
      setStatus('speaking')
      if (current.utterance) {
        armTimeout(current, current.utterance, 90_000)
        synth.resume()
      } else {
        speak(current)
      }
    }
  }

  function retry() {
    if (!session.current) return
    setError('')
    setStatus('starting')
    speak(session.current)
  }

  const active = status === 'starting' || status === 'speaking' || status === 'paused'
  const done = status === 'done'
  const label = done ? '本章已读完' : status === 'paused' ? '朗读已暂停' : active ? '正在朗读' : '朗读'
  const ratio = progress.total ? progress.read / progress.total : 0
  const percent = done ? 100 : Math.min(99, Math.floor(ratio * 100))
  const progressText = `${progress.read.toLocaleString('zh-CN')} / ${progress.total.toLocaleString('zh-CN')} 字 · ${percent}%`
  const blocked = unavailable || (!synth ? '当前浏览器不支持语音朗读。' : '')
  const voiceMissing = settings.voiceURI && !voices.some((voice) => voice.voiceURI === settings.voiceURI)
  const voiceReady = Boolean(selectVoice(voices, settings.voiceURI))
  const rateText = `${settings.rate.toFixed(2)}×`
  return <>
    <div className="reader-speech-control">
      <button ref={toggleRef} className="reader-speech-toggle" type="button" aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open}
        data-playing={active} data-progress-ring={active || done} style={{ '--speech-progress': `${done ? 100 : Math.min(99.9, ratio * 100)}%` } as CSSProperties} onClick={() => setOpen(true)}>
        <Volume2 aria-hidden="true" />
      </button>
      {active ? <button className="reader-speech-stop" type="button" aria-label="结束朗读" title="结束朗读" onClick={() => {
        stop()
        toggleRef.current?.focus({ preventScroll: true })
      }}><X aria-hidden="true" /></button> : null}
    </div>
    <AnimatedDialog open={open} id="reader-speech-dialog" className="reader-speech-dialog" aria-labelledby="reader-speech-title"
      onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation() }}
      onCancel={(event) => { event.preventDefault(); setOpen(false) }}>
      <header className="reader-page-guide-header">
        <div><h2 id="reader-speech-title">朗读</h2><p role="status">{status === 'done' ? '本章已读完' : status === 'starting' ? '正在准备语音…' : active ? label : '从当前位置读到本章结束'}</p></div>
        <button className="reader-page-guide-close" type="button" aria-label="关闭朗读弹窗" onClick={() => setOpen(false)}><X size={18} aria-hidden="true" /></button>
      </header>
      <div className="reader-speech-fields">
        {progress.total > 0 ? <div className="reader-speech-progress">
          <div><span id="reader-speech-progress-label">朗读进度</span><span className="reader-speech-value">{progressText}</span></div>
          <progress aria-labelledby="reader-speech-progress-label" aria-valuetext={progressText} max={progress.total} value={progress.read} />
        </div> : null}
        <label className="reader-speech-rate">
          <span>语速 <span className="reader-speech-value">{rateText}</span></span>
          <input type="range" min={0.75} max={2} step={0.05} value={settings.rate} aria-label="语速" aria-valuetext={`${settings.rate.toFixed(2)} 倍`}
            onChange={(event) => updateSettings({ ...options.current, rate: event.currentTarget.valueAsNumber })}
            onPointerUp={saveSettings} onPointerCancel={saveSettings} onKeyUp={saveSettings} onBlur={saveSettings} />
        </label>
        <div className="reader-speech-ticks" aria-hidden="true">{ticks.map((tick) => <span key={tick}>{tick.toFixed(2)}×</span>)}</div>
        <label className="reader-speech-voice">发音人
          <select value={settings.voiceURI} onChange={(event) => {
            updateSettings({ ...options.current, voiceURI: event.currentTarget.value })
            saveSettings()
          }}>
            <option value="">自动选择本机语音</option>
            {voiceMissing ? <option value={settings.voiceURI}>上次选择的发音人不可用</option> : null}
            {voices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} · {voice.lang}{voice.localService ? '' : ' · 联网'}</option>)}
          </select>
        </label>
        {blocked || error ? <p className="error" role="alert">{blocked || error}</p>
          : !voiceReady ? <p className="muted small" role="status">{voices.length ? '请选择可用的发音人。' : '当前没有可用的发音人。'}</p>
            : active ? <p className="muted small">语速和发音人从下一段生效。</p> : null}
      </div>
      <footer className="reader-page-guide-footer reader-speech-actions">
        {active ? <>
          <Button variant="secondary" type="button" onClick={stop}>结束朗读</Button>
          <Button type="button" disabled={status === 'starting'} onClick={togglePause}>{status === 'paused' ? '继续朗读' : '暂停朗读'}</Button>
        </> : status === 'error' && session.current ? <>
          <Button variant="secondary" type="button" onClick={stop}>结束朗读</Button>
          <Button type="button" disabled={Boolean(blocked) || !voiceReady} onClick={retry}>重试朗读</Button>
        </> : <Button type="button" disabled={Boolean(blocked) || !voiceReady} onClick={start}>开始朗读</Button>}
      </footer>
    </AnimatedDialog>
  </>
}
