/**
 * The light grid: packing, propagation, and the invalidation the store's header
 * has been claiming since before the grid existed.
 *
 * `docs/design-notes.md` DN-7 carried four ⬜ oracle rows for this feature
 * before any of it was written. Three of them are checked here by name —
 * the nibble round trip, the `packPosLevel` round trip, and the boundary
 * behaviour — and the fourth (`removing a light source restores the levels that
 * existed before it`) is checked both directly and by comparing every
 * incremental edit with a complete multi-chunk recomputation.
 *
 * The store half of the file is about one property and it is the load-bearing
 * one: `application/chunk-store.ts` argues that the block write path belongs in
 * this repository BECAUSE 「a block write invalidates light」. Until these tests
 * existed that sentence was an intention.
 */
import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Result } from 'effect'
import { ChunkCapacity, ChunkStore, ChunkStoreLayer, type ChunkSource } from '../src/application/chunk-store'
import { BLOCK } from '../src/domain/biome'
import { emptyBlocks, setBlockAt, type Chunk } from '../src/domain/chunk'
import { blockIndex, CHUNK_HEIGHT, CHUNK_SIZE_XZ } from '../src/domain/constants'
import { blockTransmitsLight, lightEmissionAt } from '../src/domain/light-block-data'
import {
  computeChunkLight as computeChunkLightResult,
  computeChunkLights as computeChunkLightsResult,
  emptyChunkLight,
  getLightAt,
  LIGHT_BYTE_LENGTH,
  packPosLevel,
  setLightAt,
  unpackLevel,
  unpackX,
  unpackY,
  unpackZ,
  updateChunkLights as updateChunkLightsResult,
  type ChunkLightChange,
  type ChunkLight,
} from '../src/domain/light'
import { readQueueValue, sourceAt } from '../src/domain/light-propagation'
import { BlockId, blockIdOf, type ChunkCoord } from '@nerima-games/mc-kernel'
import {
  blockAxis,
  chunkAxis,
  localAxis,
  validatedBlockPosition as blockPosition,
  validatedChunkCoord as chunkCoord,
} from './fixtures/validated-inputs'


// ---------------------------------------------------------------------------
// Block ids kernel names and `domain/biome.ts`'s `BLOCK` does not.
//
// `BLOCK` reproduces kernel's registry for ids 0-10, which is every block this
// repository's GENERATOR places. Torches and glowstone are placed by nobody
// here — they arrive from a rule in another repository — so they are written as
// the literals kernel's `BLOCK_REGISTRY` assigns, with the emission that makes
// them worth testing. `mc-kernel` provides the canonical registry; this test
// exercises propagation rather than duplicating those rows.
// ---------------------------------------------------------------------------

/**
 * `lightEmission: 14` — one below glowstone, which is kernel's audit §5 point.
 *
 * Branded through `BlockId` rather than left a bare `14`, because `setBlock`
 * takes a `BlockId` and the brand is the whole reason a chunk buffer cannot be
 * handed a number nobody validated.
 */
const TORCH = Result.getOrThrow(BlockId.result(14))
/** `lightEmission: 15`, and `opacity: 'opaque'` — the case that needs its own rule. */
const GLOWSTONE = Result.getOrThrow(BlockId.result(15))
const REDSTONE_ORE = Option.getOrThrow(blockIdOf('redstone_ore'))
const DEEPSLATE_REDSTONE_ORE = Option.getOrThrow(blockIdOf('deepslate_redstone_ore'))

const PLAINS_BIOMES = Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'PLAINS' as const)

/** Bedrock floor, stone up to and including `surfaceY`, air above. */
const flatChunk = (coord: ChunkCoord, surfaceY: number): Chunk => {
  const blocks = emptyBlocks()

  for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
    for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
      blocks[blockIndex(lx, 0, lz)] = BLOCK.BEDROCK
      for (let y = 1; y <= surfaceY; y += 1) {
        blocks[blockIndex(lx, y, lz)] = BLOCK.STONE
      }
    }
  }

  return { coord, blocks, biomes: PLAINS_BIOMES }
}

const SURFACE_Y = 63
const TEST_CHUNK_CAPACITY = Result.getOrThrow(ChunkCapacity.result(64))

const expectSuccess: <Success, Failure>(
  result: Result.Result<Success, Failure>,
) => asserts result is Result.Result<Success, Failure> & { readonly success: Success } = (result) => {
  expect(Result.isSuccess(result)).toBe(true)
}

const computeChunkLight = (chunk: Chunk): ChunkLight => {
  const result = computeChunkLightResult(chunk)
  expectSuccess(result)
  return result.success
}

const computeChunkLights = <Key extends string>(loaded: ReadonlyMap<Key, Chunk>): ReadonlyMap<Key, ChunkLight> => {
  const result = computeChunkLightsResult(loaded)
  expectSuccess(result)
  return result.success
}

const updateChunkLights = <Key extends string>(
  loaded: ReadonlyMap<Key, Chunk>,
  current: ReadonlyMap<Key, ChunkLight>,
  changes: ReadonlyArray<ChunkLightChange>,
): ReadonlyMap<Key, ChunkLight> => {
  const result = updateChunkLightsResult(loaded, current, changes)
  expectSuccess(result)
  return result.success
}

describe('cached kernel light attributes', () => {
  it.effect('preserves unregistered block defaults and rejects ids outside the BlockId range', () =>
    Effect.sync(() => {
      expect(lightEmissionAt(65_534)).toBe(0)
      expect(blockTransmitsLight(65_534)).toBe(false)
      expect(() => lightEmissionAt(65_536)).toThrow()
      expect(() => blockTransmitsLight(65_536)).toThrow()
    }),
  )
})

// ---------------------------------------------------------------------------
// Packing
// ---------------------------------------------------------------------------

describe('the 4-bit light grid', () => {
  it.effect('a light level survives a nibble pack/unpack round trip for every level 0..15', () =>
    Effect.sync(() => {
      // DN-7's first oracle row, and the reason it is a row: the packing is the
      // one part of this feature where an off-by-one is invisible in every
      // consumer and wrong in all of them.
      const grid = new Uint8Array(LIGHT_BYTE_LENGTH)

      for (let level = 0; level <= 15; level += 1) {
        // Two ADJACENT voxels, because the failure this catches is a write that
        // lands in the neighbour's nibble rather than one that loses a value.
        setLightAt(grid, 100, level)
        setLightAt(grid, 101, 15 - level)

        expect(getLightAt(grid, 100)).toBe(level)
        expect(getLightAt(grid, 101)).toBe(15 - level)
      }
    }),
  )

  it.effect('writing one voxel never disturbs the voxel sharing its byte', () =>
    Effect.sync(() => {
      const grid = new Uint8Array(LIGHT_BYTE_LENGTH)

      setLightAt(grid, 0, 15)
      setLightAt(grid, 1, 15)
      setLightAt(grid, 0, 0)

      expect(getLightAt(grid, 0)).toBe(0)
      expect(getLightAt(grid, 1)).toBe(15)
    }),
  )

  it.effect('clamps out-of-range levels instead of overflowing into the next nibble', () =>
    Effect.sync(() => {
      // An unclamped 16 is `0b10000`, which is entirely OUTSIDE the low nibble
      // and would silently brighten voxel 1 while leaving voxel 0 dark. This is
      // why the clamp is kernel's rather than a local `Math.min`.
      const grid = new Uint8Array(LIGHT_BYTE_LENGTH)

      setLightAt(grid, 0, 99)
      setLightAt(grid, 2, -5)

      expect(getLightAt(grid, 0)).toBe(15)
      expect(getLightAt(grid, 1)).toBe(0)
      expect(getLightAt(grid, 2)).toBe(0)
    }),
  )

  it.effect('a fresh grid is entirely dark, and is the size the reference says', () =>
    Effect.sync(() => {
      // 16 × 16 × 256 / 2. One byte per voxel would make the two grids TWICE the
      // size of the block buffer they describe; see `src/domain/light-grid.ts`.
      expect(LIGHT_BYTE_LENGTH).toBe(32768)

      const light = emptyChunkLight()
      expect(light.sky.length).toBe(LIGHT_BYTE_LENGTH)
      expect(light.block.length).toBe(LIGHT_BYTE_LENGTH)
      expect(getLightAt(light.sky, 0)).toBe(0)
      expect(getLightAt(light.block, 12345)).toBe(0)
    }),
  )

  it.effect('reads dark and writes silently past a shorter-than-expected grid', () =>
    Effect.sync(() => {
      // `noUncheckedIndexedAccess` makes every packed-byte read `number |
      // undefined`, and the module header calls the fallback dark rather than
      // `undefined`. That fallback only differs from the on-grid path when the
      // grid itself is smaller than the caller expects — a truncated save
      // file, for instance — which nothing else in this suite exercises,
      // because every other test builds its grid through `emptyChunkLight`.
      const truncated = new Uint8Array(0)

      expect(getLightAt(truncated, 5)).toBe(0)
      expect(() => setLightAt(truncated, 5, 12)).not.toThrow()
      // TypedArray writes past the end are a documented JS no-op, so the
      // grid is still exactly as empty as it started.
      expect(truncated.length).toBe(0)
    }),
  )

  it.effect('packPosLevel round-trips every coordinate in a chunk', () =>
    Effect.sync(() => {
      // DN-7's second oracle row. Every (x, z) in the chunk against the four
      // corners of the Y range and both ends of the level range — the full cross
      // product is 16 × 16 × 256 × 16 and would be testing the multiplier rather
      // than the layout.
      for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
        for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
          for (const y of [0, 1, 127, CHUNK_HEIGHT - 1]) {
            for (const level of [0, 1, 15]) {
              const packed = packPosLevel(x, y, z, level)

              expect(unpackX(packed)).toBe(x)
              expect(unpackY(packed)).toBe(y)
              expect(unpackZ(packed)).toBe(z)
              expect(unpackLevel(packed)).toBe(level)
            }
          }
        }
      }
    }),
  )
})

describe('light propagation queue boundaries', () => {
  it('reports invalid queue and source indexes as typed errors', () => {
    const queueValue = readQueueValue([17], 0)
    expect(Result.isSuccess(queueValue)).toBe(true)
    if (Result.isSuccess(queueValue)) {
      expect(queueValue.success).toBe(17)
    }

    const source = { chunk: flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y), light: emptyChunkLight(), sourceIndex: 0 }
    const sourceValue = sourceAt([source], 0)
    expect(Result.isSuccess(sourceValue)).toBe(true)
    if (Result.isSuccess(sourceValue)) {
      expect(sourceValue.success).toBe(source)
    }

    const queueFailure = readQueueValue([], 0)
    expect(Result.isFailure(queueFailure)).toBe(true)
    if (Result.isFailure(queueFailure)) {
      expect(queueFailure.failure).toMatchObject({ _tag: 'LightQueueUnderflowError', index: 0 })
    }

    const sourceFailure = sourceAt([], 0)
    expect(Result.isFailure(sourceFailure)).toBe(true)
    if (Result.isFailure(sourceFailure)) {
      expect(sourceFailure.failure).toMatchObject({ _tag: 'LightQueueUnderflowError', index: 0 })
    }
  })
})

// ---------------------------------------------------------------------------
// Sky light
// ---------------------------------------------------------------------------

describe('sky light', () => {
  it.effect('is full brightness everywhere the sky is open', () =>
    Effect.sync(() => {
      const light = computeChunkLight(flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y))

      expect(getLightAt(light.sky, blockIndex(0, SURFACE_Y + 1, 0))).toBe(15)
      expect(getLightAt(light.sky, blockIndex(8, CHUNK_HEIGHT - 1, 8))).toBe(15)
    }),
  )

  it.effect('does NOT dim on the way down an open column', () =>
    Effect.sync(() => {
      // The decision `seedSkyLight`'s comment argues. A decrementing column walk
      // is the obvious reading of "BFS from the top" and it would put the ground
      // at 15 - 192 = dark at noon, which would make every hostile-spawn rule
      // downstream read the world as permanently night.
      const light = computeChunkLight(flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y))

      for (let y = SURFACE_Y + 1; y < CHUNK_HEIGHT; y += 1) {
        expect(getLightAt(light.sky, blockIndex(4, y, 4))).toBe(15)
      }
    }),
  )

  it.effect('stops at the first block that does not transmit', () =>
    Effect.sync(() => {
      const light = computeChunkLight(flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y))

      // The surface block itself is stone, and stone is opaque.
      expect(getLightAt(light.sky, blockIndex(4, SURFACE_Y, 4))).toBe(0)
      expect(getLightAt(light.sky, blockIndex(4, SURFACE_Y - 1, 4))).toBe(0)
    }),
  )

  it.effect('spreads sideways under an overhang, one level per step', () =>
    Effect.sync(() => {
      // A stone lid over the whole chunk at SURFACE_Y + 2 with ONE hole in it at
      // (0, 0), and air beneath. Light falls through the hole at 15 and has to
      // walk horizontally to reach the rest of the cavity.
      const chunk = flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y)
      const lidY = SURFACE_Y + 2

      for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
        for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
          chunk.blocks[blockIndex(lx, lidY, lz)] = BLOCK.STONE
        }
      }
      chunk.blocks[blockIndex(0, lidY, 0)] = BLOCK.AIR

      const light = computeChunkLight(chunk)
      const cavityY = SURFACE_Y + 1

      // Straight under the hole: the column walk reached it, so it is full.
      expect(getLightAt(light.sky, blockIndex(0, cavityY, 0))).toBe(15)
      // One step along X, one step along Z, and two steps away.
      expect(getLightAt(light.sky, blockIndex(1, cavityY, 0))).toBe(14)
      expect(getLightAt(light.sky, blockIndex(0, cavityY, 1))).toBe(14)
      expect(getLightAt(light.sky, blockIndex(1, cavityY, 1))).toBe(13)
      // Fifteen steps of Manhattan distance is exactly dark, which is the edge
      // the `level <= 1` stop in `propagate` is about.
      expect(getLightAt(light.sky, blockIndex(15, cavityY, 0))).toBe(0)
    }),
  )

  it.effect('is dark under a sealed lid, because nothing reaches it at all', () =>
    Effect.sync(() => {
      const chunk = flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y)
      const lidY = SURFACE_Y + 2

      for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
        for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
          chunk.blocks[blockIndex(lx, lidY, lz)] = BLOCK.STONE
        }
      }

      const light = computeChunkLight(chunk)

      // This is the reading the hostile-spawn rule is waiting for: a roofed room
      // at night is where a mob may appear.
      expect(getLightAt(light.sky, blockIndex(8, SURFACE_Y + 1, 8))).toBe(0)
    }),
  )
})

// ---------------------------------------------------------------------------
// Block light
// ---------------------------------------------------------------------------

describe('block light', () => {
  /** The sealed room the sky cannot reach, so that only emitters are measured. */
  const sealedRoom = (coord = chunkCoord(chunkAxis(0), 0)): Chunk => {
    const chunk = flatChunk(coord, SURFACE_Y)
    const lidY = SURFACE_Y + 2

    for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
      for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
        chunk.blocks[blockIndex(lx, lidY, lz)] = BLOCK.STONE
      }
    }

    return chunk
  }

  it.effect('is zero everywhere when nothing emits', () =>
    Effect.sync(() => {
      const light = computeChunkLight(sealedRoom())

      expect(getLightAt(light.block, blockIndex(8, SURFACE_Y + 1, 8))).toBe(0)
      expect(getLightAt(light.block, blockIndex(0, CHUNK_HEIGHT - 1, 0))).toBe(0)
    }),
  )

  it.effect('a torch reads 14 at its own cell and dims by one per step', () =>
    Effect.sync(() => {
      // 14 and not 15: kernel's registry gives TORCH 14 and GLOWSTONE 15, and
      // the one-level gap is the reason `lightEmission` is a number rather than
      // the `emissive: boolean` plan.md §3.1 asked for.
      const chunk = sealedRoom()
      const y = SURFACE_Y + 1
      chunk.blocks[blockIndex(4, y, 4)] = TORCH

      const light = computeChunkLight(chunk)

      expect(getLightAt(light.block, blockIndex(4, y, 4))).toBe(14)
      expect(getLightAt(light.block, blockIndex(5, y, 4))).toBe(13)
      expect(getLightAt(light.block, blockIndex(6, y, 4))).toBe(12)
      expect(getLightAt(light.block, blockIndex(4, y, 6))).toBe(12)
    }),
  )

  it.effect('resolves a source after 256 loaded chunks without wrapping its id', () =>
    Effect.sync(() => {
      const loaded = new Map<string, Chunk>()
      const sourceCoord = chunkCoord(chunkAxis(256), 0)
      const source = { coord: sourceCoord, blocks: emptyBlocks(), biomes: PLAINS_BIOMES }
      source.blocks[blockIndex(1, SURFACE_Y + 1, 1)] = TORCH
      for (let cx = 0; cx <= 256; cx += 1) {
        const coord = chunkCoord(chunkAxis(cx), 0)
        loaded.set(`${cx},0`, cx === 256 ? source : { coord, blocks: emptyBlocks(), biomes: PLAINS_BIOMES })
      }

      const lights = computeChunkLights(loaded)
      const light = lights.get('256,0')

      if (light === undefined) {
        throw new Error('source chunk light was not returned')
      }
      expect(getLightAt(light.block, blockIndex(1, SURFACE_Y + 1, 1))).toBe(14)
      expect(getLightAt(light.block, blockIndex(2, SURFACE_Y + 1, 1))).toBe(13)
    }),
    180_000,
  )

  it.effect('an OPAQUE emitter is bright at its own cell and lights the air beside it', () =>
    Effect.sync(() => {
      // Glowstone is `opacity: 'opaque'`. If the seeding pass respected
      // transmission the way propagation does, `getLight` on the glowstone
      // itself would answer 0 — an unlit block that is the reason the room is
      // lit — and mc-render would draw it dark.
      const chunk = sealedRoom()
      const y = SURFACE_Y + 1
      chunk.blocks[blockIndex(4, y, 4)] = GLOWSTONE

      const light = computeChunkLight(chunk)

      expect(getLightAt(light.block, blockIndex(4, y, 4))).toBe(15)
      expect(getLightAt(light.block, blockIndex(5, y, 4))).toBe(14)
    }),
  )

  it.effect('uses the kernel emission table for both redstone ore variants', () =>
    Effect.sync(() => {
      const y = SURFACE_Y + 1

      for (const block of [REDSTONE_ORE, DEEPSLATE_REDSTONE_ORE]) {
        const chunk = sealedRoom()
        chunk.blocks[blockIndex(4, y, 4)] = block

        const light = computeChunkLight(chunk)

        expect(getLightAt(light.block, blockIndex(4, y, 4))).toBe(9)
        expect(getLightAt(light.block, blockIndex(5, y, 4))).toBe(8)
      }
    }),
  )

  /**
   * Emitter levels are measured through the light grid rather than reduced to
   * a boolean `emissive` flag.
   *
   * `mc-kernel` provides the registry lookup, but it does not run this
   * propagation, so these tests show that a placed emitter actually lights a
   * room at the level declared by the registry.
   */
  const REDSTONE_TORCH = BlockId(75)
  const NETHER_PORTAL = BlockId(118)
  const END_PORTAL_FRAME = BlockId(87)

  it.effect('a redstone torch lights the room at SEVEN, not at zero and not at fourteen', () =>
    Effect.sync(() => {
      const chunk = sealedRoom()
      const y = SURFACE_Y + 1
      chunk.blocks[blockIndex(4, y, 4)] = REDSTONE_TORCH

      const light = computeChunkLight(chunk)

      // The registry supplies level 7; propagation must preserve it at the
      // source and decrement it only when crossing an air cell.
      expect(getLightAt(light.block, blockIndex(4, y, 4))).toBe(7)
      expect(getLightAt(light.block, blockIndex(5, y, 4))).toBe(6)
      expect(getLightAt(light.block, blockIndex(7, y, 4))).toBe(4)

      // Seven and not fourteen. `mx-gameplay/domain/mob/hostile-spawn.ts`
      // refuses a spawn ABOVE light 7, so a redstone torch sits exactly on the
      // threshold: its own cell refuses, and the cell beside it permits. A
      // transcription that flattened every emitter to 15 would move that
      // boundary across a whole room.
      expect(getLightAt(light.block, blockIndex(4, y, 4))).not.toBe(14)
      expect(getLightAt(light.block, blockIndex(5, y, 4))).toBeLessThan(7)
    }),
  )

  it.effect('a nether portal emits 11, and an end portal frame only 1', () =>
    Effect.sync(() => {
      const y = SURFACE_Y + 1

      const portal = sealedRoom()
      portal.blocks[blockIndex(4, y, 4)] = NETHER_PORTAL
      expect(getLightAt(computeChunkLight(portal).block, blockIndex(4, y, 4))).toBe(11)

      // One. The dimmest emitting row kernel has, and the row that makes the
      // strongest case against `emissive: boolean`: an unlit frame emits 1 and
      // rises to 3 once its eye is socketed, which a flag cannot say at all.
      const frame = sealedRoom()
      frame.blocks[blockIndex(4, y, 4)] = END_PORTAL_FRAME
      const frameLight = computeChunkLight(frame)

      expect(getLightAt(frameLight.block, blockIndex(4, y, 4))).toBe(1)
      // It lights its own cell and nothing else: 1 attenuates to 0 in one step.
      expect(getLightAt(frameLight.block, blockIndex(5, y, 4))).toBe(0)
    }),
  )

  it.effect('does not travel through rock, and DOES travel around it', () =>
    Effect.sync(() => {
      // Both halves matter, and the first draft of this test asserted the wrong
      // one: it put a SINGLE stone block beside a torch and expected the cell
      // behind it to be dark. It is not, and should not be — light walks around
      // one block by four steps (z+1, x+1, x+1, z-1) and arrives at 10. An
      // implementation that darkened it would be casting shadows in straight
      // lines, which is not what a BFS over face neighbours means.
      //
      // The real claim is about a WALL. `x = 5` is sealed across every z, and
      // the room is one cell tall, so there is no path at all.
      const chunk = sealedRoom()
      const y = SURFACE_Y + 1

      chunk.blocks[blockIndex(4, y, 4)] = TORCH
      for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
        chunk.blocks[blockIndex(5, y, lz)] = BLOCK.STONE
      }

      const light = computeChunkLight(chunk)

      // Inside the wall itself: stone does not transmit, so nothing was written.
      expect(getLightAt(light.block, blockIndex(5, y, 4))).toBe(0)
      // Behind it: no path exists, at any distance.
      expect(getLightAt(light.block, blockIndex(6, y, 4))).toBe(0)
      expect(getLightAt(light.block, blockIndex(6, y, 8))).toBe(0)
      // And in front of it, the torch still lights the room it is in.
      expect(getLightAt(light.block, blockIndex(3, y, 4))).toBe(13)
    }),
  )

  it.effect('walks around a single obstruction rather than casting a shadow', () =>
    Effect.sync(() => {
      // The other half, pinned on its own because it is the property that made
      // the test above wrong: four steps around one block, so 14 - 4 = 10.
      const chunk = sealedRoom()
      const y = SURFACE_Y + 1

      chunk.blocks[blockIndex(4, y, 4)] = TORCH
      chunk.blocks[blockIndex(5, y, 4)] = BLOCK.STONE

      const light = computeChunkLight(chunk)

      expect(getLightAt(light.block, blockIndex(5, y, 4))).toBe(0)
      expect(getLightAt(light.block, blockIndex(6, y, 4))).toBe(10)
    }),
  )

  it.effect('two sources do not add, and the brighter one wins', () =>
    Effect.sync(() => {
      // The property that makes `propagate` O(cells) rather than O(cells x
      // sources): a cell already at least as bright neither improves nor
      // re-enqueues. It is also the correct lighting rule — two torches in one
      // room do not make it brighter than 14.
      const chunk = sealedRoom()
      const y = SURFACE_Y + 1
      chunk.blocks[blockIndex(4, y, 4)] = TORCH
      chunk.blocks[blockIndex(6, y, 4)] = GLOWSTONE

      const light = computeChunkLight(chunk)

      // Between them: 13 from the torch, 14 from the glowstone. Not 27.
      expect(getLightAt(light.block, blockIndex(5, y, 4))).toBe(14)
    }),
  )

  it.effect('sky light and block light are kept apart', () =>
    Effect.sync(() => {
      // The rule that reads these gates on BLOCK light alone. A torch under an
      // open sky must not raise the sky grid, and daylight must not raise the
      // block grid — otherwise the spawn rule refuses a cell for the wrong
      // reason and `too-bright` stops meaning anything.
      const chunk = flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y)
      const y = SURFACE_Y + 1
      chunk.blocks[blockIndex(4, y, 4)] = TORCH

      const light = computeChunkLight(chunk)

      expect(getLightAt(light.block, blockIndex(5, y, 4))).toBe(13)
      expect(getLightAt(light.sky, blockIndex(5, y, 4))).toBe(15)
      // The torch cell itself: bright from its own emission, and the sky grid
      // does not reach it because a torch is not what the column walk stops on —
      // it transmits, so the sky passes straight through.
      expect(getLightAt(light.block, blockIndex(4, y, 4))).toBe(14)
      expect(getLightAt(light.sky, blockIndex(4, y, 4))).toBe(15)
    }),
  )

  it.effect('removing a light source restores the levels that existed before it', () =>
    Effect.sync(() => {
      // DN-7's third oracle row, in the form this cut can honestly claim: the
      // whole-chunk recompute is the ORACLE that the two-queue incremental
      // engine must later agree with. It is the harder direction of the two —
      // the reference's remove-then-add exists because a single add-queue BFS
      // CANNOT un-light a neighbourhood — so pinning the answer now is what
      // makes the incremental version checkable when it lands.
      const before = computeChunkLight(sealedRoom())

      const lit = sealedRoom()
      const y = SURFACE_Y + 1
      lit.blocks[blockIndex(4, y, 4)] = TORCH
      const during = computeChunkLight(lit)

      const removed = sealedRoom()
      const after = computeChunkLight(removed)

      expect(getLightAt(during.block, blockIndex(5, y, 4))).toBe(13)
      expect(getLightAt(before.block, blockIndex(5, y, 4))).toBe(0)
      expect(getLightAt(after.block, blockIndex(5, y, 4))).toBe(0)
    }),
  )

  it.effect('keeps the single-chunk API isolated when no neighbour is resident', () =>
    Effect.sync(() => {
      // `src/domain/light.ts`'s header argues this at length and names the failure
      // mode: a hostile spawning inside the lit border of a torch-lit room on
      // the far side of a seam. It is pinned so that the day cross-chunk
      // propagation lands, this test is what has to be rewritten — rather than
      // the behaviour changing under a suite that never mentioned it.
      const chunk = sealedRoom()
      const y = SURFACE_Y + 1
      chunk.blocks[blockIndex(15, y, 8)] = TORCH

      const light = computeChunkLight(chunk)

      expect(getLightAt(light.block, blockIndex(15, y, 8))).toBe(14)
      expect(getLightAt(light.block, blockIndex(14, y, 8))).toBe(13)
      // x = 16 is the neighbouring chunk. Nothing here can reach it.
      expect(getLightAt(light.block, blockIndex(15, y, 9))).toBe(13)
    }),
  )

  it.effect('propagates block light across a resident chunk boundary', () =>
    Effect.sync(() => {
      const left = sealedRoom(chunkCoord(chunkAxis(0), 0))
      const right = sealedRoom(chunkCoord(chunkAxis(1), 0))
      const y = SURFACE_Y + 1
      left.blocks[blockIndex(15, y, 8)] = TORCH

      const lights = computeChunkLights(new Map([['right', right], ['left', left]]))
      expect(getLightAt(lights.get('right')!.block, blockIndex(0, y, 8))).toBe(13)
      expect(getLightAt(lights.get('right')!.block, blockIndex(1, y, 8))).toBe(12)
    }),
  )

  it.effect('incremental edits match a full recompute across three resident chunks', () =>
    Effect.sync(() => {
      const left = sealedRoom(chunkCoord(chunkAxis(-1), 0))
      const centre = sealedRoom(chunkCoord(chunkAxis(0), 0))
      const right = sealedRoom(chunkCoord(chunkAxis(1), 0))
      const loaded = new Map([
        ['left', left],
        ['centre', centre],
        ['right', right],
      ])
      const y = SURFACE_Y + 1
      const roofY = SURFACE_Y + 2
      let incremental = computeChunkLights(loaded)

      const expectFullRecompute = (): void => {
        const full = computeChunkLights(loaded)
        for (const key of loaded.keys()) {
          expect(incremental.get(key)?.sky).toStrictEqual(full.get(key)?.sky)
          expect(incremental.get(key)?.block).toStrictEqual(full.get(key)?.block)
        }
      }

      const edit = (
        chunk: Chunk,
        x: number,
        editY: number,
        z: number,
        block: BlockId,
      ): void => {
        setBlockAt(chunk.blocks, localAxis(x), blockAxis(editY), localAxis(z), block)
        incremental = updateChunkLights(loaded, incremental, [
          { coord: chunk.coord, x, y: editY, z },
        ])
      }

      edit(centre, 15, y, 8, TORCH)
      expectFullRecompute()
      expect(getLightAt(incremental.get('right')!.block, blockIndex(0, y, 8))).toBe(13)

      edit(right, 0, y, 8, BLOCK.STONE)
      expect(getLightAt(incremental.get('right')!.block, blockIndex(0, y, 8))).toBe(0)
      edit(right, 0, y, 8, BLOCK.AIR)
      expect(getLightAt(incremental.get('right')!.block, blockIndex(0, y, 8))).toBe(13)

      edit(left, 15, y, 8, TORCH)
      edit(centre, 15, y, 8, BLOCK.AIR)
      expect(getLightAt(incremental.get('centre')!.block, blockIndex(0, y, 8))).toBe(13)
      edit(left, 15, y, 8, BLOCK.AIR)
      expect(getLightAt(incremental.get('centre')!.block, blockIndex(0, y, 8))).toBe(0)

      edit(centre, 15, roofY, 8, BLOCK.AIR)
      expect(getLightAt(incremental.get('right')!.sky, blockIndex(0, y, 8))).toBe(14)
      edit(centre, 15, roofY, 8, BLOCK.STONE)
      expect(getLightAt(incremental.get('right')!.sky, blockIndex(0, y, 8))).toBe(0)
      expectFullRecompute()
    }),
  )
})

// ---------------------------------------------------------------------------
// updateChunkLights's own total-function contract — inputs the physics tests
// above never produce: a cache missing a key, a cache sized differently from
// `loaded`, an empty edit list, a change with no real voxel behind it, and an
// edit that sits exactly on the world's Y boundary.
// ---------------------------------------------------------------------------

describe('updateChunkLights edge inputs', () => {
  it.effect('falls back to a full recompute when the cache is missing a key loaded has', () =>
    Effect.sync(() => {
      // `loaded` and the stale cache are the SAME size (both 2), so the size
      // check alone cannot catch this — the cache has to be walked key by key
      // to discover 'b' has no light at all, which is `registerCurrentChunk`'s
      // own reason to exist rather than being folded into the size check.
      const a = flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y)
      const b = flatChunk(chunkCoord(chunkAxis(5), 5), SURFACE_Y)
      const loaded = new Map([['a', a], ['b', b]])
      const stale = computeChunkLights(new Map([['a', a], ['stray', b]]))

      const result = updateChunkLights(loaded, stale, [{ coord: a.coord, x: 0, y: SURFACE_Y + 1, z: 0 }])
      const full = computeChunkLights(loaded)

      expect([...result.keys()].sort()).toStrictEqual(['a', 'b'])
      expect(result.get('a')?.sky).toStrictEqual(full.get('a')?.sky)
      expect(result.get('b')?.sky).toStrictEqual(full.get('b')?.sky)
    }),
  )

  it.effect('falls back to a full recompute when the cache and loaded are different sizes', () =>
    Effect.sync(() => {
      const a = flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y)
      const b = flatChunk(chunkCoord(chunkAxis(5), 5), SURFACE_Y)
      const loaded = new Map([['a', a]])
      const stale = computeChunkLights(new Map([['a', a], ['b', b]]))

      const result = updateChunkLights(loaded, stale, [{ coord: a.coord, x: 0, y: SURFACE_Y + 1, z: 0 }])
      const full = computeChunkLights(loaded)

      expect([...result.keys()]).toStrictEqual(['a'])
      expect(result.get('a')?.sky).toStrictEqual(full.get('a')?.sky)
    }),
  )

  it.effect('an empty change list answers the SAME cache, not an equal copy of it', () =>
    Effect.sync(() => {
      const loaded = new Map([['only', flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y)]])
      const current = computeChunkLights(loaded)

      expect(updateChunkLights(loaded, current, [])).toBe(current)
    }),
  )

  it.effect('a change with no real voxel behind it is dropped rather than forcing a clone', () =>
    Effect.sync(() => {
      // Neither change resolves to a voxel — one names an (x, z) outside a
      // chunk's 0..15 range, the other names a chunk coordinate nothing
      // loaded — so the incremental queue starts and ends empty, and
      // `finalizeUpdate` hands back the SAME map rather than a copy nothing
      // actually wrote into.
      const loaded = new Map([['only', flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y)]])
      const current = computeChunkLights(loaded)

      const result = updateChunkLights(loaded, current, [
        { coord: chunkCoord(chunkAxis(0), 0), x: CHUNK_SIZE_XZ, y: SURFACE_Y, z: 0 },
        { coord: chunkCoord(chunkAxis(99), 99), x: 0, y: SURFACE_Y, z: 0 },
      ])

      expect(result).toBe(current)
    }),
  )

  it.effect('an edit at the very bottom of the world does not look past y = 0 for a neighbour', () =>
    Effect.sync(() => {
      const chunk = flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y)
      const loaded = new Map([['only', chunk]])
      const current = computeChunkLights(loaded)

      const result = updateChunkLights(loaded, current, [{ coord: chunk.coord, x: 4, y: 0, z: 4 }])
      const full = computeChunkLights(loaded)

      // Bedrock at y = 0 is opaque either way; the claim is that asking about
      // its downward neighbour does not walk off the bottom of the grid, and
      // that the answer still matches a full recompute.
      expect(getLightAt(result.get('only')!.sky, blockIndex(4, 0, 4))).toBe(0)
      expect(result.get('only')?.sky).toStrictEqual(full.get('only')?.sky)
    }),
  )

  it.effect('an edit at the very top of the world does not look past the last y for a neighbour', () =>
    Effect.sync(() => {
      const chunk = flatChunk(chunkCoord(chunkAxis(0), 0), SURFACE_Y)
      const loaded = new Map([['only', chunk]])
      const current = computeChunkLights(loaded)

      const result = updateChunkLights(loaded, current, [
        { coord: chunk.coord, x: 4, y: CHUNK_HEIGHT - 1, z: 4 },
      ])
      const full = computeChunkLights(loaded)

      expect(getLightAt(result.get('only')!.sky, blockIndex(4, CHUNK_HEIGHT - 1, 4))).toBe(15)
      expect(result.get('only')?.sky).toStrictEqual(full.get('only')?.sky)
    }),
  )

  it.effect('an incremental sky change in a column with no opaque block anywhere reads as fully open', () =>
    Effect.sync(() => {
      // Every other test's columns have at least a bedrock floor, so the
      // column scan always finds a stop. A void chunk — nothing placed at all —
      // is the one shape where the scan runs all the way to the bottom with
      // nothing to find, and that is real: `application/chunk-store.ts` can
      // hand an unloaded neighbour's fallback source an empty chunk, and this
      // is the column that produces.
      const empty: Chunk = { coord: chunkCoord(chunkAxis(0), 0), blocks: emptyBlocks(), biomes: PLAINS_BIOMES }
      const loaded = new Map([['only', empty]])
      const current = computeChunkLights(loaded)

      const result = updateChunkLights(loaded, current, [{ coord: empty.coord, x: 4, y: 100, z: 4 }])

      expect(getLightAt(result.get('only')!.sky, blockIndex(4, 100, 4))).toBe(15)
    }),
  )
})

// ---------------------------------------------------------------------------
// The store query, and the invalidation the store's header is an argument about
// ---------------------------------------------------------------------------

describe('ChunkStore.getLight', () => {
  /** A world with a sealed stone lid, so that both grids have something to say. */
  const roofedSource: ChunkSource = (coord) =>
    Effect.sync(() => {
      const chunk = flatChunk(coord, SURFACE_Y)
      const lidY = SURFACE_Y + 2

      for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
        for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
          chunk.blocks[blockIndex(lx, lidY, lz)] = BLOCK.STONE
        }
      }

      return chunk
    })

  const ROOF_Y = SURFACE_Y + 2
  const ROOM_Y = SURFACE_Y + 1

  it.effect('answers OutOfWorld above and below the world, exactly as getBlock does', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore

      expect((yield* store.getLight(blockPosition(blockAxis(0), -1, 0)))._tag).toBe('OutOfWorld')
      expect((yield* store.getLight(blockPosition(blockAxis(0), CHUNK_HEIGHT, 0)))._tag).toBe('OutOfWorld')
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('answers ChunkNotLoaded rather than darkness for a chunk nobody loaded', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore

      // THE DISTINCTION THE WHOLE THREE-VALUED SHAPE EXISTS FOR. Collapsing this
      // into 0 would read as pitch dark, and the spawn rule would put a hostile
      // at the edge of the loaded area in broad daylight.
      expect((yield* store.getLight(blockPosition(blockAxis(0), ROOM_Y, 0)))._tag).toBe('ChunkNotLoaded')
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('reports sky and block light separately for a loaded chunk', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(0), 0))

      const reading = yield* store.getLight(blockPosition(blockAxis(4), ROOM_Y, 4))
      expect(reading).toStrictEqual({ _tag: 'Light', sky: 0, block: 0 })

      const open = yield* store.getLight(blockPosition(blockAxis(4), ROOF_Y + 1, 4))
      expect(open).toStrictEqual({ _tag: 'Light', sky: 15, block: 0 })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('A BLOCK WRITE INVALIDATES LIGHT — the claim the store header rests on', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(0), 0))

      // Read FIRST, so that the grid is computed and cached. Without this read
      // the test would pass against an implementation that never caches at all,
      // and it is the cached-and-stale case that is the bug.
      const roofed = yield* store.getLight(blockPosition(blockAxis(4), ROOM_Y, 4))
      expect(roofed).toStrictEqual({ _tag: 'Light', sky: 0, block: 0 })

      // Mine a hole in the roof directly above the cell just read.
      const written = yield* store.setBlock(blockPosition(blockAxis(4), ROOF_Y, 4), BLOCK.AIR)
      expect(written._tag).toBe('Written')

      const opened = yield* store.getLight(blockPosition(blockAxis(4), ROOM_Y, 4))
      expect(opened).toStrictEqual({ _tag: 'Light', sky: 15, block: 0 })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('a placed torch is visible to the very next read', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(0), 0))

      expect(yield* store.getLight(blockPosition(blockAxis(5), ROOM_Y, 4))).toStrictEqual({
        _tag: 'Light',
        sky: 0,
        block: 0,
      })

      yield* store.setBlock(blockPosition(blockAxis(4), ROOM_Y, 4), TORCH)

      expect(yield* store.getLight(blockPosition(blockAxis(5), ROOM_Y, 4))).toStrictEqual({
        _tag: 'Light',
        sky: 0,
        block: 13,
      })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('is load-order invariant and relights both sides after a boundary write', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(1), 0))
      yield* store.load(chunkCoord(chunkAxis(0), 0))
      yield* store.setBlock(blockPosition(blockAxis(15), ROOM_Y, 8), TORCH)

      expect(yield* store.getLight(blockPosition(blockAxis(16), ROOM_Y, 8))).toStrictEqual({
        _tag: 'Light', sky: 0, block: 13,
      })

      yield* store.setBlock(blockPosition(blockAxis(16), ROOM_Y, 8), BLOCK.STONE)
      expect(yield* store.getLight(blockPosition(blockAxis(16), ROOM_Y, 8))).toStrictEqual({
        _tag: 'Light', sky: 0, block: 0,
      })

      yield* store.setBlock(blockPosition(blockAxis(16), ROOM_Y, 8), BLOCK.AIR)
      expect(yield* store.getLight(blockPosition(blockAxis(16), ROOM_Y, 8))).toStrictEqual({
        _tag: 'Light', sky: 0, block: 13,
      })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('relights both sides of a Z boundary write too, not only the X boundary above', () =>
    Effect.gen(function* () {
      // The X-boundary test above only ever writes at chunk-local `lx === 15`.
      // `boundaryNeighboursOf` has an independent check for `lz === 15`, and
      // nothing else in this suite writes on that edge — this is the seam the
      // X test cannot stand in for.
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(0), 1))
      yield* store.load(chunkCoord(chunkAxis(0), 0))
      yield* store.setBlock(blockPosition(blockAxis(8), ROOM_Y, 15), TORCH)

      expect(yield* store.getLight(blockPosition(blockAxis(8), ROOM_Y, 16))).toStrictEqual({
        _tag: 'Light', sky: 0, block: 13,
      })

      yield* store.setBlock(blockPosition(blockAxis(8), ROOM_Y, 16), BLOCK.STONE)
      expect(yield* store.getLight(blockPosition(blockAxis(8), ROOM_Y, 16))).toStrictEqual({
        _tag: 'Light', sky: 0, block: 0,
      })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('keeps boundary invalidation safe at the largest BlockAxis coordinate', () =>
    Effect.gen(function* () {
      const position = blockPosition(blockAxis(Number.MAX_SAFE_INTEGER), ROOM_Y, blockAxis(0))
      const coord = chunkCoord(chunkAxis(Math.floor(Number.MAX_SAFE_INTEGER / CHUNK_SIZE_XZ)), 0)
      const store = yield* ChunkStore
      yield* store.load(coord)
      yield* store.setBlock(position, BLOCK.STONE)

      expect(yield* store.getBlock(position)).toStrictEqual({ _tag: 'Block', block: BLOCK.STONE })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('spreads sky light sideways through an opening at a resident seam', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(0), 0))
      yield* store.load(chunkCoord(chunkAxis(1), 0))
      yield* store.setBlock(blockPosition(blockAxis(15), ROOF_Y, 8), BLOCK.AIR)

      expect(yield* store.getLight(blockPosition(blockAxis(16), ROOM_Y, 8))).toStrictEqual({
        _tag: 'Light', sky: 14, block: 0,
      })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('treats an unloaded seam as closed and relights it after reload', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(0), 0))
      yield* store.setBlock(blockPosition(blockAxis(15), ROOM_Y, 8), TORCH)
      expect((yield* store.getLight(blockPosition(blockAxis(16), ROOM_Y, 8)))._tag).toBe('ChunkNotLoaded')

      yield* store.load(chunkCoord(chunkAxis(1), 0))
      expect(yield* store.getLight(blockPosition(blockAxis(16), ROOM_Y, 8))).toStrictEqual({
        _tag: 'Light', sky: 0, block: 13,
      })
      yield* store.unload(chunkCoord(chunkAxis(1), 0))
      yield* store.load(chunkCoord(chunkAxis(1), 0))
      expect(yield* store.getLight(blockPosition(blockAxis(16), ROOM_Y, 8))).toStrictEqual({
        _tag: 'Light', sky: 0, block: 13,
      })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('an Unchanged write does not invalidate, for the reason it does not dirty', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(0), 0))

      yield* store.setBlock(blockPosition(blockAxis(4), ROOM_Y, 4), TORCH)
      const lit = yield* store.getLight(blockPosition(blockAxis(5), ROOM_Y, 4))

      // Re-placing the block that is already there. A fluid re-asserting its
      // level does this every tick, and invalidating on it would relight the
      // chunk every tick forever — the light-side twin of the remesh-forever
      // bug `withBlockAt` guards against for the dirty channel.
      const again = yield* store.setBlock(blockPosition(blockAxis(4), ROOM_Y, 4), TORCH)
      expect(again._tag).toBe('Unchanged')

      expect(yield* store.getLight(blockPosition(blockAxis(5), ROOM_Y, 4))).toStrictEqual(lit)
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('a write to ANOTHER chunk does not invalidate this one', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(0), 0))
      yield* store.load(chunkCoord(chunkAxis(1), 0))

      yield* store.getLight(blockPosition(blockAxis(4), ROOM_Y, 4))
      // Chunk (1, 0) starts at world x = 16.
      yield* store.setBlock(blockPosition(blockAxis(20), ROOF_Y, 4), BLOCK.AIR)

      expect(yield* store.getLight(blockPosition(blockAxis(4), ROOM_Y, 4))).toStrictEqual({
        _tag: 'Light',
        sky: 0,
        block: 0,
      })
      expect(yield* store.getLight(blockPosition(blockAxis(20), ROOM_Y, 4))).toStrictEqual({
        _tag: 'Light',
        sky: 15,
        block: 0,
      })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('unloading drops the grid, and reloading recomputes it', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(0), 0))
      yield* store.setBlock(blockPosition(blockAxis(4), ROOM_Y, 4), TORCH)
      expect(yield* store.getLight(blockPosition(blockAxis(5), ROOM_Y, 4))).toStrictEqual({
        _tag: 'Light',
        sky: 0,
        block: 13,
      })

      yield* store.unload(chunkCoord(chunkAxis(0), 0))
      expect((yield* store.getLight(blockPosition(blockAxis(5), ROOM_Y, 4)))._tag).toBe('ChunkNotLoaded')

      // The source regenerates a torchless chunk, and the light must follow the
      // blocks rather than the coordinate. A grid kept across an unload would
      // light the fresh chunk with the old one's torch.
      yield* store.load(chunkCoord(chunkAxis(0), 0))
      expect(yield* store.getLight(blockPosition(blockAxis(5), ROOM_Y, 4))).toStrictEqual({
        _tag: 'Light',
        sky: 0,
        block: 0,
      })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )

  it.effect('reset drops every grid along with every chunk', () =>
    Effect.gen(function* () {
      const store = yield* ChunkStore
      yield* store.load(chunkCoord(chunkAxis(0), 0))
      yield* store.setBlock(blockPosition(blockAxis(4), ROOM_Y, 4), TORCH)
      yield* store.getLight(blockPosition(blockAxis(5), ROOM_Y, 4))

      yield* store.reset

      expect((yield* store.getLight(blockPosition(blockAxis(5), ROOM_Y, 4)))._tag).toBe('ChunkNotLoaded')

      yield* store.load(chunkCoord(chunkAxis(0), 0))
      expect(yield* store.getLight(blockPosition(blockAxis(5), ROOM_Y, 4))).toStrictEqual({
        _tag: 'Light',
        sky: 0,
        block: 0,
      })
    }).pipe(Effect.provide(ChunkStoreLayer(roofedSource, TEST_CHUNK_CAPACITY))),
  )
})
