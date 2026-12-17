import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'
import { z } from 'zod'
import { edgeTextLimit, edgeVoices } from '../shared/edge-speech.ts'

export const speechRequest = z.object({
  text: z.string().max(edgeTextLimit).trim().min(1),
  voice: z.string().refine(value => Object.hasOwn(edgeVoices, value)),
})

export async function synthesizeSpeech({ text, voice }: z.infer<typeof speechRequest>, signal: AbortSignal) {
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 10000, synthesisTimeoutMs: 35000 })
  const close = () => tts.close()
  signal.throwIfAborted()
  signal.addEventListener('abort', close, { once: true })
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
    signal.throwIfAborted()
    // SDK 接受 SSML，正文中的标签必须当作普通文字处理。
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    const { audioStream } = await tts.toStream(escaped)
    const buffers: Buffer[] = []
    for await (const data of audioStream) buffers.push(data)
    signal.throwIfAborted()
    const audio = Buffer.concat(buffers)
    if (!audio.length) throw new Error('未收到音频')
    return audio
  } finally {
    signal.removeEventListener('abort', close)
    close()
  }
}
