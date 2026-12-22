/* oxlint-disable id-length, max-lines-per-function, max-statements, no-magic-numbers, sort-imports */

import { describe, expect, it } from '@effect/vitest'
import { makeInMemoryStorage, StoragePort, type StorageService } from '@nerima-games/mc-save'
import { Effect, Option, Result } from 'effect'
import { makeChunkPersistence } from '../src/application/chunk-persistence'
import { ChunkCapacity, makePersistentChunkStore } from '../src/application/chunk-store'
import { emptyBlocks, type Chunk } from '../src/domain/chunk'
import { COMPACT_STRUCTURE_DESCRIPTORS, COMPACT_STRUCTURE_KINDS } from '../src/domain/compact-structure-data'
import { blockIndex, CHUNK_SIZE_XZ } from '../src/domain/constants'
import { BLOCK } from '../src/domain/biome'
import { nearestStrongholdSite, STRONGHOLD_FLOOR_Y, type OverworldTerrainSampler } from '../src/domain/structure-siting'
import { applyNaturalStructurePlansToChunk } from '../src/domain/natural-structure-application'
import { generateChunk, planCompactStructureForRegion, type NaturalStructurePlan } from './helpers/unwrapped-worldgen'
import * as validated from './fixtures/validated-inputs'
import { STRONGHOLD_BLOCK } from '../src/domain/stronghold'
import type { NaturalStructureChunk } from '../src/domain/natural-structure-types'
import { GOLDEN_SEED } from '../scripts/golden-fixture'

const context = { dimension: 'overworld' as const, worldId: 'loot-markers' }
const ONE_CHUNK_CAPACITY = Result.getOrThrow(ChunkCapacity.result(1))

const emptyChunk = (cx: number, cz: number): Chunk => ({
  biomes: Array.from({ length: 256 }, () => 'PLAINS' as const),
  blocks: emptyBlocks(),
  coord: validated.validatedChunkCoord(cx, cz),
})

const makePersistence = (storage: StorageService) =>
  makeChunkPersistence(context).pipe(Effect.provideService(StoragePort, storage))

const compactPlan = (kind: (typeof COMPACT_STRUCTURE_KINDS)[number]): NaturalStructurePlan => {
  const [biome] = COMPACT_STRUCTURE_DESCRIPTORS[kind].allowedBiomes
  if (biome === undefined) {throw new Error(`missing biome for ${kind}`)}
  const sampler: OverworldTerrainSampler = () => ({
    biome,
    seaLevel: validated.blockAxis(63),
    surfaceY: validated.blockAxis(70),
  })
  for (let regionX = -32; regionX <= 32; regionX += 1) {
    for (let regionZ = -32; regionZ <= 32; regionZ += 1) {
      const plan = planCompactStructureForRegion(validated.noiseSeed(20260820), kind, regionX, regionZ, sampler)
      if (Option.isSome(plan)) {return plan.value}
    }
  }
  throw new Error(`no ${kind} plan in the search range`)
}

describe('loot chest marker persistence', () => {
  for (const kind of COMPACT_STRUCTURE_KINDS) {
    it.effect(`saves and reloads the chunk holding the ${kind} chest`, () =>
      Effect.gen(function* () {
        const plan = compactPlan(kind)
        const chest = plan.markers[0]
        if (chest === undefined) {throw new Error(`no chest marker for ${kind}`)}
        const cx = Math.floor(chest.x / CHUNK_SIZE_XZ)
        const cz = Math.floor(chest.z / CHUNK_SIZE_XZ)
        const generated = applyNaturalStructurePlansToChunk(emptyChunk(cx, cz), [plan])
        const persistence = yield* makePersistence(yield* makeInMemoryStorage)

        yield* persistence.save(generated)
        const restored = Option.getOrThrow(yield* persistence.load(generated.coord)) as unknown as NaturalStructureChunk
        expect(restored.blocks).toStrictEqual(generated.blocks)
        expect(restored.naturalStructureMarkers).toStrictEqual(generated.naturalStructureMarkers)
      }),
    )
  }
})

describe('stronghold corridor chest', () => {
  const chestSite = () => {
    const site = nearestStrongholdSite(GOLDEN_SEED, validated.blockAxis(0), validated.blockAxis(0))
    if (Option.isNone(site)) {throw new Error('expected a stronghold site')}
    const x = site.value.x + 9
    const z = site.value.z + 1
    const cx = Math.floor(x / CHUNK_SIZE_XZ)
    const cz = Math.floor(z / CHUNK_SIZE_XZ)
    const index = blockIndex(x - cx * CHUNK_SIZE_XZ, STRONGHOLD_FLOOR_Y + 1, z - cz * CHUNK_SIZE_XZ)
    return { cx, cz, index, x, z }
  }
  const lootMarkers = (chunk: NaturalStructureChunk) =>
    chunk.naturalStructureMarkers.filter((marker) => marker.kind === 'loot-chest' && marker.lootTable === 'stronghold')

  it.effect('puts one marked chest in the corridor of a newly generated chunk', () =>
    Effect.sync(() => {
      const { cx, cz, index, x, z } = chestSite()
      const chunk = generateChunk(GOLDEN_SEED, validated.validatedChunkCoord(cx, cz))
      expect(lootMarkers(chunk)).toStrictEqual([
        expect.objectContaining({ structureKind: 'stronghold', x, y: STRONGHOLD_FLOOR_Y + 1, z }),
      ])
      expect(chunk.blocks[index]).toBe(STRONGHOLD_BLOCK.CHEST)
    }),
  )

  it.effect('leaves a chunk saved without the chest unchanged', () =>
    Effect.gen(function* () {
      const { cx, cz, index } = chestSite()
      const current = generateChunk(GOLDEN_SEED, validated.validatedChunkCoord(cx, cz))
      const blocks = current.blocks.slice()
      blocks[index] = BLOCK.AIR
      const chest = new Set(lootMarkers(current))
      const saved: NaturalStructureChunk = {
        ...current,
        blocks,
        naturalStructureMarkers: current.naturalStructureMarkers.filter((marker) => !chest.has(marker)),
      }
      const storage = yield* makeInMemoryStorage
      const persistence = yield* makePersistence(storage)
      yield* persistence.save(saved)

      const store = yield* makePersistentChunkStore(() => Effect.succeed(current), context, ONE_CHUNK_CAPACITY).pipe(
        Effect.provideService(StoragePort, storage),
      )
      const restored = (yield* store.load(saved.coord)) as unknown as NaturalStructureChunk

      expect(restored.blocks).toStrictEqual(saved.blocks)
      expect(restored.naturalStructureMarkers).toStrictEqual(saved.naturalStructureMarkers)
    }),
  )
})
