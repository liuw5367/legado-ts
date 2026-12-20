import { DismissibleMessage } from './dismissible-message.tsx'
import { edgeVoices } from '../../shared/edge-speech.ts'
import { edgeSpeechAudio } from '../lib/api.ts'
import { edgePlayer } from '../lib/edge-player.ts'
import { systemSpeech, speechControls } from '../lib/reader-speech-playback.ts'
import { Volume2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { chapterCharacterCount } from '../lib/reader-interactions.ts'
import { readerSpeechChunks } from '../lib/reader-speech.ts'
import type { ReaderAnchor } from '../lib/reader-pagination.ts'
import { AnimatedDialog } from './ui/animated-dialog.tsx'
import { Button } from './ui/button.tsx'

const settingsKey = 'reader-speech-settings-v1'
const ticks = [0.75, 1, 1.25, 1.5, 1.75, 2]
const defaultSettings = { rate: 1, voiceURI: '', engine: 'system', edgeVoice: 'zh-CN-XiaoxiaoNeural' }

function readSettings(): typeof defaultSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(settingsKey) ?? 'null')
    return {
      rate: typeof stored?.rate === 'number' && stored.rate >= 0.75 && stored.rate <= 2 ? stored.rate : 1,
      engine: stored?.engine === 'edge' ? 'edge' : 'system',
      edgeVoice: Object.hasOwn(edgeVoices, stored?.edgeVoice) ? stored.edgeVoice : defaultSettings.edgeVoice,
      voiceURI: typeof stored?.voiceURI === 'string' ? stored.voiceURI : '',
    }
  } catch { return defaultSettings }
}

type Playback = {
  text: string
  finishedCharacters: number
  paused: boolean
  speech?: ReturnType<typeof systemSpeech> | undefined
  controls?: ReturnType<typeof speechControls> | undefined
  offset: number
  recoveries: number
  timer?: number
}

export function ReaderSpeech({ texts, unavailable, getStart, bookName, chapterTitle }: {
  bookName: string
  chapterTitle: string
  texts: readonly string[]
  unavailable: string
  getStart: () => ReaderAnchor | undefined
}) {
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState(readSettings)
  const online = settings.engine === 'edge'
  const player = useRef<ReturnType<typeof edgePlayer> | null>(null)
  const [preparing, setPreparing] = useState('')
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
    function visibility() {
      const current = session.current
      if (!current?.speech || current.paused || !synth) return
      window.clearTimeout(current.timer)
      if (document.hidden) return
      if (synth.paused) synth.resume()
      // 给冻结期间积压的结束事件留出处理时间。
      armTimeout(current, 1500)
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      player.current?.release()
      player.current = null
      if (session.current) release(session.current)
      session.current = null
    }
  }, [synth, texts, unavailable])

  function selectVoice(available: SpeechSynthesisVoice[], voiceURI: string) {
    if (voiceURI) return available.find((voice) => voice.voiceURI === voiceURI)
    const local = available.filter((voice) => voice.localService)
    return local.find((voice) => voice.lang.toLowerCase().startsWith('zh'))
      ?? local.find((voice) => voice.default) ?? local[0]
  }

  function updateSettings(next: typeof settings) {
    player.current?.setRate(next.rate)
    options.current = next
    setSettings(next)
  }

  function saveSettings() {
    try { localStorage.setItem(settingsKey, JSON.stringify(options.current)) } catch { /* 浏览器禁用存储时仍可使用本次设置。 */ }
  }

  function release(current: Playback) {
    window.clearTimeout(current.timer)
    current.speech?.cancel()
    current.speech = undefined
    current.controls?.release()
    current.controls = undefined
  }

  function fail(current: Playback, message: string) {
    release(current)
    current.paused = false
    setError(message)
    setStatus('error')
  }

  function armTimeout(current: Playback, duration: number) {
    window.clearTimeout(current.timer)
    if (document.hidden || current.paused) return
    current.timer = window.setTimeout(() => {
      if (!document.hidden && !current.paused && session.current === current && current.speech) {
        // 整章可能持续几十分钟，部分发音人不提供词边界事件。
        if (synth?.speaking || synth?.pending) armTimeout(current, 12_000)
        else recover(current)
      }
    }, duration)
  }

  function recover(current: Playback) {
    // 没有词边界时无法定位中断处，避免自动重播整章。
    if (!current.offset || current.recoveries >= 2 || current.paused || document.hidden) {
      fail(current, '朗读中断，请重试以从上次位置继续。')
      return
    }
    current.recoveries++
    current.speech?.cancel()
    resumeFromBoundary(current)
  }

  function speak(current: Playback) {
    if (!synth || session.current !== current || current.paused) return
    const { voiceURI, rate } = options.current
    const voice = selectVoice(synth.getVoices(), voiceURI)
    if (!voice) {
      fail(current, voiceURI ? '所选发音人不可用，请重新选择。' : '没有可用的本机语音，请选择一个可用的发音人。')
      return
    }

    current.controls ??= speechControls(chapterTitle, bookName, (paused) => {
      if (session.current === current && current.speech && current.paused !== paused) togglePause()
    }, stop)
    current.speech = systemSpeech(synth, current.text, voice, rate, {
      started() {
        if (!current.paused) setStatus('speaking')
        armTimeout(current, 12_000)
      },
      boundary(offset) {
        if (current.paused || offset <= current.offset || offset >= current.text.length) return
        current.finishedCharacters += chapterCharacterCount(current.text.slice(current.offset, offset))
        current.offset = offset
        const read = current.finishedCharacters
        setProgress((previous) => ({ ...previous, read }))
      },
      finished() {
        current.speech = undefined
        release(current)
        session.current = null
        setProgress((previous) => ({ ...previous, read: previous.total }))
        setStatus('done')
      },
      failed(error) {
        if (error === 'interrupted') return recover(current)
        fail(current, error === 'network' ? '联网语音连接失败，请重试或更换发音人。'
          : error === 'voice-unavailable' || error === 'language-unavailable' ? '所选发音人不可用，请重新选择。'
            : '朗读中断，请重试或更换发音人。')
      },
    })
    armTimeout(current, 12_000)
    current.speech.start()
  }

  function start() {
    const point = getStart()
    const chunks = online && point ? readerSpeechChunks(texts, point) : []
    const text = !online && point
      ? texts.slice(point.paragraphIndex).join('\n').slice(point.offset).trim()
      : ''
    const total = online ? chunks.reduce((sum, part) => sum + chapterCharacterCount(part), 0) : chapterCharacterCount(text)
    if (!total) {
      setError('当前位置到章末没有可朗读的正文。')
      setStatus('error')
      return
    }
    setProgress({ read: 0, total })
    setError('')
    setStatus('starting')
    if (online) {
      player.current = edgePlayer(chunks, chapterTitle, bookName, settings.rate,
        (text, signal) => edgeSpeechAudio(text, settings.edgeVoice, signal), {
          preparing: setPreparing,
          status: setStatus,
          progress: ratio => setProgress(previous => ({ ...previous, read: Math.floor(previous.total * ratio) })),
          error(message) { setError(message); setStatus('error') },
          done() {
            player.current?.release()
            player.current = null
            setProgress(previous => ({ ...previous, read: previous.total }))
            setStatus('done')
          },
          stop,
        })
      void player.current.play()
      return
    }
    const current = { text, offset: 0, finishedCharacters: 0, paused: false, recoveries: 0 }
    session.current = current
    speak(current)
  }

  function stop() {
    player.current?.release()
    player.current = null
    setPreparing('')
    const current = session.current
    session.current = null
    if (current) release(current)
    setProgress({ read: 0, total: 0 })
    setError('')
    setStatus('idle')
  }

  function togglePause() {
    if (player.current) {
      if (status === 'paused') void player.current.play()
      else player.current.pause()
      return
    }
    const current = session.current
    if (!current || !synth) return
    current.paused = !current.paused
    current.controls?.state(current.paused ? 'paused' : 'playing')
    if (current.paused) {
      window.clearTimeout(current.timer)
      synth.pause()
      setStatus('paused')
    } else {
      setStatus('speaking')
      if (current.speech) {
        armTimeout(current, 12_000)
        synth.resume()
      } else {
        speak(current)
      }
    }
  }

  function retry() {
    if (player.current) {
      setError('')
      setStatus('starting')
      void player.current.play()
      return
    }
    if (!session.current) return
    session.current.recoveries = 0
    resumeFromBoundary(session.current)
  }

  function resumeFromBoundary(current: Playback) {
    setError('')
    setStatus('starting')
    // 已读字数已在词边界累计，重试只需保留尚未读完的正文。
    current.text = current.text.slice(current.offset)
    current.offset = 0
    speak(current)
  }

  const active = status === 'starting' || status === 'speaking' || status === 'paused'
  const done = status === 'done'
  const label = done ? '本章已读完' : status === 'paused' ? '朗读已暂停' : active ? '正在朗读' : '朗读'
  const ratio = progress.total ? progress.read / progress.total : 0
  const percent = done ? 100 : Math.min(99, Math.floor(ratio * 100))
  const progressText = `${progress.read.toLocaleString('zh-CN')} / ${progress.total.toLocaleString('zh-CN')} 字 · ${percent}%`
  const blocked = unavailable || (!online && !synth ? '当前浏览器不支持语音朗读。' : '')
  const voiceMissing = settings.voiceURI && !voices.some((voice) => voice.voiceURI === settings.voiceURI)
  const voiceReady = online || Boolean(selectVoice(voices, settings.voiceURI))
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
        <div><h2 id="reader-speech-title">朗读</h2><p role="status">{status === 'done' ? '本章已读完' : status === 'starting' ? online ? preparing || '正在准备音频…' : '正在准备语音…' : active ? label : '从当前位置读到本章结束'}</p></div>
        <button className="reader-page-guide-close" type="button" aria-label="关闭朗读弹窗" onClick={() => setOpen(false)}><X size={18} aria-hidden="true" /></button>
      </header>
      <div className="reader-speech-fields">
        {progress.total > 0 ? <div className="reader-speech-progress">
          <div><span id="reader-speech-progress-label">朗读进度</span><span className="reader-speech-value">{progressText}</span></div>
          <progress aria-labelledby="reader-speech-progress-label" aria-valuetext={progressText} max={progress.total} value={progress.read} />
        </div> : null}
        <label className="reader-speech-voice" style={{ margin: '0 0 14px' }}>朗读引擎
          <select value={settings.engine} disabled={active} onChange={event => {
            stop()
            updateSettings({ ...options.current, engine: event.currentTarget.value })
            saveSettings()
          }}>
            <option value="system">系统朗读</option>
            <option value="edge">Edge 在线语音</option>
          </select>
        </label>
        <label className="reader-speech-rate">
          <span>语速 <span className="reader-speech-value">{rateText}</span></span>
          <input type="range" min={0.75} max={2} step={0.05} value={settings.rate} aria-label="语速" aria-valuetext={`${settings.rate.toFixed(2)} 倍`}
            onChange={(event) => updateSettings({ ...options.current, rate: event.currentTarget.valueAsNumber })}
            onPointerUp={saveSettings} onPointerCancel={saveSettings} onKeyUp={saveSettings} onBlur={saveSettings} />
        </label>
        <div className="reader-speech-ticks" aria-hidden="true">{ticks.map((tick) => <span key={tick}>{tick.toFixed(2)}×</span>)}</div>
        <label className="reader-speech-voice">发音人
          {online ? <select value={settings.edgeVoice} disabled={active} onChange={event => {
            stop()
            updateSettings({ ...options.current, edgeVoice: event.currentTarget.value })
            saveSettings()
          }}>
            {Object.entries(edgeVoices).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select> : <select value={settings.voiceURI} onChange={(event) => {
            updateSettings({ ...options.current, voiceURI: event.currentTarget.value })
            saveSettings()
          }}>
            <option value="">自动选择本机语音</option>
            {voiceMissing ? <option value={settings.voiceURI}>上次选择的发音人不可用</option> : null}
            {voices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} · {voice.lang}{voice.localService ? '' : ' · 联网'}</option>)}
          </select>}
        </label>
        {online ? <p className="muted small">正文将发送至微软，字数进度为估算值。{active ? preparing ? `${status === 'starting' ? '' : preparing + '。'}请保持前台，避免锁屏后中断。` : '剩余音频已接入播放，可尝试锁屏。' : '首段生成后即开始播放。'}</p> : null}
        {blocked || error ? <DismissibleMessage className="error" role="alert" dismissible={false}>{blocked || error}</DismissibleMessage>
          : !voiceReady ? <p className="muted small" role="status">{voices.length ? '请选择可用的发音人。' : '当前没有可用的发音人。'}</p>
            : active && !online ? <p className="muted small">语速和发音人将在下次开始朗读时生效。</p> : null}
      </div>
      <footer className="reader-page-guide-footer reader-speech-actions">
        {active ? <>
          <Button variant="secondary" type="button" onClick={stop}>结束朗读</Button>
          <Button type="button" disabled={status === 'starting'} onClick={togglePause}>{status === 'paused' ? '继续朗读' : '暂停朗读'}</Button>
        </> : status === 'error' && (session.current || player.current) ? <>
          <Button variant="secondary" type="button" onClick={stop}>结束朗读</Button>
          <Button type="button" disabled={Boolean(blocked) || !voiceReady} onClick={retry}>重试朗读</Button>
        </> : <Button type="button" disabled={Boolean(blocked) || !voiceReady} onClick={start}>开始朗读</Button>}
      </footer>
    </AnimatedDialog>
  </>
}
