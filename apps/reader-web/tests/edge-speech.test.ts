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
  assert.deepEqual(parts.join('\n').split('\n'), chunks)
  for (const text of parts) assert.ok(speechRequest.safeParse({ text, voice }).success)
  for (const text of [' ', '字'.repeat(edgeTextLimit + 1)]) assert.ok(!speechRequest.safeParse({ text, voice }).success)
  assert.ok(!speechRequest.safeParse({ text: '正文', voice: 'constructor' }).success)
})

test('重试保留已生成片段，整章只播放一个音频，结束释放资源', async t => {
  let plays = 0
  let url = ''
  class FakeAudio {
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
  assert.deepEqual(errors, ['中断'])
  assert.equal(plays, 0)
  await player.play()
  assert.equal(plays, 1)
  assert.equal(requested.length, 3)
  assert.equal(requested[1], requested[2])
  assert.equal(await (await fetch(url)).text(), '05')
  player.release()
  await assert.rejects(fetch(url))
})
