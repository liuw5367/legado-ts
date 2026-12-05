import assert from 'node:assert/strict'
import test from 'node:test'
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
