import { describe, expect, it } from '@effect/vitest'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { Effect, Result } from 'effect'
import { ChunkCapacity, makePersistentChunkStore } from '../src/application/chunk-store'
import { emptyBlocks } from '../src/domain/chunk'
import type { NaturalStructureChunk } from '../src/domain/natural-structure-types'
import { validatedBlockPosition as blockPosition, validatedChunkCoord as chunkCoord } from './fixtures/validated-inputs'

const COORD = chunkCoord(0, 0)

const MARKER: NaturalStructureChunk['naturalStructureMarkers'][number] = {
  structureId: 'structure',
  structureKind: 'village',
  kind: 'loot-chest',
  lootTable: 'village',
  ...blockPosition(1, 64, 1),
}

const CHUNK = {
  biomes: Array.from({ length: 256 }, () => 'PLAINS' as const),
  blocks: emptyBlocks(),
  coord: COORD,
  endFeatureIds: ['end-feature'],
  endFeatureMarkers: [],
  naturalStructureIds: ['structure'],
  naturalStructureMarkers: [MARKER],
}

type Metadata = Partial<Pick<NaturalStructureChunk, 'naturalStructureIds' | 'naturalStructureMarkers'>> & {
  readonly endFeatureIds?: ReadonlyArray<string>
}

const metadataOf = (chunk: unknown) => {
  const { endFeatureIds, naturalStructureIds, naturalStructureMarkers } = chunk as Metadata
  return { endFeatureIds, naturalStructureIds, naturalStructureMarkers }
}

const EXPECTED = { endFeatureIds: ['end-feature'], naturalStructureIds: ['structure'], naturalStructureMarkers: [MARKER] }

describe('structure metadata of a resident chunk', () => {
  it.effect('survives a snapshot and an unload/reload through persistence', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      const context = { dimension: 'overworld' as const, worldId: 'metadata' }
      const capacity = Result.getOrThrow(ChunkCapacity.result(1))
      const open = (source: Parameters<typeof makePersistentChunkStore>[0]) =>
        makePersistentChunkStore(source, context, capacity).pipe(Effect.provideService(StoragePort, storage))
      const first = yield* open(() => Effect.succeed(CHUNK))
      yield* first.load(COORD)

      expect(metadataOf(yield* first.snapshot(COORD))).toStrictEqual(EXPECTED)

      yield* first.unload(COORD)
      const second = yield* open(() => Effect.die('the chunk was saved'))

      expect(metadataOf(yield* second.load(COORD))).toStrictEqual(EXPECTED)
    }),
  )
})
