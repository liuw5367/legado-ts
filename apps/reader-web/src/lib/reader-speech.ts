import type { ReaderAnchor } from './reader-pagination.ts'

export function readerSpeechChunks(texts: readonly string[], start: ReaderAnchor): string[] {
  return texts.slice(start.paragraphIndex).flatMap((paragraph, index) => {
    const text = index === 0 ? paragraph.slice(start.offset) : paragraph
    // 在句末标点或换行后切分，保留标点供语音引擎停顿。
    return text.split(/(?<=[。！？!?；;\n])|(?<=\.)\s+/u).flatMap((sentence) => {
      const characters = Array.from(sentence.trim())
      const chunks: string[] = []
      for (let offset = 0; offset < characters.length; offset += 120) {
        const chunk = characters.slice(offset, offset + 120).join('').trim()
        if (chunk) chunks.push(chunk)
      }
      return chunks
    })
  })
}
