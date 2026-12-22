/**
 * Underground lava pools.
 *
 * A pool is one deterministic column bowl per 64×64 world cell. The cell
 * boundary is part of the contract: a pool (and the one-block solid seal that
 * surrounds its underside and sides) never leaves its own cell, so a chunk
 * never needs to read a neighbour to know whether it is in a pool. That is
 * what keeps generation order-independent across chunk borders.
 *
 * The pass runs after caves, ores and ravines, and before natural structures.
 * It deliberately leaves every ore id in place: an ore cell that falls inside
 * the bowl stays an ore and the surrounding solid seal keeps the remaining
 * lava enclosed. Structures are applied afterwards by the existing pipeline,
 * so their cells win over both the lava and the seal.
 */
import { CHUNK_SIZE_XZ, blockIndex } from './constants.js'
import { type NoiseSeed, mulberry32 } from '@nerima-games/mc-noise'
import { BLOCK } from './biome.js'
import type { ChunkCoord } from '@nerima-games/mc-kernel'
import { ORE_IDS } from './ore.js'
import { channelSeed } from './noise-compatibility.js'
import { readBlock } from './chunk.js'

/** Horizontal side of the absolute cell that owns exactly one lava pool. */
export const LAVA_POOL_CELL_SIZE = 64
/** No generated pool lava cell is above this Y. */
export const LAVA_POOL_MAX_Y = 10

const LAVA_POOL_MIN_RADIUS = 4
const LAVA_POOL_RADIUS_SPAN = 2
const ONE = 1
const SIDES = 2
const LAVA_POOL_MAX_RADIUS = LAVA_POOL_MIN_RADIUS + LAVA_POOL_RADIUS_SPAN - ONE
const LAVA_POOL_CELL_INSET = LAVA_POOL_MAX_RADIUS + ONE
const LAVA_POOL_TOP_MIN_Y = 7
const LAVA_POOL_TOP_SPAN = LAVA_POOL_MAX_Y - LAVA_POOL_TOP_MIN_Y + ONE
const LAVA_POOL_DEPTH_MIN = 2
const LAVA_POOL_DEPTH_SPAN = 2
const AXIS_STEP = ONE
const SHELL_STEP = ONE
const SHAPE_DEPTH_STEP = ONE
const NO_OFFSET = 0

const ORE_ID_SET: ReadonlySet<number> = new Set(ORE_IDS)
// Gravel is ordinary solid overworld terrain produced before this pass.
// It becomes lava in a pool cell exactly as stone does.
// Ores stay out of this set; fillPoolCell preserves them by id.
const LAVA_HOST_BLOCKS: ReadonlySet<number> = new Set([
  BLOCK.AIR,
  BLOCK.GRAVEL,
  BLOCK.STONE,
  BLOCK.DEEPSLATE,
  BLOCK.WATER,
  BLOCK.LAVA,
])

type LavaPoolShape = Readonly<{
  readonly centerX: number
  readonly centerZ: number
  readonly radiusX: number
  readonly radiusZ: number
  readonly topY: number
  readonly bottomY: number
}>

type PoolContactOffset = Readonly<{
  readonly dx: number
  readonly dy: number
  readonly dz: number
}>

/**
 * Where a lava source that can flow into `(worldX, y, worldZ)` sits. Lava
 * falls into the cell below it and spreads sideways at its own level; it
 * never flows upward, so the cell above a source needs no seal.
 */
const LAVA_CONTACT_OFFSETS: ReadonlyArray<PoolContactOffset> = Object.freeze([
  { dx: NO_OFFSET, dy: AXIS_STEP, dz: NO_OFFSET },
  { dx: -AXIS_STEP, dy: NO_OFFSET, dz: NO_OFFSET },
  { dx: AXIS_STEP, dy: NO_OFFSET, dz: NO_OFFSET },
  { dx: NO_OFFSET, dy: NO_OFFSET, dz: -AXIS_STEP },
  { dx: NO_OFFSET, dy: NO_OFFSET, dz: AXIS_STEP },
])

const poolShapeForCell = (seed: NoiseSeed, cellX: number, cellZ: number): LavaPoolShape => {
  const next = mulberry32(channelSeed(seed, `overworld:lava-pool:${String(cellX)}:${String(cellZ)}`))
  const radiusX = LAVA_POOL_MIN_RADIUS + Math.floor(next() * LAVA_POOL_RADIUS_SPAN)
  const radiusZ = LAVA_POOL_MIN_RADIUS + Math.floor(next() * LAVA_POOL_RADIUS_SPAN)
  const centerSpan = LAVA_POOL_CELL_SIZE - SIDES * LAVA_POOL_CELL_INSET
  const centerX = cellX * LAVA_POOL_CELL_SIZE + LAVA_POOL_CELL_INSET + Math.floor(next() * centerSpan)
  const centerZ = cellZ * LAVA_POOL_CELL_SIZE + LAVA_POOL_CELL_INSET + Math.floor(next() * centerSpan)
  const topY = LAVA_POOL_TOP_MIN_Y + Math.floor(next() * LAVA_POOL_TOP_SPAN)
  const depth = LAVA_POOL_DEPTH_MIN + Math.floor(next() * LAVA_POOL_DEPTH_SPAN)
  return {
    bottomY: topY - depth + ONE,
    centerX,
    centerZ,
    radiusX,
    radiusZ,
    topY,
  }
}

const isPoolLavaAt = (pool: LavaPoolShape, worldX: number, y: number, worldZ: number): boolean => {
  if (y < pool.bottomY || y > pool.topY) {
    return false
  }
  const depthOffset = pool.topY - y
  const radiusX = pool.radiusX - depthOffset * SHAPE_DEPTH_STEP
  const radiusZ = pool.radiusZ - depthOffset * SHAPE_DEPTH_STEP
  const dx = worldX - pool.centerX
  const dz = worldZ - pool.centerZ
  return dx * dx * radiusZ * radiusZ + dz * dz * radiusX * radiusX <= radiusX * radiusX * radiusZ * radiusZ
}

const touchesPoolLava = (pool: LavaPoolShape, worldX: number, y: number, worldZ: number): boolean =>
  LAVA_CONTACT_OFFSETS.some(({ dx, dy, dz }) => isPoolLavaAt(pool, worldX + dx, y + dy, worldZ + dz))

const canBecomeLava = (block: number): boolean => LAVA_HOST_BLOCKS.has(block)

type PoolBounds = Readonly<{
  readonly maxWorldX: number
  readonly maxWorldZ: number
  readonly minWorldX: number
  readonly minWorldZ: number
  readonly minY: number
}>

const poolBoundsInChunk = (pool: LavaPoolShape, minBlockX: number, minBlockZ: number): PoolBounds => ({
  maxWorldX: Math.min(minBlockX + CHUNK_SIZE_XZ - ONE, pool.centerX + pool.radiusX + SHELL_STEP),
  maxWorldZ: Math.min(minBlockZ + CHUNK_SIZE_XZ - ONE, pool.centerZ + pool.radiusZ + SHELL_STEP),
  minWorldX: Math.max(minBlockX, pool.centerX - pool.radiusX - SHELL_STEP),
  minWorldZ: Math.max(minBlockZ, pool.centerZ - pool.radiusZ - SHELL_STEP),
  minY: pool.bottomY - SHELL_STEP,
})

type PoolTarget = Readonly<{
  readonly blocks: Uint16Array
  readonly minBlockX: number
  readonly minBlockZ: number
  readonly pool: LavaPoolShape
}>

const fillPoolCell = (target: PoolTarget, worldX: number, y: number, worldZ: number): void => {
  const { blocks, minBlockX, minBlockZ, pool } = target
  const index = blockIndex(worldX - minBlockX, y, worldZ - minBlockZ)
  const block = readBlock(blocks, index)
  if (isPoolLavaAt(pool, worldX, y, worldZ)) {
    if (canBecomeLava(block)) {
      blocks[index] = BLOCK.LAVA
    }
    return
  }
  if (touchesPoolLava(pool, worldX, y, worldZ) && !ORE_ID_SET.has(block)) {
    blocks[index] = BLOCK.DEEPSLATE
  }
}

const applyPoolToChunk = (
  blocks: Uint16Array,
  pool: LavaPoolShape,
  minBlockX: number,
  minBlockZ: number,
): void => {
  const { minWorldX, maxWorldX, minWorldZ, maxWorldZ, minY } = poolBoundsInChunk(pool, minBlockX, minBlockZ)
  const target: PoolTarget = { blocks, minBlockX, minBlockZ, pool }
  for (let worldX = minWorldX; worldX <= maxWorldX; worldX += AXIS_STEP) {
    for (let worldZ = minWorldZ; worldZ <= maxWorldZ; worldZ += AXIS_STEP) {
      for (let y = minY; y <= pool.topY; y += AXIS_STEP) {
        fillPoolCell(target, worldX, y, worldZ)
      }
    }
  }
}

/**
 * Carve the underground lava pools that fall inside one chunk.
 *
 * Call after caving and ore placement and before natural structures. Every
 * cell is derived from `(seed, world cell)` only, so generation order cannot
 * change a pool or its seal across a chunk boundary.
 */
export const placeLavaPools = (
  blocks: Uint16Array,
  seed: NoiseSeed,
  coord: ChunkCoord,
): void => {
  const minBlockX = coord.cx * CHUNK_SIZE_XZ
  const minBlockZ = coord.cz * CHUNK_SIZE_XZ
  const firstCellX = Math.floor(minBlockX / LAVA_POOL_CELL_SIZE)
  const lastCellX = Math.floor((minBlockX + CHUNK_SIZE_XZ - ONE) / LAVA_POOL_CELL_SIZE)
  const firstCellZ = Math.floor(minBlockZ / LAVA_POOL_CELL_SIZE)
  const lastCellZ = Math.floor((minBlockZ + CHUNK_SIZE_XZ - ONE) / LAVA_POOL_CELL_SIZE)
  for (let cellX = firstCellX; cellX <= lastCellX; cellX += AXIS_STEP) {
    for (let cellZ = firstCellZ; cellZ <= lastCellZ; cellZ += AXIS_STEP) {
      applyPoolToChunk(blocks, poolShapeForCell(seed, cellX, cellZ), minBlockX, minBlockZ)
    }
  }
}
