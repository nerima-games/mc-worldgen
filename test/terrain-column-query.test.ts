import { describe, expect, it } from '@effect/vitest'
import { Effect, Result } from 'effect'
import { BLOCK } from '../src/domain/biome'
import { CHUNK_HEIGHT, CHUNK_SIZE_XZ, DEFAULT_TERRAIN_LEVELS, blockIndex } from '../src/domain/constants'
import type { OverworldTerrainSampler } from '../src/domain/structure-siting'
import { terrainColumnAt } from '../src/domain/terrain'
import { VILLAGE_BLOCK, villageVillagerSpawnsForChunk } from '../src/domain/village'
import { blockAxis, chunkAxis, noiseSeed } from './fixtures/validated-inputs'
import { generateChunkAt } from './helpers/unwrapped-worldgen'

/** Inland, river, lake, shore and ocean chunks. No ravine cuts them, so their top block is the resolved surface. */
const CHUNKS = [
  { chunks: [[0, 0], [5, 7], [-8, 8], [40, 40]], seed: 0 },
  { chunks: [[63, 64], [16, -16], [-30, 12], [33, -9]], seed: 1 },
  { chunks: [[0, 0], [33, -9], [2, -5], [21, -40]], seed: 1337 },
  { chunks: [[33, -9], [-17, 24], [21, -40]], seed: 20260728 },
] as const
/** The seed 1 village that `village.test.ts` records on generated terrain. */
const VILLAGE = { seed: 1, x: -588, z: 1484 }
const VILLAGE_CHUNK_REACH = 2
const HOUSES_PER_VILLAGE = 2

const NOT_GROUND: ReadonlySet<number | undefined> = new Set([BLOCK.AIR, BLOCK.WATER, BLOCK.ICE])

const generatedColumn = (blocks: ReturnType<typeof generateChunkAt>['blocks'], lx: number, lz: number) => {
  let surfaceY = CHUNK_HEIGHT - 1
  while (surfaceY > 0 && NOT_GROUND.has(blocks[blockIndex(lx, surfaceY, lz)])) {
    surfaceY -= 1
  }
  return { surfaceY, wet: blocks[blockIndex(lx, surfaceY + 1, lz)] !== BLOCK.AIR }
}

const queriedTerrain = (seed: number): OverworldTerrainSampler => (x, z) => {
  const { biome, surfaceY } = terrainColumnAt(noiseSeed(seed), x, z)
  return { biome, seaLevel: blockAxis(DEFAULT_TERRAIN_LEVELS.seaLevel), surfaceY }
}

describe('terrainColumnAt on generated terrain', () => {
  it.effect.each(CHUNKS)('reports the height and water of every generated column (seed $seed)', ({ chunks, seed }) =>
    Effect.sync(() => {
      for (const [cx, cz] of chunks) {
        const { blocks } = generateChunkAt(noiseSeed(seed), chunkAxis(cx), chunkAxis(cz), { decorate: false })
        const generated: Array<unknown> = []
        const queried: Array<unknown> = []
        for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
          for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
            const { surfaceY, waterLevel } = terrainColumnAt(
              noiseSeed(seed),
              blockAxis(cx * CHUNK_SIZE_XZ + lx),
              blockAxis(cz * CHUNK_SIZE_XZ + lz),
            )
            generated.push({ lx, lz, ...generatedColumn(blocks, lx, lz) })
            queried.push({ lx, lz, surfaceY, wet: waterLevel !== null && surfaceY < waterLevel })
          }
        }
        expect(queried, `chunk (${String(cx)}, ${String(cz)})`).toStrictEqual(generated)
      }
    }),
  )

  it.effect('places villagers inside the houses of the generated village', () =>
    Effect.sync(() => {
      const seed = noiseSeed(VILLAGE.seed)
      const centerX = Math.floor(VILLAGE.x / CHUNK_SIZE_XZ)
      const centerZ = Math.floor(VILLAGE.z / CHUNK_SIZE_XZ)
      let villagers = 0
      for (let cx = centerX - VILLAGE_CHUNK_REACH; cx <= centerX + VILLAGE_CHUNK_REACH; cx += 1) {
        for (let cz = centerZ - VILLAGE_CHUNK_REACH; cz <= centerZ + VILLAGE_CHUNK_REACH; cz += 1) {
          const spawns = Result.getOrThrow(
            villageVillagerSpawnsForChunk(seed, chunkAxis(cx), chunkAxis(cz), queriedTerrain(VILLAGE.seed)),
          )
          for (const spawn of spawns) {
            const { blocks } = generateChunkAt(seed, chunkAxis(cx), chunkAxis(cz))
            const blockAt = (y: number) => blocks[blockIndex(spawn.x - cx * CHUNK_SIZE_XZ, y, spawn.z - cz * CHUNK_SIZE_XZ)]
            expect(blockAt(spawn.y - 1)).toBe(VILLAGE_BLOCK.TIMBER)
            expect(blockAt(spawn.y)).toBe(BLOCK.AIR)
            expect(blockAt(spawn.y + 1)).toBe(BLOCK.AIR)
            villagers += 1
          }
        }
      }
      expect(villagers).toBe(HOUSES_PER_VILLAGE)
    }),
  )
})
