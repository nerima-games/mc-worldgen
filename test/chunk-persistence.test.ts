import { describe, expect, it } from '@effect/vitest'
import * as validated from './fixtures/validated-inputs'
import {
  makeInMemoryStorage,
  saveEnvelope,
  sealSaveEnvelope,
  saveTo,
  StorageError,
  StoragePort,
  type StorageService,
} from '@nerima-games/mc-save'
import { Deferred, Effect, Fiber, Layer, Option, Result } from 'effect'
import { BLOCK_IDS, blockTypeOfId } from '@nerima-games/mc-kernel'
import { decodeBlockState, defaultBlockState, encodeBlockState } from '@nerima-games/mc-kernel/domain/block-state'
import { chunkSaveKey, makeChunkPersistence, type ChunkPersistenceContext } from '../src/application/chunk-persistence'
import {
  ChunkCapacity,
  ChunkStoreRegistry,
  PersistentChunkStoreRegistryLayer,
  makePersistentChunkStore,
  type ChunkSource,
} from '../src/application/chunk-store'
import { BLOCK } from '../src/domain/biome'
import { emptyBlocks, type Chunk, withDefaultBlockStates } from '../src/domain/chunk'
import { CHUNK_BIOME_COUNT, CHUNK_FORMAT, CHUNK_FORMAT_V1, CHUNK_FORMAT_V2, CHUNK_FORMAT_V3 } from '../src/domain/chunk-format'
import { blockIndex, CHUNK_VOLUME } from '../src/domain/constants'
import type { ChunkCoord } from '@nerima-games/mc-kernel'

const context: ChunkPersistenceContext = { worldId: 'world/one', dimension: 'overworld' }

const generatedChunk = (coord: ChunkCoord): Chunk => ({
  coord,
  blocks: emptyBlocks(),
  biomes: Array.from({ length: 256 }, () => 'PLAINS' as const),
})

const source: ChunkSource = (coord) => Effect.succeed(generatedChunk(coord))

const capacity = (value: number) => Result.getOrThrow(ChunkCapacity.result(value))
const TEST_CAPACITY = capacity(32)
const ONE_CHUNK_CAPACITY = capacity(1)
const TWO_CHUNK_CAPACITY = capacity(2)

const DOOR_BLOCK = BLOCK_IDS.find((blockId) => {
  const blockType = blockTypeOfId(blockId)
  return Result.isSuccess(blockType) && blockType.success === 'door'
})
if (DOOR_BLOCK === undefined) throw new Error('mc-kernel does not register the door block')

const makeStoreWith = (storage: StorageService, chunkCapacity: ChunkCapacity, chunkSource: ChunkSource = source) =>
  makePersistentChunkStore(chunkSource, context, chunkCapacity).pipe(Effect.provideService(StoragePort, storage))

describe('chunk persistence', () => {
    it('builds stable keys from typed world and dimension components', () => {
      const coord = validated.validatedChunkCoord(-2, 7)
      expect(chunkSaveKey({ worldId: 'a/b', dimension: 'overworld' }, coord)).toBe(
        'chunk/a%2Fb/overworld/-2/7',
      )
      expect(chunkSaveKey({ worldId: 'a', dimension: 'nether' }, coord)).toBe(
        'chunk/a/nether/-2/7',
      )
      expect(
        chunkSaveKey({ worldId: 'a', dimension: 'overworld' }, coord),
      ).not.toBe(chunkSaveKey({ worldId: 'a', dimension: 'nether' }, coord))
    })

  it.effect('persistent registry keeps each dimension in its own namespace', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      const worldId = 'registry-world'
      const coord = validated.validatedChunkCoord(0, 0)
      const registryLayer = () =>
        PersistentChunkStoreRegistryLayer(() => source, worldId, TEST_CAPACITY).pipe(
          Layer.provide(Layer.succeed(StoragePort, storage)),
        )
      const registry = yield* Effect.provide(ChunkStoreRegistry, registryLayer())
      const overworld = registry.forDimension('overworld')
      const nether = registry.forDimension('nether')
      const position = validated.validatedBlockPosition(0, 10, 0)

      expect(overworld).not.toBe(nether)
      yield* overworld.load(coord)
      yield* nether.load(coord)
      yield* overworld.setBlock(position, BLOCK.SAND)
      yield* nether.setBlock(position, BLOCK.STONE)
      yield* overworld.unload(coord)
      yield* nether.unload(coord)

      const overworldKey = chunkSaveKey({ dimension: 'overworld', worldId }, coord)
      const netherKey = chunkSaveKey({ dimension: 'nether', worldId }, coord)
      expect(overworldKey).not.toBe(netherKey)
      expect(Option.isSome(yield* storage.get(overworldKey))).toBe(true)
      expect(Option.isSome(yield* storage.get(netherKey))).toBe(true)

      const reopened = yield* Effect.provide(ChunkStoreRegistry, registryLayer())
      const restoredOverworld = yield* reopened.forDimension('overworld').load(coord)
      const restoredNether = yield* reopened.forDimension('nether').load(coord)

      expect(restoredOverworld.blocks[blockIndex(0, 10, 0)]).toBe(BLOCK.SAND)
      expect(restoredNether.blocks[blockIndex(0, 10, 0)]).toBe(BLOCK.STONE)
    }),
  )

  it.effect('loads storage before invoking the generator', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      const first = yield* makeStoreWith(storage, TEST_CAPACITY)
      const coord = validated.validatedChunkCoord(3, -4)
      yield* first.load(coord)
      yield* first.setBlock(validated.validatedBlockPosition(48, 10, -64), BLOCK.STONE)
      yield* first.unload(coord)

      let generated = false
      const second = yield* makeStoreWith(storage, TEST_CAPACITY, (missing) =>
        Effect.sync(() => {
          generated = true
          return generatedChunk(missing)
        }),
      )
      const restored = yield* second.load(coord)

      expect(generated).toBe(false)
      expect(restored.blocks[blockIndex(0, 10, 0)]).toBe(BLOCK.STONE)
    }),
  )

  it.effect('limits cold storage reads to four and waits the fifth load', () =>
    Effect.gen(function* (): Effect.gen.Return<void, unknown, import('effect').Scope.Scope> {
      const backing = yield* makeInMemoryStorage
      const enteredFourReads = yield* Deferred.make<void>()
      const startedFiveRequests = yield* Deferred.make<void>()
      const releaseReads = yield* Deferred.make<void>()
      let activeReads = 0
      let maxActiveReads = 0
      let readCalls = 0
      let startedRequests = 0

      const boundedStorage: StorageService = {
        ...backing,
        get: (key) =>
          Effect.acquireUseRelease(
            Effect.gen(function* () {
              activeReads += 1
              readCalls += 1
              maxActiveReads = Math.max(maxActiveReads, activeReads)
              if (activeReads === 4) yield* Deferred.succeed(enteredFourReads, undefined)
            }),
            () =>
              Effect.gen(function* () {
                yield* Deferred.await(releaseReads)
                return yield* backing.get(key)
              }),
            () =>
              Effect.sync(() => {
                activeReads -= 1
              }),
          ),
      }

      const store = yield* makeStoreWith(boundedStorage, TEST_CAPACITY)
      const coords = Array.from({ length: 5 }, (_, index) => validated.validatedChunkCoord(index, 0))
      const loads = Effect.forEach(
        coords,
        (coord) =>
          Effect.gen(function* () {
            startedRequests += 1
            if (startedRequests === 5) yield* Deferred.succeed(startedFiveRequests, undefined)
            return yield* store.load(coord)
          }),
        { concurrency: 'unbounded' },
      )
      const fiber = yield* loads.pipe(Effect.forkChild)

      yield* Deferred.await(enteredFourReads)
      yield* Deferred.await(startedFiveRequests)
      yield* Effect.yieldNow

      expect(readCalls).toBe(4)
      expect(maxActiveReads).toBe(4)

      yield* Deferred.succeed(releaseReads, undefined)
      yield* Fiber.join(fiber)

      expect(readCalls).toBe(5)
      expect(maxActiveReads).toBe(4)
      expect(activeReads).toBe(0)
    }).pipe(Effect.scoped),
  )

  it.effect('bounds concurrent source reads while full-store eviction persists dirty chunks', () =>
    Effect.gen(function* (): Effect.gen.Return<void, unknown, import('effect').Scope.Scope> {
      const backing = yield* makeInMemoryStorage
      const enteredFourSources = yield* Deferred.make<void>()
      const startedFiveRequests = yield* Deferred.make<void>()
      const releaseSources = yield* Deferred.make<void>()
      let trackSourceReads = false
      let activeSourceReads = 0
      let maxActiveSourceReads = 0
      let sourceReadCalls = 0
      let startedRequests = 0
      const gatedSource: ChunkSource = (coord) =>
        Effect.acquireUseRelease(
          Effect.gen(function* () {
            if (!trackSourceReads) return false
            activeSourceReads += 1
            sourceReadCalls += 1
            maxActiveSourceReads = Math.max(maxActiveSourceReads, activeSourceReads)
            if (activeSourceReads === 4) yield* Deferred.succeed(enteredFourSources, undefined)
            return true
          }),
          (tracked) =>
            Effect.gen(function* () {
              if (tracked) yield* Deferred.await(releaseSources)
              return generatedChunk(coord)
            }),
          (tracked) =>
            tracked
              ? Effect.sync(() => {
                  activeSourceReads -= 1
                })
              : Effect.void,
        )

      const store = yield* makeStoreWith(backing, TWO_CHUNK_CAPACITY, gatedSource)
      const dirtyCoords = [validated.validatedChunkCoord(0, 0), validated.validatedChunkCoord(1, 0)]
      const dirtyPositions = [
        validated.validatedBlockPosition(0, 10, 0),
        validated.validatedBlockPosition(16, 10, 0),
      ]
      yield* store.load(dirtyCoords[0]!)
      yield* store.load(dirtyCoords[1]!)
      yield* store.setBlock(dirtyPositions[0]!, BLOCK.SAND)
      yield* store.setBlock(dirtyPositions[1]!, BLOCK.GRAVEL)

      trackSourceReads = true
      const coldCoords = Array.from({ length: 5 }, (_, index) => validated.validatedChunkCoord(index + 2, 0))
      const loads = Effect.forEach(
        coldCoords,
        (coord) =>
          Effect.gen(function* () {
            startedRequests += 1
            if (startedRequests === 5) yield* Deferred.succeed(startedFiveRequests, undefined)
            return yield* store.load(coord)
          }),
        { concurrency: 'unbounded' },
      )
      const fiber = yield* loads.pipe(Effect.forkChild)

      yield* Deferred.await(enteredFourSources)
      yield* Deferred.await(startedFiveRequests)
      yield* Effect.yieldNow

      expect(sourceReadCalls).toBe(4)
      expect(activeSourceReads).toBe(4)
      expect(maxActiveSourceReads).toBe(4)

      yield* Deferred.succeed(releaseSources, undefined)
      const loaded = yield* Fiber.join(fiber)
      expect(loaded.map(({ coord }) => `${String(coord.cx)},${String(coord.cz)}`)).toStrictEqual(
        coldCoords.map(({ cx, cz }) => `${String(cx)},${String(cz)}`),
      )
      expect(new Set(loaded.map(({ coord }) => `${String(coord.cx)},${String(coord.cz)}`)).size).toBe(coldCoords.length)
      expect(sourceReadCalls).toBe(coldCoords.length)
      expect(maxActiveSourceReads).toBe(4)
      expect(activeSourceReads).toBe(0)

      const residents = yield* store.loadedCoords
      const residentKeys = residents.map(({ cx, cz }) => `${String(cx)},${String(cz)}`)
      expect(residents).toHaveLength(2)
      expect(new Set(residentKeys).size).toBe(2)
      expect(residentKeys.every((key) => coldCoords.some(({ cx, cz }) => key === `${String(cx)},${String(cz)}`))).toBe(true)
      expect(yield* store.isLoaded(dirtyCoords[0]!)).toBe(false)
      expect(yield* store.isLoaded(dirtyCoords[1]!)).toBe(false)
      expect(Option.isSome(yield* backing.get(chunkSaveKey(context, dirtyCoords[0]!)))).toBe(true)
      expect(Option.isSome(yield* backing.get(chunkSaveKey(context, dirtyCoords[1]!)))).toBe(true)

      const restoredStore = yield* makeStoreWith(backing, TWO_CHUNK_CAPACITY)
      const restoredFirst = yield* restoredStore.load(dirtyCoords[0]!)
      const restoredSecond = yield* restoredStore.load(dirtyCoords[1]!)
      expect(restoredFirst.blocks[blockIndex(0, 10, 0)]).toBe(BLOCK.SAND)
      expect(restoredSecond.blocks[blockIndex(0, 10, 0)]).toBe(BLOCK.GRAVEL)
    }).pipe(Effect.scoped),
  )

  it.effect('retains a resident chunk when saving during unload fails', () =>
    Effect.gen(function* () {
      const backing = yield* makeInMemoryStorage
      const failing: StorageService = {
        ...backing,
        put: (key) => Effect.fail(new StorageError({ operation: 'test.put', key })),
      }
      const store = yield* makeStoreWith(failing, TEST_CAPACITY)
      const coord = validated.validatedChunkCoord(0, 0)
      yield* store.load(coord)

      const failure = yield* Effect.flip(store.unload(coord))
      expect(failure._tag).toBe('StorageError')
      expect(yield* store.isLoaded(coord)).toBe(true)
    }),
  )

  it.effect('keeps a dirty chunk resident when eviction persistence fails, then retries the eviction', () =>
    Effect.gen(function* () {
      const backing = yield* makeInMemoryStorage
      let failWrites = true
      let putCount = 0
      const intermittentlyFailing: StorageService = {
        ...backing,
        put: (key, envelope) => {
          putCount += 1
          return failWrites
            ? Effect.fail(new StorageError({ operation: 'test.put', key }))
            : backing.put(key, envelope)
        },
      }
      const store = yield* makeStoreWith(intermittentlyFailing, ONE_CHUNK_CAPACITY)
      const firstCoord = validated.validatedChunkCoord(0, 0)
      const secondCoord = validated.validatedChunkCoord(1, 0)
      const changedPosition = validated.validatedBlockPosition(0, 10, 0)

      yield* store.load(firstCoord)
      yield* store.setBlock(changedPosition, BLOCK.SAND)

      const failure = yield* Effect.flip(store.load(secondCoord))
      expect(failure._tag).toBe('StorageError')
      expect(putCount).toBe(1)
      expect(yield* store.isLoaded(firstCoord)).toBe(true)
      expect((yield* store.peek(firstCoord))?.blocks[blockIndex(0, 10, 0)]).toBe(BLOCK.SAND)
      expect(yield* store.isLoaded(secondCoord)).toBe(false)

      failWrites = false
      yield* store.load(secondCoord)

      expect(putCount).toBe(2)
      expect(yield* store.isLoaded(firstCoord)).toBe(false)
      expect(yield* store.isLoaded(secondCoord)).toBe(true)

      const reloaded = yield* makeStoreWith(backing, TEST_CAPACITY)
      const restored = yield* reloaded.load(firstCoord)
      expect(restored.blocks[blockIndex(0, 10, 0)]).toBe(BLOCK.SAND)
    }),
  )

  it.effect('surfaces corrupt stored chunks instead of regenerating over them', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      const coord = validated.validatedChunkCoord(1, 2)
      yield* storage.put(
        chunkSaveKey(context, coord),
        Result.getOrThrow(
          sealSaveEnvelope(
            saveEnvelope(CHUNK_FORMAT.name, CHUNK_FORMAT.version, { blocks: 'not-a-chunk' }),
          ),
        ),
      )
      const store = yield* makeStoreWith(storage, TEST_CAPACITY)

      const failure = yield* Effect.flip(store.load(coord))
      expect(failure._tag).toBe('SaveDecodeError')
      expect(yield* store.isLoaded(coord)).toBe(false)
      expect(yield* storage.get(chunkSaveKey(context, coord))).toStrictEqual(expect.objectContaining({ _tag: 'Some' }))
    }),
  )

  it.effect('returns the section-specific integrity failure from a valid envelope with a damaged chunk region', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      const coord = validated.validatedChunkCoord(2, 3)
      const key = chunkSaveKey(context, coord)
      const persistence = yield* makeChunkPersistence(context).pipe(
        Effect.provideService(StoragePort, storage),
      )
      const chunk = Result.getOrThrow(withDefaultBlockStates(generatedChunk(coord)))
      yield* saveTo(CHUNK_FORMAT_V3, key, chunk).pipe(Effect.provideService(StoragePort, storage))

      const stored = Option.getOrThrow(yield* storage.get(key))
      const payload = stored.payload as Record<string, unknown>
      if (typeof payload['blocks'] !== 'string') throw new Error('saved v3 chunk has no block byte region')
      const blockBytes = Buffer.from(payload['blocks'], 'base64')
      blockBytes[0] = (blockBytes[0] ?? 0) ^ 1
      const resealed = Result.getOrThrow(sealSaveEnvelope(
        saveEnvelope(CHUNK_FORMAT_V3.name, CHUNK_FORMAT_V3.version, {
          ...payload,
          blocks: blockBytes.toString('base64'),
        }),
      ))
      yield* storage.put(key, resealed)

      const failure = yield* Effect.flip(persistence.load(coord))
      expect(failure).toMatchObject({ _tag: 'ChunkIntegrityFailure', section: 'blocks' })
    }),
  )

  it.effect('preserves an encoded block state through persistence and reload', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      const store = yield* makeStoreWith(storage, TEST_CAPACITY)
      const coord = validated.validatedChunkCoord(0, 0)
      const position = validated.validatedBlockPosition(5, 20, 6)
      const index = blockIndex(5, 20, 6)
      const encoded = encodeBlockState(BLOCK.LOG, { axis: 'x' })
      if (Result.isFailure(encoded)) throw new Error(`oak log state was rejected: ${encoded.failure._tag}`)

      yield* store.load(coord)
      const write = yield* store.setBlock(position, BLOCK.LOG, { axis: 'x' })
      expect(write._tag).toBe('Written')
      yield* store.unload(coord)

      const restored = yield* store.load(coord)
      const decoded = decodeBlockState(BLOCK.LOG, restored.blockStates[index])

      expect(restored.blocks[index]).toBe(BLOCK.LOG)
      expect(restored.blockStates[index]).toBe(encoded.success)
      expect(Result.isSuccess(decoded)).toBe(true)
      if (Result.isSuccess(decoded)) expect(decoded.success.axis).toBe('x')
    }),
  )

  it.effect('reads the open door state after save, eviction, and reload', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      const store = yield* makeStoreWith(storage, ONE_CHUNK_CAPACITY)
      const coord = validated.validatedChunkCoord(0, 0)
      const nextCoord = validated.validatedChunkCoord(1, 0)
      const position = validated.validatedBlockPosition(5, 20, 6)
      const openDoorState = { ...Result.getOrThrow(defaultBlockState(DOOR_BLOCK)), open: true }

      yield* store.load(coord)
      const prepared = yield* store.prepare([{ position, block: DOOR_BLOCK, state: openDoorState }])
      yield* store.publish(prepared)
      expect(yield* store.getBlockWithState(position)).toMatchObject({
        _tag: 'Block',
        block: DOOR_BLOCK,
        state: { open: true },
      })

      yield* store.load(nextCoord)
      expect(yield* store.isLoaded(coord)).toBe(false)
      expect(Option.isSome(yield* storage.get(chunkSaveKey(context, coord)))).toBe(true)

      yield* store.load(coord)
      expect(yield* store.getBlockWithState(position)).toMatchObject({
        _tag: 'Block',
        block: DOOR_BLOCK,
        state: { open: true },
      })
    }),
  )

  it.effect('reads kernel default states from migrated v1 and v2 chunks', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      const store = yield* makeStoreWith(storage, TEST_CAPACITY)
      const v1Coord = validated.validatedChunkCoord(0, 0)
      const v2Coord = validated.validatedChunkCoord(1, 0)
      const localIndex = blockIndex(5, 20, 6)
      const v1Blocks = new Uint8Array(CHUNK_VOLUME)
      v1Blocks[localIndex] = BLOCK.LOG
      const v2BlockBytes = new Uint8Array(CHUNK_VOLUME * 2)
      new DataView(v2BlockBytes.buffer).setUint16(localIndex * 2, DOOR_BLOCK, true)

      for (const legacy of [
        { version: CHUNK_FORMAT_V1.version, coord: v1Coord, block: BLOCK.LOG, blocks: v1Blocks },
        { version: CHUNK_FORMAT_V2.version, coord: v2Coord, block: DOOR_BLOCK, blocks: v2BlockBytes },
      ]) {
        yield* storage.put(
          chunkSaveKey(context, legacy.coord),
          Result.getOrThrow(
            sealSaveEnvelope(
              saveEnvelope(CHUNK_FORMAT.name, legacy.version, {
                biomes: Array.from({ length: CHUNK_BIOME_COUNT }, () => 'PLAINS' as const),
                blocks: Buffer.from(legacy.blocks).toString('base64'),
                coord: { cx: legacy.coord.cx, cz: legacy.coord.cz },
              }),
            ),
          ),
        )

        yield* store.load(legacy.coord)
        const worldX = legacy.coord.cx * 16 + 5
        const worldZ = legacy.coord.cz * 16 + 6
        expect(yield* store.getBlockWithState(validated.validatedBlockPosition(worldX, 20, worldZ))).toStrictEqual({
          _tag: 'Block',
          block: legacy.block,
          state: Result.getOrThrow(defaultBlockState(legacy.block)),
          dimensionRevision: expect.any(Number),
        })
      }
    }),
  )

  it.effect('returns missing when a legacy record disappears during migration lookup', () =>
    Effect.gen(function* () {
      for (const version of [CHUNK_FORMAT_V1.version, CHUNK_FORMAT_V2.version]) {
        const backing = yield* makeInMemoryStorage
        const coord = validated.validatedChunkCoord(version, 0)
        const key = chunkSaveKey(context, coord)
        const envelope = Result.getOrThrow(sealSaveEnvelope(
          saveEnvelope(CHUNK_FORMAT.name, version, {}),
        ))
        yield* backing.put(key, envelope)

        let reads = 0
        const disappearingStorage: StorageService = {
          ...backing,
          get: (requestedKey) =>
            Effect.gen(function* () {
              reads += 1
              if (reads > 1) return Option.none()
              return yield* backing.get(requestedKey)
            }),
        }
        const persistence = yield* makeChunkPersistence(context).pipe(
          Effect.provideService(StoragePort, disappearingStorage),
        )

        expect(yield* persistence.load(coord)).toStrictEqual(Option.none())
        expect(reads).toBe(2)
      }
    }),
  )

  it.effect('loads a chunk saved by the pre-widening (v1) format, widens it, and writes v4 on the next save', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      const coord = validated.validatedChunkCoord(5, -9)

      // A save exactly as a build before the widening would have written:
      // one byte per block, base64 on the wire, stamped with CHUNK_FORMAT_V1's
      // version rather than the current one.
      const legacyBlocks = new Uint8Array(CHUNK_VOLUME)
      legacyBlocks[blockIndex(0, 10, 0)] = BLOCK.STONE
      legacyBlocks[blockIndex(1, 10, 0)] = BLOCK.OBSIDIAN

      yield* storage.put(
        chunkSaveKey(context, coord),
        Result.getOrThrow(
          sealSaveEnvelope(
            saveEnvelope(CHUNK_FORMAT.name, CHUNK_FORMAT_V1.version, {
              biomes: Array.from({ length: CHUNK_BIOME_COUNT }, () => 'PLAINS' as const),
              blocks: Buffer.from(legacyBlocks).toString('base64'),
              coord: { cx: coord.cx, cz: coord.cz },
            }),
          ),
        ),
      )

      const persistence = yield* makeChunkPersistence(context).pipe(
        Effect.provideService(StoragePort, storage),
      )
      const loaded = yield* persistence.load(coord)

      expect(Option.isSome(loaded)).toBe(true)
      const chunk = Option.getOrThrow(loaded)
      expect(chunk.blocks).toBeInstanceOf(Uint16Array)
      expect(chunk.blockStates).toHaveLength(CHUNK_VOLUME)
      expect(chunk.blocks[blockIndex(0, 10, 0)]).toBe(BLOCK.STONE)
      expect(chunk.blocks[blockIndex(1, 10, 0)]).toBe(BLOCK.OBSIDIAN)
      expect(chunk.blockStates[blockIndex(0, 10, 0)]).toBe(Result.getOrThrow(encodeBlockState(BLOCK.STONE, {})))
      expect(chunk.blockStates[blockIndex(1, 10, 0)]).toBe(Result.getOrThrow(encodeBlockState(BLOCK.OBSIDIAN, {})))

      // Saving the migrated chunk writes the CURRENT format, not v1 again —
      // the store never re-writes the retired shape.
      yield* persistence.save(chunk)
      const stored = yield* storage.get(chunkSaveKey(context, coord))
      expect(Option.isSome(stored)).toBe(true)
      expect(Option.getOrThrow(stored).version).toBe(CHUNK_FORMAT.version)
    }),
  )

  it.effect('treats a missing key as generation rather than an error', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      expect(yield* storage.get(chunkSaveKey(context, validated.validatedChunkCoord(9, 9)))).toStrictEqual(Option.none())
      const store = yield* makeStoreWith(storage, TEST_CAPACITY)
      expect((yield* store.load(validated.validatedChunkCoord(9, 9))).coord).toStrictEqual(validated.validatedChunkCoord(9, 9))
    }),
  )

  it.effect('unloading a coordinate that was never loaded is a no-op, with persistence enabled', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      const store = yield* makeStoreWith(storage, TEST_CAPACITY)
      const coord = validated.validatedChunkCoord(40, -40)

      expect(yield* store.unload(coord)).toBe(false)
      // Nothing was resident, so nothing should have been written either.
      expect(yield* storage.get(chunkSaveKey(context, coord))).toStrictEqual(Option.none())
    }),
  )

  /**
   * `unload`'s `saveUntilCurrent` recurses when the chunk it just saved has
   * since changed underneath it — the save-then-remove analogue of `load`'s
   * own "the first one to land wins" race. Constructed deterministically: the
   * storage's `put` (which `persistence.save` calls) writes a block through
   * the SAME store in the middle of the first save attempt, so by the time
   * that attempt's compare-and-remove runs, the resident chunk has already
   * moved past the snapshot it just persisted.
   */
  it.effect('finishes eviction when an unload removes the saved chunk concurrently', () =>
    Effect.gen(function* () {
      const backing = yield* makeInMemoryStorage
      const firstCoord = validated.validatedChunkCoord(0, 0)
      const secondCoord = validated.validatedChunkCoord(1, 0)
      const enteredFirstSave = yield* Deferred.make<void>()
      const continueFirstSave = yield* Deferred.make<void>()
      let putCount = 0

      const delayedStorage: StorageService = {
        ...backing,
        put: (key, envelope) =>
          Effect.gen(function* () {
            putCount += 1
            if (putCount === 1) {
              yield* Deferred.succeed(enteredFirstSave, undefined)
              yield* Deferred.await(continueFirstSave)
            }
            return yield* backing.put(key, envelope)
          }),
      }

      const store = yield* makeStoreWith(delayedStorage, ONE_CHUNK_CAPACITY)
      yield* store.load(firstCoord)
      yield* store.setBlock(validated.validatedBlockPosition(0, 10, 0), BLOCK.SAND)

      const loading = yield* store.load(secondCoord).pipe(Effect.forkChild)
      yield* Deferred.await(enteredFirstSave)
      expect(yield* store.unload(firstCoord)).toBe(true)
      yield* Deferred.succeed(continueFirstSave, undefined)
      yield* Fiber.join(loading)

      expect(putCount).toBe(2)
      expect(yield* store.isLoaded(firstCoord)).toBe(false)
      expect(yield* store.isLoaded(secondCoord)).toBe(true)
    }),
  )

  it.effect('retries eviction persistence when a write races the eviction save', () =>
    Effect.gen(function* () {
      const backing = yield* makeInMemoryStorage
      const firstCoord = validated.validatedChunkCoord(0, 0)
      const secondCoord = validated.validatedChunkCoord(1, 0)
      const position = validated.validatedBlockPosition(0, 10, 0)
      let putCount = 0
      const cell: { store?: Effect.Success<ReturnType<typeof makeStoreWith>> } = {}

      const racyDuringSave: StorageService = {
        ...backing,
        put: (key, envelope) =>
          Effect.gen(function* () {
            putCount += 1
            if (putCount === 1 && cell.store) {
              yield* Effect.orDie(cell.store.setBlock(position, BLOCK.STONE))
            }
            return yield* backing.put(key, envelope)
          }),
      }

      const store = yield* makeStoreWith(racyDuringSave, ONE_CHUNK_CAPACITY)
      cell.store = store
      yield* store.load(firstCoord)
      yield* store.setBlock(position, BLOCK.SAND)

      yield* store.load(secondCoord)

      expect(putCount).toBe(2)
      expect(yield* store.isLoaded(firstCoord)).toBe(false)
      expect(yield* store.isLoaded(secondCoord)).toBe(true)

      const reloaded = yield* makeStoreWith(backing, TEST_CAPACITY)
      const restored = yield* reloaded.load(firstCoord)
      expect(restored.blocks[blockIndex(0, 10, 0)]).toBe(BLOCK.STONE)
    }),
  )

  it.effect('retries the save when a state-only write races the unload and persists the newer state', () =>
    Effect.gen(function* () {
      const backing = yield* makeInMemoryStorage
      const coord = validated.validatedChunkCoord(0, 0)
      const position = validated.validatedBlockPosition(0, 10, 0)
      const index = blockIndex(0, 10, 0)
      let putCount = 0

      // A mutable property rather than a reassigned variable, so
      // `racyDuringSave.put` — defined before the store it needs to call
      // back into exists — can reach it without a forward reference to a
      // not-yet-declared binding. `cell` itself is declared and never
      // rebound; only the property is filled in once the store is built.
      const cell: { store?: Effect.Success<ReturnType<typeof makeStoreWith>> } = {}

      const racyDuringSave: StorageService = {
        ...backing,
        put: (key, envelope) =>
          Effect.gen(function* () {
            putCount += 1
            if (putCount === 1 && cell.store) {
              // Races a write into the middle of the FIRST save attempt, so
              // that attempt's snapshot goes stale before its own
              // compare-and-remove runs.
              yield* Effect.orDie(cell.store.setBlock(position, BLOCK.LOG, { axis: 'z' }))
            }
            return yield* backing.put(key, envelope)
          }),
      }

      const store = yield* makeStoreWith(racyDuringSave, TEST_CAPACITY)
      cell.store = store
      yield* store.load(coord)
      yield* store.setBlock(position, BLOCK.LOG, { axis: 'x' })

      const removed = yield* store.unload(coord)

      expect(removed).toBe(true)
      // The stale first save was rejected by the compare-and-remove and the
      // loop tried again — if it had not, `putCount` would be 1.
      expect(putCount).toBe(2)
      expect(yield* store.isLoaded(coord)).toBe(false)

      // The retried save captured the block written during the race, not the
      // stale pre-race snapshot: reload from storage through a fresh store.
      const reloaded = yield* makeStoreWith(backing, TEST_CAPACITY)
      const restored = yield* reloaded.load(coord)
      expect(restored.blocks[index]).toBe(BLOCK.LOG)
      const decoded = decodeBlockState(BLOCK.LOG, restored.blockStates[index])
      expect(Result.isSuccess(decoded)).toBe(true)
      if (Result.isSuccess(decoded)) expect(decoded.success.axis).toBe('z')
    }),
  )
})
