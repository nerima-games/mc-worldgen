import { describe, expect, it } from '@effect/vitest'
import { Effect, Result } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import type { ChunkCoord } from '@nerima-games/mc-kernel'
import {
  ChunkCapacity,
  generatedChunkSource,
  makePersistentChunkStore,
  type ChunkSource,
} from '../src/application/chunk-store'
import { BLOCK } from '../src/domain/biome'
import type { Chunk } from '../src/domain/chunk'
import { blockIndex, CHUNK_HEIGHT, CHUNK_SIZE_XZ, DEEPSLATE_CEILING } from '../src/domain/constants'
import {
  GRAVEL_ATTEMPTS_PER_CHUNK,
  GRAVEL_BLOB_SIZE,
  GRAVEL_DISTRIBUTION,
  GRAVEL_HOST_BLOCKS,
  GRAVEL_MAX_Y,
  GRAVEL_MIN_Y,
  placeGravelAttempt,
  placeGravelBlobs,
} from '../src/domain/gravel'
import { ORE_BLOCK } from '../src/domain/ore'
import { chunkAxis, noiseSeed, validatedChunkCoord } from './fixtures/validated-inputs'
import { generateChunkAt } from './helpers/unwrapped-worldgen'

const BLOCK_COUNT = CHUNK_HEIGHT * CHUNK_SIZE_XZ * CHUNK_SIZE_XZ
const SAMPLE_COORD: ChunkCoord = validatedChunkCoord(3, 5)

const solidOverworldBlocks = (): Uint16Array => {
  const blocks = new Uint16Array(BLOCK_COUNT)
  for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
    for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
      for (let y = 0; y < CHUNK_HEIGHT; y += 1) {
        blocks[blockIndex(x, y, z)] = y === 0
          ? BLOCK.BEDROCK
          : y < DEEPSLATE_CEILING
            ? BLOCK.DEEPSLATE
            : BLOCK.STONE
      }
    }
  }
  return blocks
}

const countGravel = (blocks: ArrayLike<number>): number => {
  let count = 0
  for (let index = 0; index < blocks.length; index += 1) {
    if (blocks[index] === BLOCK.GRAVEL) {
      count += 1
    }
  }
  return count
}

const hasGravelBelow = (blocks: ArrayLike<number>, maxY: number): boolean => {
  for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
    for (let y = 0; y <= maxY; y += 1) {
      for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
        if (blocks[blockIndex(x, y, z)] === BLOCK.GRAVEL) {
          return true
        }
      }
    }
  }
  return false
}

describe('underground gravel blobs (Java Edition ore_gravel)', () => {
  it.effect('uses the vanilla configured- and placed-feature values', () =>
    Effect.sync(() => {
      expect(GRAVEL_BLOB_SIZE).toBe(33)
      expect(GRAVEL_ATTEMPTS_PER_CHUNK).toBe(14)
      expect(GRAVEL_MIN_Y).toBe(-64)
      expect(GRAVEL_MAX_Y).toBe(320)
      expect(GRAVEL_DISTRIBUTION).toBe('uniform')
      expect(GRAVEL_HOST_BLOCKS).toStrictEqual([BLOCK.STONE, BLOCK.DEEPSLATE])
    }),
  )

  it.effect('draws the inclusive stored endpoints and skips out-of-buffer height draws', () =>
    Effect.sync(() => {
      const nextWith = (values: ReadonlyArray<number>, fallback?: number): (() => number) => {
        let index = 0
        return () => {
          const value = values[index]
          index += 1
          if (value === undefined) {
            if (fallback === undefined) {
              throw new Error('gravel attempt consumed more draws than expected')
            }
            return fallback
          }
          return value
        }
      }
      const nextDrawForY = (y: number): number =>
        (y - GRAVEL_MIN_Y + 0.5) / (GRAVEL_MAX_Y - GRAVEL_MIN_Y + 1)

      const below = new Uint16Array(BLOCK_COUNT).fill(BLOCK.DEEPSLATE)
      placeGravelAttempt(below, nextWith([0.5, 0, 0.5]))
      expect(countGravel(below)).toBe(0)

      const above = new Uint16Array(BLOCK_COUNT).fill(BLOCK.STONE)
      placeGravelAttempt(above, nextWith([0.5, 0.999999, 0.5]))
      expect(countGravel(above)).toBe(0)

      const lowestStored = new Uint16Array(BLOCK_COUNT).fill(BLOCK.DEEPSLATE)
      placeGravelAttempt(lowestStored, nextWith([0.5, nextDrawForY(0), 0.5], 0.5))
      expect(lowestStored[blockIndex(8, 0, 8)]).toBe(BLOCK.GRAVEL)

      const highestStored = new Uint16Array(BLOCK_COUNT).fill(BLOCK.STONE)
      placeGravelAttempt(highestStored, nextWith([0.5, nextDrawForY(CHUNK_HEIGHT - 1), 0.5], 0.5))
      expect(highestStored[blockIndex(8, CHUNK_HEIGHT - 1, 8)]).toBe(BLOCK.GRAVEL)
    }),
  )

  it.effect('replaces only stone and deepslate, so every other block survives', () =>
    Effect.sync(() => {
      const blocks = solidOverworldBlocks()
      blocks[blockIndex(0, 10, 0)] = BLOCK.BEDROCK
      blocks[blockIndex(1, 10, 0)] = BLOCK.DIRT
      blocks[blockIndex(2, 10, 0)] = BLOCK.SAND
      blocks[blockIndex(3, 10, 0)] = BLOCK.WATER
      blocks[blockIndex(4, 10, 0)] = BLOCK.AIR
      blocks[blockIndex(5, 10, 0)] = ORE_BLOCK.COAL
      const before = blocks.slice()

      placeGravelBlobs(blocks, noiseSeed(0), SAMPLE_COORD)

      let stoneReplaced = 0
      let deepslateReplaced = 0
      for (let index = 0; index < blocks.length; index += 1) {
        if (blocks[index] === before[index]) {
          continue
        }
        expect(blocks[index]).toBe(BLOCK.GRAVEL)
        const original = before[index]
        expect(original === BLOCK.STONE || original === BLOCK.DEEPSLATE).toBe(true)
        if (original === BLOCK.STONE) {
          stoneReplaced += 1
        } else {
          deepslateReplaced += 1
        }
      }
      expect(stoneReplaced).toBeGreaterThan(0)
      expect(deepslateReplaced).toBeGreaterThan(0)

      for (const nonHost of [BLOCK.AIR, BLOCK.BEDROCK, BLOCK.DIRT, BLOCK.SAND, BLOCK.WATER, ORE_BLOCK.COAL]) {
        const untouched = new Uint16Array(BLOCK_COUNT).fill(nonHost)
        const snapshot = untouched.slice()
        placeGravelBlobs(untouched, noiseSeed(123), SAMPLE_COORD)
        expect(untouched).toStrictEqual(snapshot)
      }
    }),
  )

  it.effect('requires deepslate below the deepslate ceiling and stone above it', () =>
    Effect.sync(() => {
      const inverted = new Uint16Array(BLOCK_COUNT)
      for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
        for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
          for (let y = 0; y < CHUNK_HEIGHT; y += 1) {
            inverted[blockIndex(x, y, z)] = y < DEEPSLATE_CEILING ? BLOCK.STONE : BLOCK.DEEPSLATE
          }
        }
      }
      const before = inverted.slice()

      placeGravelBlobs(inverted, noiseSeed(0), SAMPLE_COORD)

      expect(inverted).toStrictEqual(before)
    }),
  )

  it.effect('changes every seed and leaves decoration independent of the gravel pass', () =>
    Effect.sync(() => {
      const seedAndWitness = [
        { cx: 0, cz: 0, seed: 0 },
        { cx: 0, cz: 0, seed: 1 },
        { cx: 3, cz: 5, seed: 42 },
        { cx: 0, cz: 0, seed: 77 },
        { cx: 0, cz: 0, seed: 206 },
        { cx: 4, cz: 5, seed: 1337 },
        { cx: 4, cz: 5, seed: 20260726 },
      ] as const
      for (const sample of seedAndWitness) {
        const seedNumber = sample.seed
        const seed = noiseSeed(seedNumber)
        const cx = chunkAxis(sample.cx)
        const cz = chunkAxis(sample.cz)
        const decorated = generateChunkAt(seed, cx, cz)
        const bare = generateChunkAt(seed, cx, cz, { decorate: false })

        expect(countGravel(bare.blocks), `seed ${String(seedNumber)} has no gravel`).toBeGreaterThan(0)
        expect(
          hasGravelBelow(bare.blocks, 40),
          `seed ${String(seedNumber)} has no underground gravel below Y=40`,
        ).toBe(true)

        let decoratedGravel = 0
        let bareGravel = 0
        for (let index = 0; index < decorated.blocks.length; index += 1) {
          if (decorated.blocks[index] === BLOCK.GRAVEL) {
            decoratedGravel += 1
            expect(bare.blocks[index]).toBe(BLOCK.GRAVEL)
          }
          if (bare.blocks[index] === BLOCK.GRAVEL) {
            bareGravel += 1
          }
        }
        expect(decoratedGravel).toBe(bareGravel)
      }
    }),
  )

  it.effect('keeps a saved chunk as saved and puts gravel only into ungenerated chunks', () =>
    Effect.gen(function* () {
      const seed = noiseSeed(20260726)
      const savedCoord = validatedChunkCoord(4, 5)
      const freshCoord = validatedChunkCoord(5, 7)
      const current = generateChunkAt(seed, chunkAxis(4), chunkAxis(5))
      const legacyBlocks = current.blocks.slice()
      for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
        for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
          for (let y = 0; y < CHUNK_HEIGHT; y += 1) {
            const index = blockIndex(x, y, z)
            if (legacyBlocks[index] === BLOCK.GRAVEL) {
              legacyBlocks[index] = y < DEEPSLATE_CEILING ? BLOCK.DEEPSLATE : BLOCK.STONE
            }
          }
        }
      }
      const legacy: Chunk = { ...current, blocks: legacyBlocks, coord: savedCoord }
      expect(countGravel(legacyBlocks)).toBe(0)
      expect(countGravel(current.blocks)).toBeGreaterThan(0)

      const storage = yield* makeInMemoryStorage
      const context = { dimension: 'overworld' as const, worldId: 'gravel-saved-chunk' }
      const capacity = Result.getOrThrow(ChunkCapacity.result(4))
      const legacySource: ChunkSource = (coord) => Effect.succeed({ ...legacy, coord })
      const first = yield* makePersistentChunkStore(legacySource, context, capacity).pipe(
        Effect.provideService(StoragePort, storage),
      )
      yield* first.load(savedCoord)
      yield* first.unload(savedCoord)

      const second = yield* makePersistentChunkStore(generatedChunkSource(seed), context, capacity).pipe(
        Effect.provideService(StoragePort, storage),
      )
      const restored = yield* second.load(savedCoord)
      expect(restored.blocks).toStrictEqual(legacyBlocks)
      expect(restored.blocks).not.toStrictEqual(current.blocks)

      const fresh = yield* second.load(freshCoord)
      expect(hasGravelBelow(fresh.blocks, 40)).toBe(true)
    }),
  )
})
