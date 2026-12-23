/* oxlint-disable id-length, max-lines-per-function, max-statements, no-magic-numbers, sort-imports */

import { describe, expect, it } from '@effect/vitest'
import { BLOCK_IDS, BlockId } from '@nerima-games/mc-kernel'
import { decodeBlockState, defaultBlockState, encodeBlockState } from '@nerima-games/mc-kernel/domain/block-state'
import { decodeSave, encodeSave, loadFrom, makeInMemoryStorage, SaveKey, saveTo, StoragePort, sealSaveEnvelope, saveEnvelope } from '@nerima-games/mc-save'
import { Effect, Option, Result } from 'effect'
import {
  CHUNK_FORMAT,
  CHUNK_FORMAT_NAME,
  CHUNK_FORMAT_V3,
  chunkIntegrityFailureFromSaveDecodeError,
  type ChunkEncoded,
  type ChunkEncodedV3,
} from '../src/domain/chunk-format'
import { BLOCK } from '../src/domain/biome'
import { type ChunkWithBlockStates, emptyBlocks, emptyBlockStates, withDefaultBlockStates } from '../src/domain/chunk'
import type { EndFeatureChunk } from '../src/domain/end-features'
import type { NaturalStructureChunk } from '../src/domain/natural-structure-types'
import { CHUNK_VOLUME } from '../src/domain/constants'
import { generateChunk, generateEndChunk, generateNetherChunk } from './helpers/unwrapped-worldgen'
import * as validated from './fixtures/validated-inputs'

const SEED = validated.noiseSeed(20260728)
const BIOMES = Array.from({ length: 256 }, () => 'PLAINS' as const)
const LARGEST_NATURAL_RECORD_BYTES = 40 * 1024

const materialized = (chunk: Parameters<typeof withDefaultBlockStates>[0]): ChunkWithBlockStates =>
  Result.getOrThrow(withDefaultBlockStates(chunk))

const encodedDefaultState = (blockId: number): number => {
  const id = BlockId(blockId)
  return Result.getOrThrow(encodeBlockState(id, Result.getOrThrow(defaultBlockState(id))))
}

/** Every cell differs from its neighbour, so no run is longer than one cell. */
const incompressibleChunk = (): ChunkWithBlockStates => {
  const ids = Object.values(BLOCK_IDS)
  const blocks = emptyBlocks().map((_unused, index) => ids[index % ids.length] ?? 0)
  return {
    biomes: BIOMES,
    blockStates: emptyBlockStates().map((_unused, index) => encodedDefaultState(blocks[index] ?? 0)),
    blocks,
    coord: validated.validatedChunkCoord(-1, 1),
  }
}

const airChunk = (): ChunkWithBlockStates =>
  materialized({ biomes: BIOMES, blocks: emptyBlocks(), coord: validated.validatedChunkCoord(0, 0) })

const naturalChunks = (): ReadonlyArray<readonly [string, ChunkWithBlockStates]> => [
  ['overworld', materialized(generateChunk(SEED, validated.validatedChunkCoord(3, -5)))],
  ['nether', materialized(generateNetherChunk(SEED, validated.validatedChunkCoord(3, -5)))],
  ['end', materialized(generateEndChunk(SEED, validated.validatedChunkCoord(0, 0)))],
]

/** The first block whose kernel codec accepts a state other than its default. */
const statefulBlock = (): Readonly<{ id: number; state: number }> => {
  for (const id of Object.values(BLOCK_IDS)) {
    const fallback = encodedDefaultState(id)
    for (let state = 1; state <= 0xff; state += 1) {
      if (state !== fallback && Result.isSuccess(decodeBlockState(BlockId(id), state))) {return { id, state }}
    }
  }
  throw new Error('no block has a non-default state')
}

const NON_DEFAULT = statefulBlock()

type StoredChunk = ChunkWithBlockStates &
  Partial<Pick<EndFeatureChunk, 'endFeatureIds' | 'endFeatureMarkers'>> &
  Partial<Pick<NaturalStructureChunk, 'naturalStructureIds' | 'naturalStructureMarkers'>>

/** One non-default state and an entry in each of the four structure metadata arrays. */
const markedChunk = (): StoredChunk => {
  const air = airChunk()
  const blocks = air.blocks.slice()
  const blockStates = air.blockStates.slice()
  blocks[0] = NON_DEFAULT.id
  blockStates[0] = NON_DEFAULT.state
  const at = { x: validated.blockAxis(1), y: validated.blockAxis(64), z: validated.blockAxis(2) }
  return {
    ...air,
    blockStates,
    blocks,
    endFeatureIds: ['end-crystal:0'],
    endFeatureMarkers: [
      { at, block: BLOCK.BEDROCK, featureId: 'end-crystal:0', invulnerable: true, kind: 'end-crystal' },
      { center: at, featureId: 'end-crystal:0', kind: 'end-crystal-cage', material: 'iron_bars', maxY: validated.blockAxis(70), minY: validated.blockAxis(64), radius: 3 },
    ],
    naturalStructureIds: ['desert-pyramid:0'],
    naturalStructureMarkers: [{ ...at, kind: 'loot-chest', lootTable: 'desert-pyramid', structureId: 'desert-pyramid:0', structureKind: 'desert-pyramid' }],
  }
}

const sealed = <Value, Encoded>(format: Parameters<typeof encodeSave<Value, Encoded>>[0], value: Value) =>
  encodeSave(format, value).pipe(Effect.flatMap((draft) => Effect.fromResult(sealSaveEnvelope(draft))))

const expectSameChunk = (actual: StoredChunk, expected: StoredChunk): void => {
  expect(actual.coord).toStrictEqual(expected.coord)
  expect(actual.biomes).toStrictEqual(expected.biomes)
  expect(actual.blocks).toStrictEqual(expected.blocks)
  expect(actual.blockStates).toStrictEqual(expected.blockStates)
  expect(actual.endFeatureIds).toStrictEqual(expected.endFeatureIds ?? [])
  expect(actual.endFeatureMarkers).toStrictEqual(expected.endFeatureMarkers ?? [])
  expect(actual.naturalStructureIds).toStrictEqual(expected.naturalStructureIds ?? [])
  expect(actual.naturalStructureMarkers).toStrictEqual(expected.naturalStructureMarkers ?? [])
}

/** Little-endian `[value, length]` runs, written by hand so the test owns the wire layout. */
const runs = (valueBytes: 2 | 4, ...pairs: ReadonlyArray<readonly [value: number, length: number]>): string => {
  const bytes = Buffer.alloc(pairs.length * (valueBytes + 2))
  for (const [index, [value, length]] of pairs.entries()) {
    const offset = index * (valueBytes + 2)
    bytes.writeUIntLE(value, offset, valueBytes)
    bytes.writeUInt16LE(length, offset + valueBytes)
  }
  return bytes.toString('base64')
}

const AIR_PAYLOAD: ChunkEncoded = Effect.runSync(
  Effect.map(encodeSave(CHUNK_FORMAT, airChunk()), (envelope) => envelope.payload as ChunkEncoded),
)

const rejectionOf = (patch: Partial<ChunkEncoded>) =>
  Effect.flip(decodeSave(CHUNK_FORMAT, saveEnvelope(validated.saveFormatName(CHUNK_FORMAT_NAME), CHUNK_FORMAT.version, {
    ...AIR_PAYLOAD,
    ...patch,
  }))).pipe(Effect.map((error) => String(error.cause)))

describe('CHUNK_FORMAT v4: run-length encoded block buffers', () => {
  for (const [name, chunk] of [...naturalChunks(), ['all-different', incompressibleChunk()] as const, ['all-air', airChunk()] as const, ['structure-marked end', markedChunk()] as const]) {
    it.effect(`CF-V4-1: an ${name} chunk survives a write and a read`, () =>
      Effect.gen(function* () {
        const storage = yield* makeInMemoryStorage
        const key = SaveKey(`chunk/${name}`)
        yield* saveTo(CHUNK_FORMAT, key, chunk).pipe(Effect.provideService(StoragePort, storage))
        const restored = yield* loadFrom(CHUNK_FORMAT, key).pipe(Effect.provideService(StoragePort, storage))
        expectSameChunk(Option.getOrThrow(restored), chunk)
      }),
    )
  }

  it.effect('CF-V4-2: a single run stops at 65535 cells and the rest starts another', () =>
    Effect.sync(() => {
      expect(AIR_PAYLOAD.blocks).toBe(runs(2, [0, 65_535], [0, 1]))
      expect(AIR_PAYLOAD.blockStates).toBe(runs(4, [0, 65_535], [0, 1]))
    }),
  )

  it.effect('CF-V4-2: values are written little-endian', () =>
    Effect.gen(function* () {
      const envelope = yield* sealed(CHUNK_FORMAT, markedChunk())
      const payload = envelope.payload as ChunkEncoded
      expect(payload.blocks).toBe(runs(2, [NON_DEFAULT.id, 1], [0, 65_535]))
      expect(payload.blockStates).toBe(runs(4, [NON_DEFAULT.state, 1], [0, 65_535]))
    }),
  )

  it.effect('CF-V4-3: a v3 record is read through the current format', () =>
    Effect.gen(function* () {
      expect(CHUNK_FORMAT.version).toBe(4)
      expect(CHUNK_FORMAT.migrations?.map((migration) => migration.fromVersion)).toStrictEqual([3])
      const storage = yield* makeInMemoryStorage
      const key = SaveKey('chunk/v3')
      const chunk = markedChunk()
      yield* saveTo(CHUNK_FORMAT_V3, key, chunk).pipe(Effect.provideService(StoragePort, storage))
      const restored = yield* loadFrom(CHUNK_FORMAT, key).pipe(Effect.provideService(StoragePort, storage))
      expectSameChunk(Option.getOrThrow(restored), chunk)
    }),
  )

  it.effect('CF-V4-4: a damaged v3 section is still reported by name', () =>
    Effect.gen(function* () {
      const envelope = yield* sealed(CHUNK_FORMAT_V3, airChunk())
      const payload = envelope.payload as ChunkEncodedV3
      const blocks = Buffer.from(payload.blocks, 'base64')
      blocks[0] = 1
      const error = yield* Effect.flip(decodeSave(CHUNK_FORMAT, saveEnvelope(envelope.format, envelope.version, {
        ...payload,
        blocks: blocks.toString('base64'),
      })))
      expect(Option.getOrThrow(chunkIntegrityFailureFromSaveDecodeError(error)).section).toBe('blocks')
    }),
  )

  const fullStates = runs(4, [0, 65_535], [0, 1])
  const fullBlocks = runs(2, [0, 65_535], [0, 1])
  const rejections: ReadonlyArray<readonly [string, Partial<ChunkEncoded>, string]> = [
    ['blocks covering too few cells', { blocks: runs(2, [0, 65_535]) }, 'expected 65536 cells of block runs, received 65535'],
    ['blocks covering too many cells', { blocks: runs(2, [0, 65_535], [0, 2]) }, 'expected 65536 cells of block runs, received 65537'],
    ['states covering too few cells', { blockStates: runs(4, [0, 65_535]) }, 'expected 65536 cells of block-state runs, received 65535'],
    ['states covering too many cells', { blockStates: runs(4, [0, 65_535], [0, 2]) }, 'expected 65536 cells of block-state runs, received 65537'],
    ['an empty block run', { blocks: runs(2, [0, 65_535], [1, 0], [0, 1]) }, 'empty block run'],
    ['an empty state run', { blockStates: runs(4, [0, 0]) }, 'empty block-state run'],
    ['a torn block run', { blocks: Buffer.alloc(3).toString('base64') }, 'whole number of 4-byte block runs'],
    ['a torn block-state run', { blockStates: Buffer.alloc(3).toString('base64') }, 'whole number of 6-byte block-state runs'],
    ['more block runs than cells', { blocks: 'A'.repeat(400_000) }, 'base64 characters'],
    ['an unknown block ID', { blockStates: fullStates, blocks: runs(2, [65_000, 1], [0, 65_535]) }, 'invalid block state at cell 0'],
    ['a state its block does not have', { blockStates: runs(4, [0, 1], [99, 1], [0, 65_534]), blocks: fullBlocks }, 'invalid block state at cell 1'],
  ]

  for (const [name, patch, message] of rejections) {
    it.effect(`CF-V4-5: ${name} is refused`, () =>
      Effect.gen(function* () {
        expect(yield* rejectionOf(patch)).toContain(message)
      }),
    )
  }

  it.effect('CF-V4-6: a buffer of the wrong length cannot be written', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(encodeSave(CHUNK_FORMAT, { ...airChunk(), blockStates: new Uint32Array(1) }))
      expect(String(error.cause)).toContain(`expected ${String(CHUNK_VOLUME)} block-state cells, received 1`)
    }),
  )

  it.effect('CF-V4-8: a chunk with an unknown block ID and no states cannot be written', () =>
    Effect.gen(function* () {
      const blocks = emptyBlocks().fill(65_000)
      const error = yield* Effect.flip(encodeSave(CHUNK_FORMAT, { biomes: BIOMES, blocks, coord: airChunk().coord } as never))
      expect(String(error.cause)).toContain('cannot materialize default block states')
    }),
  )

  for (const [name, chunk] of naturalChunks()) {
    it.effect(`CF-V4-7: the natural ${name} record stays within 40 KB`, () =>
      Effect.gen(function* () {
        const envelope = yield* sealed(CHUNK_FORMAT, chunk)
        expect(Buffer.byteLength(JSON.stringify(envelope))).toBeLessThanOrEqual(LARGEST_NATURAL_RECORD_BYTES)
      }),
    )
  }
})
