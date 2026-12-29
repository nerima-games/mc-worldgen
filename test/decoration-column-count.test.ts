import { describe, expect, it } from '@effect/vitest'
import { vi } from 'vitest'
import { columnIndexForKnownLocalRange } from '../src/domain/chunk'
import { generateChunkAt } from './helpers/unwrapped-worldgen'
import { chunkAxis, noiseSeed } from './fixtures/validated-inputs'

vi.mock('../src/domain/chunk', async () => {
  const actual = await vi.importActual<typeof import('../src/domain/chunk')>('../src/domain/chunk')
  return { ...actual, columnIndexForKnownLocalRange: vi.fn(actual.columnIndexForKnownLocalRange) }
})

describe('decoration column traversal', () => {
  it('avoids a second full traversal of ground-cover column data', () => {
    const index = vi.mocked(columnIndexForKnownLocalRange)
    const generate = (decorate: boolean): number => {
      index.mockClear()
      generateChunkAt(noiseSeed(20260726), chunkAxis(-28), chunkAxis(-52), { decorate })
      return index.mock.calls.length
    }
    const undecorated = generate(false)
    const decorated = generate(true)
    expect(decorated - undecorated).toBeLessThanOrEqual(16 * 16 * 5)
  })
})
