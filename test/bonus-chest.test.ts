import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Result } from 'effect'
import { decodeSave, encodeSave } from '@nerima-games/mc-save'
import { blockIdOf } from '@nerima-games/mc-kernel'
import { CHUNK_FORMAT, CHUNK_FORMAT_V3, chunkIntegrityMetadataFor, type ChunkEncodedV3 } from '../src/domain/chunk-format'
import { CHUNK_SIZE_XZ, blockIndex } from '../src/domain/constants'
import { applyNaturalStructurePlansToChunk } from '../src/domain/natural-structure-application'
import {
  BONUS_CHEST_MAX_DISTANCE,
  BONUS_CHEST_MIN_DISTANCE,
  planBonusChestForSpawn,
} from '../src/domain/spawn-anchored-structure'
import type { NaturalStructurePlan, SpawnAnchoredPlan } from '../src/domain/natural-structure-types'
import type { OverworldTerrainSampler } from '../src/domain/structure-siting'
import { withDefaultBlockStates } from '../src/domain/chunk'
import { generateChunk } from './helpers/unwrapped-worldgen'
import { blockAxis, noiseSeed, validatedChunkCoord } from './fixtures/validated-inputs'

const CHEST_ID = Option.getOrThrow(blockIdOf('chest'))
const TORCH_ID = Option.getOrThrow(blockIdOf('torch'))
const SURFACE_Y = 70
const SEA_LEVEL = 63
const FLAT: OverworldTerrainSampler = () => ({ biome: 'PLAINS', seaLevel: blockAxis(SEA_LEVEL), surfaceY: blockAxis(SURFACE_Y) })
const SPAWN = { x: blockAxis(8), z: blockAxis(-5) }
const SEED = noiseSeed(20261213)

const planFor = (seed = SEED, spawn = SPAWN, sampler: OverworldTerrainSampler = FLAT): SpawnAnchoredPlan => {
  const plan = planBonusChestForSpawn(seed, spawn, sampler)
  if (Option.isNone(plan)) throw new Error('expected a bonus chest plan')
  return plan.value
}

const chestOf = (plan: SpawnAnchoredPlan) => plan.blocks.filter((block) => block.block === CHEST_ID)
const torchesOf = (plan: SpawnAnchoredPlan) => plan.blocks.filter((block) => block.block === TORCH_ID)

describe('bonus chest plan', () => {
  it('places one chest and four torches', () => {
    const plan = planFor()
    expect(chestOf(plan)).toHaveLength(1)
    expect(torchesOf(plan)).toHaveLength(4)
    expect(plan.blocks).toHaveLength(5)
    const [chest] = chestOf(plan)
    expect(plan.markers).toStrictEqual([{ kind: 'loot-chest', lootTable: 'bonus-chest', x: chest!.x, y: chest!.y, z: chest!.z }])
  })

  it('puts the chest 2 to 4 blocks from spawn, one block above the surface', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const plan = planFor(noiseSeed(seed))
      const [chest] = chestOf(plan)
      const distance = Math.hypot(chest!.x - SPAWN.x, chest!.z - SPAWN.z)
      expect(distance).toBeGreaterThanOrEqual(BONUS_CHEST_MIN_DISTANCE)
      expect(distance).toBeLessThanOrEqual(BONUS_CHEST_MAX_DISTANCE)
      expect(chest!.y).toBe(SURFACE_Y + 1)
    }
  })

  it('puts a torch on each side of the chest', () => {
    const plan = planFor()
    const [chest] = chestOf(plan)
    const sides = torchesOf(plan).map((torch) => [torch.x - chest!.x, torch.z - chest!.z])
    expect(sides).toStrictEqual(expect.arrayContaining([[1, 0], [-1, 0], [0, 1], [0, -1]]))
    expect(torchesOf(plan).every((torch) => torch.y === SURFACE_Y + 1)).toBe(true)
  })

  it('is deterministic for a fixed seed and spawn point', () => {
    expect(planFor()).toStrictEqual(planFor())
    expect(planFor().id).toBe(`bonus-chest:${String(SEED)}:8:-5`)
  })

  it('pins the placement for the fixed seed', () => {
    const [chest] = chestOf(planFor())
    expect([chest!.x, chest!.y, chest!.z]).toStrictEqual([6, 71, -8])
  })

  it('derives the roll from both the seed and the spawn point', () => {
    const chests = new Set<string>()
    for (let seed = 1; seed <= 50; seed += 1) {
      const [chest] = chestOf(planFor(noiseSeed(seed)))
      chests.add(`${String(chest!.x)},${String(chest!.z)}`)
    }
    expect(chests.size).toBeGreaterThan(5)
    const spawnChests = new Set<string>()
    for (let x = 0; x < 50; x += 1) {
      const [chest] = chestOf(planFor(SEED, { x: blockAxis(x), z: SPAWN.z }))
      spawnChests.add(`${String(chest!.x - x)},${String(chest!.z)}`)
    }
    expect(spawnChests.size).toBeGreaterThan(5)
  })

  it('follows the terrain under each torch and the chest', () => {
    const sloped: OverworldTerrainSampler = (x, z) => ({ biome: 'PLAINS', seaLevel: blockAxis(SEA_LEVEL), surfaceY: blockAxis(70 + (x % 3) + (z % 2 === 0 ? 1 : 0)) })
    const plan = planFor(SEED, SPAWN, sloped)
    for (const block of plan.blocks) {
      expect(block.y).toBe(sloped(block.x, block.z).surfaceY + 1)
    }
  })

  it('skips offsets whose footprint touches water and finds none when all are wet', () => {
    const wetEast: OverworldTerrainSampler = (x) => ({ biome: 'PLAINS', seaLevel: blockAxis(SEA_LEVEL), surfaceY: blockAxis(x > SPAWN.x ? 40 : SURFACE_Y) })
    for (let seed = 1; seed <= 100; seed += 1) {
      const plan = planFor(noiseSeed(seed), SPAWN, wetEast)
      expect(plan.blocks.every((block) => block.x <= SPAWN.x)).toBe(true)
    }
    const allWet: OverworldTerrainSampler = () => ({ biome: 'OCEAN', seaLevel: blockAxis(SEA_LEVEL), surfaceY: blockAxis(40) })
    expect(Option.isNone(planBonusChestForSpawn(SEED, SPAWN, allWet))).toBe(true)
  })

  it('keeps a column whose surface is exactly at sea level', () => {
    const atSeaLevel: OverworldTerrainSampler = () => ({ biome: 'PLAINS', seaLevel: blockAxis(SEA_LEVEL), surfaceY: blockAxis(SEA_LEVEL) })
    expect(Option.isSome(planBonusChestForSpawn(SEED, SPAWN, atSeaLevel))).toBe(true)
  })

  it.each([BONUS_CHEST_MIN_DISTANCE, BONUS_CHEST_MAX_DISTANCE])('accepts a chest exactly %i blocks away when it is the only dry footprint', (distance) => {
    const footprint = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => `${String(SPAWN.x + distance + dx!)},${String(SPAWN.z + dz!)}`)
    const onlyFootprintDry: OverworldTerrainSampler = (x, z) => ({
      biome: 'PLAINS',
      seaLevel: blockAxis(SEA_LEVEL),
      surfaceY: blockAxis(footprint.includes(`${String(x)},${String(z)}`) ? SURFACE_Y : 40),
    })
    for (let seed = 1; seed <= 20; seed += 1) {
      const [chest] = chestOf(planFor(noiseSeed(seed), SPAWN, onlyFootprintDry))
      expect([chest!.x - SPAWN.x, chest!.z - SPAWN.z]).toStrictEqual([distance, 0])
    }
  })

  it('reaches every candidate offset, including the last one', () => {
    const offsets = new Set<string>()
    for (let seed = 1; seed <= 3000; seed += 1) {
      const [chest] = chestOf(planFor(noiseSeed(seed)))
      offsets.add(`${String(chest!.x - SPAWN.x)},${String(chest!.z - SPAWN.z)}`)
    }
    expect(offsets.size).toBe(40)
    expect(offsets.has('0,4')).toBe(true)
  })

  it('rolls differently for mirrored spawn columns', () => {
    const differing = Array.from({ length: 50 }, (_, index) => noiseSeed(index + 1)).filter((seed) => {
      const east = chestOf(planFor(seed, { x: blockAxis(12), z: SPAWN.z }))[0]!
      const west = chestOf(planFor(seed, { x: blockAxis(-12), z: SPAWN.z }))[0]!
      return east.x - 12 !== west.x + 12 || east.z !== west.z
    })
    expect(differing.length).toBeGreaterThan(10)
  })

  it('records the spawn column, the chest as origin, and the overworld', () => {
    const plan = planFor()
    const [chest] = chestOf(plan)
    expect(plan.spawn).toStrictEqual({ x: SPAWN.x, z: SPAWN.z })
    expect(plan.origin).toStrictEqual({ x: chest!.x, y: chest!.y, z: chest!.z })
    expect(plan.dimension).toBe('overworld')
    expect(plan.kind).toBe('bonus-chest')
  })

  it('bounds cover every block and marker', () => {
    const plan = planFor()
    for (const block of plan.blocks) {
      expect(block.x).toBeGreaterThanOrEqual(plan.bounds.minX)
      expect(block.x).toBeLessThanOrEqual(plan.bounds.maxX)
      expect(block.z).toBeGreaterThanOrEqual(plan.bounds.minZ)
      expect(block.z).toBeLessThanOrEqual(plan.bounds.maxZ)
    }
  })
})

describe('bonus chest in a chunk', () => {
  const plan = planFor()
  const [chest] = chestOf(plan)
  const chunkX = Math.floor(chest!.x / CHUNK_SIZE_XZ)
  const chunkZ = Math.floor(chest!.z / CHUNK_SIZE_XZ)
  const applied = Result.getOrThrow(withDefaultBlockStates(
    applyNaturalStructurePlansToChunk(generateChunk(SEED, validatedChunkCoord(chunkX, chunkZ)), [plan]),
  ))
  const expectedMarker = {
    kind: 'loot-chest',
    lootTable: 'bonus-chest',
    structureId: plan.id,
    structureKind: 'bonus-chest',
    x: chest!.x,
    y: chest!.y,
    z: chest!.z,
  } as const

  it('writes the chest block and a bonus-chest marker into the chunk that holds it', () => {
    const index = blockIndex(chest!.x - chunkX * CHUNK_SIZE_XZ, chest!.y, chest!.z - chunkZ * CHUNK_SIZE_XZ)
    expect(applied.blocks[index]).toBe(CHEST_ID)
    expect(applied.naturalStructureMarkers).toStrictEqual([expectedMarker])
  })

  it('applies alongside region-grid plans in stable id order', () => {
    const regionPlan = (id: string, kind: 'igloo' | 'village', block: number): NaturalStructurePlan => {
      const position = { x: blockAxis(chunkX * CHUNK_SIZE_XZ), y: blockAxis(block), z: blockAxis(chunkZ * CHUNK_SIZE_XZ) }
      return {
        blocks: [{ ...position, block: TORCH_ID }],
        bounds: { maxX: position.x, maxY: position.y, maxZ: position.z, minX: position.x, minY: position.y, minZ: position.z },
        dimension: 'overworld',
        id,
        kind,
        markers: [],
        origin: position,
        region: { x: 0, z: 0 },
      }
    }
    const first = regionPlan('a-igloo', 'igloo', 65)
    const last = regionPlan('z-village', 'village', 66)
    const mixed = applyNaturalStructurePlansToChunk(applied, [last, plan, first, plan])
    expect(mixed.naturalStructureIds).toStrictEqual(['a-igloo', plan.id, 'z-village'])
    expect(mixed.naturalStructureMarkers).toStrictEqual([expectedMarker])
  })

  it.effect('keeps the marker through an encode and decode', () =>
    Effect.gen(function* () {
      const envelope = yield* encodeSave(CHUNK_FORMAT, applied)
      expect(envelope.version).toBe(4)
      const restored = yield* decodeSave(CHUNK_FORMAT, envelope)
      expect(restored.naturalStructureIds).toStrictEqual([plan.id])
      expect(restored.naturalStructureMarkers).toStrictEqual([expectedMarker])
    }),
  )

  it.effect('still reads a marker written before bonus-chest existed', () =>
    Effect.gen(function* () {
      const legacy = { ...expectedMarker, lootTable: 'village', structureKind: 'village' } as const
      const envelope = yield* encodeSave(CHUNK_FORMAT, { ...applied, naturalStructureMarkers: [legacy] })
      const restored = yield* decodeSave(CHUNK_FORMAT, envelope)
      expect(restored.naturalStructureMarkers).toStrictEqual([legacy])
    }),
  )

  it.effect('reads a payload whose markers were written before bonus-chest existed', () =>
    Effect.gen(function* () {
      // The marker JSON below is exactly what the writer before this change emitted for a village chest.
      // A chunk carrying a bonus-chest marker cannot be read by that older reader: its closed
      // structureKind and lootTable lists reject the new literal, so the whole chunk fails to decode.
      const oldMarkers = [{ kind: 'loot-chest', lootTable: 'village', structureId: 'village:1:0:0', structureKind: 'village', x: 3, y: 64, z: 4 }]
      const envelope = yield* encodeSave(CHUNK_FORMAT_V3, applied)
      const current = envelope.payload as ChunkEncodedV3
      const payload = {
        ...current,
        integrity: chunkIntegrityMetadataFor({
          biomes: applied.biomes,
          blockStates: applied.blockStates,
          blocks: applied.blocks,
          endFeatureIds: [],
          endFeatureMarkers: [],
          naturalStructureIds: ['village:1:0:0'],
          naturalStructureMarkers: oldMarkers as never,
        }),
        naturalStructureIds: ['village:1:0:0'],
        naturalStructureMarkers: oldMarkers,
      }
      const restored = yield* decodeSave(CHUNK_FORMAT, { ...envelope, payload })
      expect(restored.naturalStructureMarkers).toStrictEqual(oldMarkers)
    }),
  )

  it.effect('refuses a structure kind outside the closed list', () =>
    Effect.gen(function* () {
      const envelope = yield* encodeSave(CHUNK_FORMAT, applied)
      const payload = envelope.payload as { naturalStructureMarkers: Array<{ structureKind: string }> }
      const forged = { ...envelope, payload: { ...payload, naturalStructureMarkers: [{ ...payload.naturalStructureMarkers[0], structureKind: 'bonus-chests' }] } }
      const outcome = yield* Effect.result(decodeSave(CHUNK_FORMAT, forged))
      expect(outcome._tag).toBe('Failure')
    }),
  )
})
