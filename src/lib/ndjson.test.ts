// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseNdjson } from './ndjson'

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

async function collect<T>(stream: ReadableStream<Uint8Array>): Promise<T[]> {
  const values: T[] = []
  for await (const value of parseNdjson<T>(stream)) values.push(value)
  return values
}

describe('parseNdjson', () => {
  it('yields one value per line', async () => {
    expect(await collect(streamOf('{"a":1}\n{"a":2}\n'))).toEqual([{ a: 1 }, { a: 2 }])
  })

  it('joins a value that is split across chunks', async () => {
    expect(await collect(streamOf('{"a":', '1}\n{"a"', ':2}\n'))).toEqual([{ a: 1 }, { a: 2 }])
  })

  it('ignores blank keep-alive lines', async () => {
    expect(await collect(streamOf('\n{"a":1}\n\n\n{"a":2}\n\n'))).toEqual([{ a: 1 }, { a: 2 }])
  })

  it('reads a last line that has no newline', async () => {
    expect(await collect(streamOf('{"a":1}\n{"a":2}'))).toEqual([{ a: 1 }, { a: 2 }])
  })

  it('keeps multi-byte characters that are split across chunks', async () => {
    const bytes = new TextEncoder().encode('{"name":"Zoë"}\n')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 12))
        controller.enqueue(bytes.slice(12))
        controller.close()
      },
    })
    expect(await collect(stream)).toEqual([{ name: 'Zoë' }])
  })

  it('cancels the stream when the consumer stops early', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":1}\n'))
      },
      cancel() {
        cancelled = true
      },
    })
    for await (const value of parseNdjson(stream)) {
      expect(value).toEqual({ a: 1 })
      break
    }
    expect(cancelled).toBe(true)
  })
})
