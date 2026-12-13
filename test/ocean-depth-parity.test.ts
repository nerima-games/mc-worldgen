/**
 * ORC-WG-03: ocean kelp and seagrass placement follows the reference rules.
 * Kelp rolls 0.16 per ocean column; a column without kelp rolls seagrass at 0.22;
 * kelp is 1..8 blocks tall and needs two water cells above every block it takes.
 */
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { BLOCK } from '../src/domain/biome'
import { blockIndex, CHUNK_HEIGHT, CHUNK_SIZE_XZ } from '../src/domain/constants'
import { PLANT, plantSpecialVegetation } from '../src/domain/vegetation'
import { chunkAxis, noiseSeed } from './fixtures/validated-inputs'
import { generateChunkAt } from './helpers/unwrapped-worldgen'

const SEED = noiseSeed(20260101)
const FLOOR_Y = 40
const WATER_LEVEL = 63
const LX = 8
const LZ = 8

const KELP_CHANCE = 0.16
const SEAGRASS_CHANCE = (1 - KELP_CHANCE) * 0.22
const KELP_MAX_HEIGHT = 8

// Each column is a Bernoulli trial, so the observed fraction has standard error
// SE = sqrt(p * (1 - p) / n). A hit outside p +/- 5 * SE has probability about
// 6e-7 for a correct sampler, so k = 5 leaves no realistic false failure while a
// wrong density (for example the old 0.5 split) is off by hundreds of SE.
const SAMPLE_COLUMNS = 20000
const SAMPLE_WIDTH = 200
const TOLERANCE_SE = 5

const blocks = new Uint16Array(CHUNK_HEIGHT * CHUNK_SIZE_XZ * CHUNK_SIZE_XZ)

const resetColumn = (): void => {
  for (let y = 0; y < CHUNK_HEIGHT; y += 1) {
    blocks[blockIndex(LX, y, LZ)] = BLOCK.AIR
  }
}

const fillOcean = (waterTop: number): void => {
  resetColumn()
  blocks[blockIndex(LX, FLOOR_Y, LZ)] = BLOCK.SAND
  for (let y = FLOOR_Y + 1; y <= waterTop; y += 1) {
    blocks[blockIndex(LX, y, LZ)] = BLOCK.WATER
  }
}

const plantAt = (worldX: number, worldZ: number): void => {
  plantSpecialVegetation({
    biome: 'OCEAN',
    blocks,
    lx: LX,
    lz: LZ,
    surfaceY: FLOOR_Y,
    waterLevel: WATER_LEVEL,
    seed: SEED,
    worldX,
    worldZ,
  })
}

const kelpHeightInColumn = (): number => {
  let height = 0
  for (let y = FLOOR_Y + 1; y < CHUNK_HEIGHT; y += 1) {
    if (blocks[blockIndex(LX, y, LZ)] === PLANT.KELP) {
      height += 1
    }
  }
  return height
}

const sampleOcean = () => {
  let kelp = 0
  let seagrass = 0
  const heights = new Set<number>()

  for (let i = 0; i < SAMPLE_COLUMNS; i += 1) {
    fillOcean(WATER_LEVEL)
    plantAt(i % SAMPLE_WIDTH, Math.floor(i / SAMPLE_WIDTH))
    const first = blocks[blockIndex(LX, FLOOR_Y + 1, LZ)]
    if (first === PLANT.KELP) {
      kelp += 1
      heights.add(kelpHeightInColumn())
    } else if (first === PLANT.SEAGRASS) {
      seagrass += 1
    }
  }

  return { kelp, seagrass, heights }
}

const withinTolerance = (observed: number, p: number): boolean =>
  Math.abs(observed / SAMPLE_COLUMNS - p) <= TOLERANCE_SE * Math.sqrt((p * (1 - p)) / SAMPLE_COLUMNS)

describe('ocean kelp and seagrass parity', () => {
  it.effect('places kelp and seagrass at the reference densities', () =>
    Effect.sync(() => {
      const { kelp, seagrass } = sampleOcean()

      expect(kelp, `kelp fraction ${String(kelp / SAMPLE_COLUMNS)} vs ${String(KELP_CHANCE)}`).toSatisfy((n: number) =>
        withinTolerance(n, KELP_CHANCE),
      )
      expect(seagrass, `seagrass fraction ${String(seagrass / SAMPLE_COLUMNS)} vs ${String(SEAGRASS_CHANCE)}`).toSatisfy(
        (n: number) => withinTolerance(n, SEAGRASS_CHANCE),
      )
    }),
  )

  it.effect('grows kelp 1..8 blocks tall and reaches both ends', () =>
    Effect.sync(() => {
      const { heights } = sampleOcean()

      expect(Math.min(...heights)).toBe(1)
      expect(Math.max(...heights)).toBe(KELP_MAX_HEIGHT)
    }),
  )

  it.effect('grows no kelp where a clearance cell above the stalk is not water', () =>
    Effect.sync(() => {
      let kelpColumns = 0
      let blockedTops = 0

      for (let i = 0; i < SAMPLE_COLUMNS; i += 1) {
        const worldX = i % SAMPLE_WIDTH
        const worldZ = Math.floor(i / SAMPLE_WIDTH)

        fillOcean(WATER_LEVEL)
        plantAt(worldX, worldZ)
        if (blocks[blockIndex(LX, FLOOR_Y + 1, LZ)] !== PLANT.KELP) {
          continue
        }
        kelpColumns += 1

        // Water only one cell deep: the first cell has no water two cells above it.
        fillOcean(FLOOR_Y + 1)
        plantAt(worldX, worldZ)
        expect(kelpHeightInColumn()).toBe(0)

        // Water two cells deep still leaves one clearance cell short.
        fillOcean(FLOOR_Y + 2)
        plantAt(worldX, worldZ)
        expect(kelpHeightInColumn()).toBe(0)

        // Three cells deep leaves exactly room for the first kelp block.
        fillOcean(FLOOR_Y + 3)
        plantAt(worldX, worldZ)
        expect(kelpHeightInColumn()).toBe(1)
        blockedTops += 1

        if (blockedTops >= 50) {
          break
        }
      }

      expect(kelpColumns).toBeGreaterThan(0)
      expect(blockedTops).toBe(50)
    }),
  )

  it.effect('produces identical blocks for the same seed and inputs', () =>
    Effect.sync(() => {
      const run = (): Uint16Array => {
        let acc = 0
        const snapshot: Array<number> = []
        for (let i = 0; i < 2000; i += 1) {
          fillOcean(WATER_LEVEL)
          plantAt(i % SAMPLE_WIDTH, Math.floor(i / SAMPLE_WIDTH))
          for (let y = FLOOR_Y; y <= WATER_LEVEL; y += 1) {
            snapshot.push(blocks[blockIndex(LX, y, LZ)] ?? 0)
          }
          acc += 1
        }
        expect(acc).toBe(2000)
        return Uint16Array.from(snapshot)
      }

      const first = run()
      const second = run()

      expect(second).toStrictEqual(first)
      expect(first.some((id) => id === PLANT.KELP)).toBe(true)
    }),
  )
})

describe("generated ocean vegetation", () => {
  it.effect("preserves ocean plants across repeated generation and chunk boundaries", () =>
    Effect.sync(() => {
      const seed = noiseSeed(20260726)
      let kelp = 0
      let seagrass = 0
      let edgePlants = 0
      for (const { cx, cz } of [{ cx: -9, cz: 0 }, { cx: -8, cz: 0 }, { cx: -8, cz: 8 }]) {
        const chunk = generateChunkAt(seed, chunkAxis(cx), chunkAxis(cz))
        const repeated = generateChunkAt(seed, chunkAxis(cx), chunkAxis(cz))
        expect(repeated.blocks).toStrictEqual(chunk.blocks)
        expect(repeated.biomes).toStrictEqual(chunk.biomes)
        for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
          for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
            expect(chunk.blocks[blockIndex(x, 0, z)]).toBe(BLOCK.BEDROCK)
            expect(chunk.blocks[blockIndex(x, CHUNK_HEIGHT - 1, z)]).toBe(BLOCK.AIR)
            for (let y = 1; y < CHUNK_HEIGHT - 1; y += 1) {
              const block = chunk.blocks[blockIndex(x, y, z)]
              if (block !== PLANT.KELP && block !== PLANT.SEAGRASS) continue
              if (block === PLANT.KELP) kelp += 1
              else seagrass += 1
              if (x === 0 || x === CHUNK_SIZE_XZ - 1 || z === 0 || z === CHUNK_SIZE_XZ - 1) edgePlants += 1
              expect(y).toBeLessThan(WATER_LEVEL)
              expect([BLOCK.SAND, BLOCK.DIRT, BLOCK.GRASS, BLOCK.GRAVEL, PLANT.KELP]).toContain(chunk.blocks[blockIndex(x, y - 1, z)])
              expect([BLOCK.WATER, PLANT.KELP]).toContain(chunk.blocks[blockIndex(x, y + 1, z)])
            }
          }
        }
      }
      expect(kelp).toBeGreaterThan(0)
      expect(seagrass).toBeGreaterThan(0)
      expect(edgePlants).toBeGreaterThan(0)
    }),
  )
})
