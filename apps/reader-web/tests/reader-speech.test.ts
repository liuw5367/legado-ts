import assert from 'node:assert/strict'
import test from 'node:test'
import { queueSpeech, speechControls } from '../src/lib/reader-speech-playback.ts'
import { readerSpeechChunks } from '../src/lib/reader-speech.ts'

test('starts at the visible character and reads through the end of the chapter', () => {
  const texts = ['上一页。', '上页部分本页开头。继续读！', '', '最后一段。']
  assert.deepEqual(readerSpeechChunks(texts, { paragraphIndex: 1, offset: 4 }), ['本页开头。', '继续读！', '最后一段。'])
  assert.deepEqual(readerSpeechChunks(texts, { paragraphIndex: 2, offset: 0 }), ['最后一段。'])
})

test('limits unpunctuated chunks without breaking supplementary characters', () => {
  const text = '字'.repeat(119) + '𠮷' + '字'.repeat(130)
  const chunks = readerSpeechChunks([text], { paragraphIndex: 0, offset: 0 })
  assert.deepEqual(chunks.map((chunk) => Array.from(chunk).length), [120, 120, 10])
  assert.equal(chunks.join(''), text)
  assert.deepEqual(readerSpeechChunks(['', '   '], { paragraphIndex: 0, offset: 0 }), [])
})

test('queues the entire remainder before callbacks and ignores canceled events', (t) => {
  const pending: SpeechSynthesisUtterance[] = []
  class Utterance {
    text: string
    constructor(text: string) { this.text = text }
  }
  Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', { configurable: true, value: Utterance })
  t.after(() => { Reflect.deleteProperty(globalThis, 'SpeechSynthesisUtterance') })
  const synth = {
    speak(item: SpeechSynthesisUtterance) { pending.push(item) },
    cancel() { pending[1]!.onerror?.({ error: 'canceled' } as SpeechSynthesisErrorEvent) },
  } as SpeechSynthesis
  const log: string[] = []
  const queue = queueSpeech(synth, ['前文', '甲', '乙', '丙'], 1, { lang: 'zh' } as SpeechSynthesisVoice, 1.25, {
    started: () => log.push('start'), boundary: () => log.push('boundary'),
    finished: () => log.push('end'), failed: () => log.push('error'),
  })
  queue.start()
  assert.deepEqual(pending.map(item => item.text), ['甲', '乙', '丙'])
  const event = {} as SpeechSynthesisEvent
  pending[0]!.onstart?.(event)
  pending[0]!.onend?.(event)
  pending[0]!.onend?.(event)
  pending[1]!.onstart?.(event)
  queue.cancel()
  pending[1]!.onend?.(event)
  assert.deepEqual(log, ['start', 'end', 'start'])
})

test('requests playback and releases media handlers and the prior audio mode', (t) => {
  const audio = { type: 'auto' }
  const handlers = new Map<string, (() => void) | null>()
  const media = { playbackState: 'none', setActionHandler(key: string, handler: (() => void) | null) { handlers.set(key, handler) } }
  for (const [key, value] of Object.entries({ audioSession: audio, mediaSession: media })) {
    Object.defineProperty(navigator, key, { configurable: true, value })
    t.after(() => { Reflect.deleteProperty(navigator, key) })
  }
  const log: boolean[] = []
  const controls = speechControls('正文', '阅读', paused => log.push(paused), () => {})
  assert.equal(audio.type, 'playback')
  handlers.get('pause')?.()
  controls.state('paused')
  assert.equal(media.playbackState, 'paused')
  handlers.get('play')?.()
  assert.deepEqual(log, [true, false])
  controls.release()
  assert.equal(audio.type, 'auto')
  assert.equal(media.playbackState, 'none')
  assert.deepEqual([...handlers.values()], [null, null, null])
})
