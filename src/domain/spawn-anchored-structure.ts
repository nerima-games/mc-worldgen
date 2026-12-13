import { type BlockId, blockIdOf } from '@nerima-games/mc-kernel'
import type { NaturalStructureBlockPlacement, NaturalStructureMarker, SpawnAnchoredPlan } from './natural-structure-types.js'
import { channelSeed, latticeValue } from './noise-compatibility.js'
import type { BlockAxis } from '@nerima-games/mc-kernel/domain/coordinates'
import type { NoiseSeed } from '@nerima-games/mc-noise'
import { Option } from 'effect'
import type { OverworldTerrainSampler } from './structure-siting.js'
import { blockAxisFromKnownSafeInteger } from './coordinate-compatibility.js'
import { boundsFor } from './natural-structure-plan-builder.js'

/** Closest and farthest horizontal distance, in blocks, between the spawn point and the bonus chest. */
export const BONUS_CHEST_MIN_DISTANCE = 2
export const BONUS_CHEST_MAX_DISTANCE = 4

const BONUS_CHEST_BLOCK: Readonly<Record<'CHEST' | 'TORCH', BlockId>> = Object.freeze({
  CHEST: Option.getOrThrow(blockIdOf('chest')),
  TORCH: Option.getOrThrow(blockIdOf('torch')),
})

type Offset = { readonly dx: number; readonly dz: number }
type Column = { readonly x: number; readonly z: number }

const STEP = 1
const NO_OFFSET = 0
const TORCH_OFFSETS: ReadonlyArray<Offset> = Object.freeze([
  { dx: STEP, dz: NO_OFFSET },
  { dx: -STEP, dz: NO_OFFSET },
  { dx: NO_OFFSET, dz: STEP },
  { dx: NO_OFFSET, dz: -STEP },
])

const MIN_SQUARED_DISTANCE = BONUS_CHEST_MIN_DISTANCE * BONUS_CHEST_MIN_DISTANCE
const MAX_SQUARED_DISTANCE = BONUS_CHEST_MAX_DISTANCE * BONUS_CHEST_MAX_DISTANCE

const withinRing = (offset: Offset): boolean => {
  const squared = offset.dx * offset.dx + offset.dz * offset.dz
  return squared >= MIN_SQUARED_DISTANCE && squared <= MAX_SQUARED_DISTANCE
}

/** Row-major offsets whose Euclidean distance from the spawn point is within the allowed ring. */
const chestOffsets = (): ReadonlyArray<Offset> => {
  const offsets: Array<Offset> = []
  for (let dz = -BONUS_CHEST_MAX_DISTANCE; dz <= BONUS_CHEST_MAX_DISTANCE; dz += STEP) {
    for (let dx = -BONUS_CHEST_MAX_DISTANCE; dx <= BONUS_CHEST_MAX_DISTANCE; dx += STEP) {
      if (withinRing({ dx, dz })) {offsets.push({ dx, dz })}
    }
  }
  return Object.freeze(offsets)
}

const CHEST_OFFSETS = chestOffsets()

const columnAt = (spawn: Column, offset: Offset): Column => ({ x: spawn.x + offset.dx, z: spawn.z + offset.dz })

const isDry = (sampleTerrain: OverworldTerrainSampler, column: Column): boolean => {
  const sample = sampleTerrain(blockAxisFromKnownSafeInteger(column.x), blockAxisFromKnownSafeInteger(column.z))
  return sample.surfaceY >= sample.seaLevel
}

const torchColumns = (chest: Column): ReadonlyArray<Column> => TORCH_OFFSETS.map((offset) => columnAt(chest, offset))

const footprintIsDry = (sampleTerrain: OverworldTerrainSampler, chest: Column): boolean =>
  [chest, ...torchColumns(chest)].every((column) => isDry(sampleTerrain, column))

const topAt = (sampleTerrain: OverworldTerrainSampler, column: Column): number =>
  sampleTerrain(blockAxisFromKnownSafeInteger(column.x), blockAxisFromKnownSafeInteger(column.z)).surfaceY + STEP

/** The roll depends only on the world seed and the spawn column. */
const rolledStart = (seed: NoiseSeed, spawn: Column): number =>
  Math.floor(latticeValue(channelSeed(seed, 'overworld:bonus-chest:roll'), spawn.x, spawn.z) * CHEST_OFFSETS.length)

const offsetsFromRoll = (start: number): ReadonlyArray<Offset> =>
  [...CHEST_OFFSETS.slice(start), ...CHEST_OFFSETS.slice(NO_OFFSET, start)]

const placement = (block: BlockId, column: Column, y: number): NaturalStructureBlockPlacement => Object.freeze({
  block,
  x: blockAxisFromKnownSafeInteger(column.x),
  y: blockAxisFromKnownSafeInteger(y),
  z: blockAxisFromKnownSafeInteger(column.z),
})

const planAt = (
  seed: NoiseSeed,
  spawn: { readonly x: BlockAxis; readonly z: BlockAxis },
  chest: Column,
  sampleTerrain: OverworldTerrainSampler,
): SpawnAnchoredPlan => {
  const chestPlacement = placement(BONUS_CHEST_BLOCK.CHEST, chest, topAt(sampleTerrain, chest))
  const blocks = Object.freeze([
    chestPlacement,
    ...torchColumns(chest).map((column) => placement(BONUS_CHEST_BLOCK.TORCH, column, topAt(sampleTerrain, column))),
  ])
  const markers: ReadonlyArray<NaturalStructureMarker> = Object.freeze([
    Object.freeze({ kind: 'loot-chest', lootTable: 'bonus-chest', x: chestPlacement.x, y: chestPlacement.y, z: chestPlacement.z } as const),
  ])
  return Object.freeze({
    blocks,
    bounds: boundsFor(blocks, markers),
    dimension: 'overworld',
    id: `bonus-chest:${String(seed)}:${String(spawn.x)}:${String(spawn.z)}`,
    kind: 'bonus-chest',
    markers,
    origin: Object.freeze({ x: chestPlacement.x, y: chestPlacement.y, z: chestPlacement.z }),
    spawn: Object.freeze({ x: spawn.x, z: spawn.z }),
  })
}

/**
 * Plans the bonus chest next to the world spawn point: one chest 2 to 4 blocks away and a torch on each
 * side of it. Starting from the rolled offset, the first offset whose chest and torch columns are all at or
 * above sea level wins; `Option.none()` means no such offset exists around this spawn point.
 */
export const planBonusChestForSpawn = (
  seed: NoiseSeed,
  spawn: { readonly x: BlockAxis; readonly z: BlockAxis },
  sampleTerrain: OverworldTerrainSampler,
): Option.Option<SpawnAnchoredPlan> =>
  Option.map(
    Option.fromNullishOr(
      offsetsFromRoll(rolledStart(seed, spawn))
        .map((offset) => columnAt(spawn, offset))
        .find((chest) => footprintIsDry(sampleTerrain, chest)),
    ),
    (chest) => planAt(seed, spawn, chest, sampleTerrain),
  )
