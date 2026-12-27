import { describe, expect, it } from '@effect/vitest'
import { vi } from 'vitest'
import { treeCellCandidate } from '../src/domain/tree-placement'
import { generateChunkAt } from './helpers/unwrapped-worldgen'
import { chunkAxis, noiseSeed } from './fixtures/validated-inputs'

vi.mock('../src/domain/tree-placement', async () => {
  const actual = await vi.importActual<typeof import('../src/domain/tree-placement')>('../src/domain/tree-placement')
  return { ...actual, treeCellCandidate: vi.fn(actual.treeCellCandidate) }
})

describe('tree candidate generation', () => {
  it('computes at most one candidate per cell', () => {
    const candidate = vi.mocked(treeCellCandidate)
    candidate.mockClear()
    generateChunkAt(noiseSeed(20260726), chunkAxis(-28), chunkAxis(-52))
    expect(candidate).toHaveBeenCalledTimes(4)
  })

  it('does not compute candidates without decoration', () => {
    const candidate = vi.mocked(treeCellCandidate)
    candidate.mockClear()
    generateChunkAt(noiseSeed(20260726), chunkAxis(-28), chunkAxis(-52), { decorate: false })
    expect(candidate).not.toHaveBeenCalled()
  })
})
