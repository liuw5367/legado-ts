import assert from 'node:assert/strict'
import test from 'node:test'
import { speechRequest } from '../server/edge-speech.ts'
import { audioParts, edgePlayer } from '../src/lib/edge-player.ts'
import { edgeTextLimit } from '../shared/edge-speech.ts'

const voice = 'zh-CN-XiaoxiaoNeural'

test('分批保留所有短句，服务端限制文本与发音人', () => {
  const chunks = Array.from({ length: 55 }, (_, i) => String(i) + '正文'.repeat(55))
  const parts = audioParts(chunks)
  assert.ok(parts.length > 1)
  assert.ok(parts[0]!.length <= 180)
  assert.ok(parts[1]!.length > 720)
  assert.deepEqual(parts.join('\n').split('\n'), chunks)
  for (const text of parts) assert.ok(speechRequest.safeParse({ text, voice }).success)
  for (const text of [' ', '字'.repeat(edgeTextLimit + 1)]) assert.ok(!speechRequest.safeParse({ text, voice }).success)
  assert.ok(!speechRequest.safeParse({ text: '正文', voice: 'constructor' }).success)
})

test('首段提前播放，后续失败不打断，重试仅加载缺失片段', async t => {
  let plays = 0
  let url = ''
  let audio: FakeAudio
  class FakeAudio {
    constructor() { audio = this }
    onended?: () => void
    src = ''
    play() { plays++; url = this.src }
    pause() {}
    removeAttribute() {}
    load() {}
  }
  Object.defineProperty(globalThis, 'Audio', { configurable: true, value: FakeAudio })
  t.after(() => { Reflect.deleteProperty(globalThis, 'Audio') })
  const requested: string[] = []
  const errors: string[] = []
  const player = edgePlayer(Array.from({ length: 7 }, (_, i) => String(i).repeat(120)), '章', '书', 1,
    async text => {
      requested.push(text)
      if (requested.length === 2) throw new Error('中断')
      return new Blob([text[0]!])
    }, { preparing() {}, status() {}, progress() {}, done() {}, stop() {}, error(message) { errors.push(message) } })
  await player.play()
  assert.equal(plays, 1)
  assert.deepEqual(errors, [])
  assert.equal(await (await fetch(url)).text(), '0')
  audio!.onended!()
  assert.deepEqual(errors, ['中断'])
  await player.play()
  assert.equal(plays, 2)
  assert.equal(requested.length, 3)
  assert.equal(requested[1], requested[2])
  assert.equal(await (await fetch(url)).text(), '1')
  player.release()
  await assert.rejects(fetch(url))
})

test('首段无需等待下一批，暂停不被预取打断，剩余内容按顺序合并播放', async t => {
  const urls: string[] = []
  let audio: FakeAudio
  class FakeAudio {
    constructor() { audio = this }
    src = ''
    onended?: () => void
    play() { urls.push(this.src) }
    pause() {}
    removeAttribute() {}
    load() {}
  }
  Object.defineProperty(globalThis, 'Audio', { configurable: true, value: FakeAudio })
  t.after(() => { Reflect.deleteProperty(globalThis, 'Audio') })
  let resolveNext!: (blob: Blob) => void
  const next = new Promise<Blob>(resolve => { resolveNext = resolve })
  let count = 0
  let done = false
  const chunks = Array.from({ length: 14 }, () => '字'.repeat(120))
  const player = edgePlayer(chunks, '章', '书', 1, async () => {
    count++
    return count === 2 ? next : new Blob([String(count)])
  }, { preparing() {}, status() {}, progress() {}, done() { done = true }, stop() {}, error: assert.fail })
  await player.play()
  assert.equal(count, 2)
  assert.equal(urls.length, 1)
  player.pause()
  resolveNext(new Blob(['2']))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(count, 3)
  assert.equal(urls.length, 1)
  await player.play()
  assert.equal(urls[0], urls[1])
  audio!.onended!()
  assert.equal(await (await fetch(urls[2]!)).text(), '23')
  assert.equal(done, false)
  audio!.onended!()
  assert.ok(done)
  player.release()
})
