import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Result } from 'effect'
import { BLOCK } from '../src/domain/biome'
import { CHUNK_HEIGHT, CHUNK_SIZE_XZ, DEFAULT_TERRAIN_LEVELS, blockIndex } from '../src/domain/constants'
import { createTerrainDensitySampler } from '../src/domain/density-function'
import { RIVER_WATER_LEVEL } from '../src/domain/lake-config'
import { resolveSurfaceMaterial } from '../src/domain/surface-resolver'
import {
  type TerrainColumnForGeneration,
  climateAt,
  resolveTerrainColumn,
  resolveTerrainColumnForGeneration,
} from '../src/domain/terrain-column'
import { blockAxis, chunkAxis, noiseSeed } from './fixtures/validated-inputs'
import { generateChunkAt } from './helpers/unwrapped-worldgen'

const HOST_SEED = 20260728
const SEEDS = [1, 4242, HOST_SEED] as const
const SURVEY_HALF_SPAN = 1536
const SURVEY_STRIDE = 64
const MAX_WALK = 80
const MAX_BANK_RISE = 3
/** Where the bed of a river without a lake basin sits, as it did before the banks were sloped. */
const RIVER_BED_Y = 60
const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const
/** Where the browser catalog looks at a mountain (K-01) and a river (K-02) in the host's world. */
const CATALOG_MOUNTAIN = { wx: 340, wz: 468 }
const CATALOG_RIVER = { cx: 33, cz: -9 }

type ColumnAt = (wx: number, wz: number) => TerrainColumnForGeneration
type Sample = Readonly<{ column: TerrainColumnForGeneration; wx: number; wz: number }>

/** Resolves columns from the density height, as chunk generation does. */
const generatedColumns = (seedValue: number): ColumnAt => {
  const seed = noiseSeed(seedValue)
  const sampler = Result.getOrThrow(createTerrainDensitySampler(seed))
  return (x, z) => {
    const wx = blockAxis(x)
    const wz = blockAxis(z)
    const initialSurfaceY = Result.getOrThrow(sampler.surfaceHeightAt(wx, wz))
    return Result.getOrThrow(resolveTerrainColumnForGeneration(seed, wx, wz, DEFAULT_TERRAIN_LEVELS, initialSurfaceY))
  }
}

const isWet = ({ surfaceY, waterLevel }: TerrainColumnForGeneration): boolean => waterLevel !== null && surfaceY < waterLevel

const topBlock = (blocks: ReturnType<typeof generateChunkAt>['blocks'], lx: number, lz: number) => {
  let y = CHUNK_HEIGHT - 1
  while (y > 0 && blocks[blockIndex(lx, y, lz)] === BLOCK.AIR) {
    y -= 1
  }
  return { block: blocks[blockIndex(lx, y, lz)], y }
}

const catalogRiverChunks = () =>
  [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dz) => {
    const cx = CATALOG_RIVER.cx + dx
    const cz = CATALOG_RIVER.cz + dz
    return { cx, cz, ...generateChunkAt(noiseSeed(HOST_SEED), chunkAxis(cx), chunkAxis(cz), { decorate: false }) }
  }))

const survey = (columnAt: ColumnAt): ReadonlyArray<Sample> => {
  const samples: Array<Sample> = []
  for (let wx = -SURVEY_HALF_SPAN; wx <= SURVEY_HALF_SPAN; wx += SURVEY_STRIDE) {
    for (let wz = -SURVEY_HALF_SPAN; wz <= SURVEY_HALF_SPAN; wz += SURVEY_STRIDE) {
      samples.push({ column: columnAt(wx, wz), wx, wz })
    }
  }
  return samples
}

/** The first column outside the river in each direction, walking from a river column. */
const banksAround = (columnAt: ColumnAt, { wx, wz }: Sample): ReadonlyArray<TerrainColumnForGeneration> =>
  STEPS.flatMap(([dx, dz]) => {
    for (let distance = 1; distance <= MAX_WALK; distance += 1) {
      const column = columnAt(wx + dx * distance, wz + dz * distance)
      if (column.biome !== 'RIVER') {
        return [column]
      }
    }
    return []
  })

describe.each(SEEDS)('river banks and dry basins, seed %i', (seed) => {
  const columnAt = generatedColumns(seed)
  const samples = survey(columnAt)
  const rivers = samples.filter(({ column }) => column.biome === 'RIVER')

  it.effect('slopes the land down to the river instead of leaving a cliff beside it', () =>
    Effect.sync(() => {
      const dryBanks = rivers.flatMap((river) => banksAround(columnAt, river)).filter((bank) => !isWet(bank))

      expect(dryBanks.length).toBeGreaterThan(20)
      expect(dryBanks.some((bank) => bank.initialSurfaceY - RIVER_WATER_LEVEL > MAX_BANK_RISE)).toBe(true)
      for (const bank of dryBanks) {
        expect(bank.surfaceY).toBeGreaterThan(RIVER_WATER_LEVEL)
        expect(bank.surfaceY - RIVER_WATER_LEVEL).toBeLessThanOrEqual(MAX_BANK_RISE)
      }
    }),
  )

  it.effect('keeps every river column under water, even where a lake basin crosses it', () =>
    Effect.sync(() => {
      expect(rivers.length).toBeGreaterThan(10)
      for (const { column } of rivers) {
        expect(column.waterLevel).toBe(RIVER_WATER_LEVEL)
        expect(column.surfaceY).toBeLessThan(RIVER_WATER_LEVEL)
      }
      const openRivers = rivers.filter(({ column }) => column.lakeBasinY === null)
      expect(openRivers.length).toBeGreaterThan(0)
      for (const { column } of openRivers) {
        expect(column.surfaceY).toBe(RIVER_BED_Y)
      }
    }),
  )

  it.effect('only ever lowers the terrain, and leaves it alone away from rivers', () =>
    Effect.sync(() => {
      const farColumns = samples.filter(({ column, wx, wz }) => {
        const { continentalness, riverNoise } = climateAt(noiseSeed(seed), blockAxis(wx), blockAxis(wz))
        const outsideBank = Math.abs(riverNoise - 0.5) > 0.08 || continentalness > 0.75 || continentalness < -0.55
        return outsideBank && column.lakeBasinY === null
      })

      expect(farColumns.length).toBeGreaterThan(100)
      for (const { column } of farColumns) {
        expect(column.surfaceY).toBe(column.initialSurfaceY)
      }
      for (const { column } of samples) {
        expect(column.surfaceY).toBeLessThanOrEqual(column.initialSurfaceY)
      }
    }),
  )

  it.effect('gives a basin above the water its own biome surface, not a lake bed', () =>
    Effect.sync(() => {
      const dryBasins = samples.filter(({ column }) => column.lakeBasinY !== null && !isWet(column))

      expect(dryBasins.length).toBeGreaterThan(50)
      for (const { column } of dryBasins) {
        expect(column.surface).toStrictEqual(
          resolveSurfaceMaterial(column.biome, column.surfaceY, DEFAULT_TERRAIN_LEVELS.lakeLevel),
        )
      }
      for (const { column } of dryBasins.filter((sample) => sample.column.biome === 'MOUNTAINS')) {
        expect(column.surface.top).toBe(BLOCK.STONE)
      }
    }),
  )

  it.effect('resolves a public query and a generated column alike when both start from the same height', () =>
    Effect.sync(() => {
      for (const { wx, wz } of samples) {
        const column = resolveTerrainColumn(noiseSeed(seed), wx, wz, DEFAULT_TERRAIN_LEVELS)
        const generated = Result.getOrThrow(resolveTerrainColumnForGeneration(
          noiseSeed(seed),
          blockAxis(wx),
          blockAxis(wz),
          DEFAULT_TERRAIN_LEVELS,
          column.initialSurfaceY,
        ))
        expect(generated).toStrictEqual({
          ...column,
          kernelBiome: generated.kernelBiome,
          lakeBasinY: Option.getOrNull(column.lakeBasinY),
        })
      }
    }),
  )
})

describe('the catalog positions in the host world', () => {
  it.effect('covers most mountain columns with stone (K-01)', () =>
    Effect.sync(() => {
      const columnAt = generatedColumns(HOST_SEED)
      const tops: Array<number> = []
      for (let dx = -32; dx <= 32; dx += 1) {
        for (let dz = -32; dz <= 32; dz += 1) {
          const column = columnAt(CATALOG_MOUNTAIN.wx + dx, CATALOG_MOUNTAIN.wz + dz)
          if (column.biome === 'MOUNTAINS' && !isWet(column)) {
            tops.push(column.surface.top)
          }
        }
      }

      expect(tops.length).toBeGreaterThan(1000)
      expect(tops.filter((top) => top === BLOCK.STONE).length / tops.length).toBeGreaterThan(0.5)
    }),
  )

  it.effect('finds water in the same columns as the generated chunks', () =>
    Effect.sync(() => {
      const columnAt = generatedColumns(HOST_SEED)
      let wetColumns = 0
      for (const { blocks, cx, cz } of catalogRiverChunks()) {
        for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
          for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
            const wet = isWet(columnAt(cx * CHUNK_SIZE_XZ + lx, cz * CHUNK_SIZE_XZ + lz))
            expect(topBlock(blocks, lx, lz).block === BLOCK.WATER).toBe(wet)
            wetColumns += wet ? 1 : 0
          }
        }
      }

      expect(wetColumns).toBeGreaterThan(500)
    }),
  )

  it.effect('meets the river water with banks at most three blocks high in generated chunks (K-02)', () =>
    Effect.sync(() => {
      const rises: Array<number> = []
      for (const { blocks } of catalogRiverChunks()) {
        const isWater = (lx: number, lz: number): boolean => blocks[blockIndex(lx, RIVER_WATER_LEVEL, lz)] === BLOCK.WATER
        for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
          for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
            const besideWater = STEPS.some(([dx, dz]) => {
              const nx = lx + dx
              const nz = lz + dz
              return nx >= 0 && nx < CHUNK_SIZE_XZ && nz >= 0 && nz < CHUNK_SIZE_XZ && isWater(nx, nz)
            })
            const top = topBlock(blocks, lx, lz)
            if (top.block !== BLOCK.WATER && besideWater) {
              rises.push(top.y - RIVER_WATER_LEVEL)
            }
          }
        }
      }

      expect(rises.length).toBeGreaterThan(10)
      expect(rises.filter((rise) => rise >= 0 && rise <= MAX_BANK_RISE).length / rises.length).toBeGreaterThanOrEqual(0.9)
    }),
  )
})
