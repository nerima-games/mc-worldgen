/**
 * Underground gravel blobs.
 *
 * Java Edition generates gravel with an ore feature. The configured feature
 * `minecraft:ore_gravel` has size 33 and replaces the `base_stone_overworld`
 * tag; the placed feature runs 14 attempts per chunk at a uniform height over
 * the full Overworld range, in every biome, with no air-exposure discard.
 * Those are the vanilla values, not a tuning knob for a playthrough.
 *
 * This chunk format stores Y=0..255. As with the other ore features here, the
 * vanilla height range is sampled whole and an out-of-buffer sample is skipped
 * instead of being redistributed. Only stone and deepslate are hosts: air,
 * cave air, water, dirt, sand, bedrock and ore ids are never replaced.
 */
import type { BlockId, ChunkCoord } from '@nerima-games/mc-kernel'
import { CHUNK_SIZE_XZ, DEEPSLATE_CEILING, blockIndex } from './constants.js'
import { type NoiseSeed, mulberry32 } from '@nerima-games/mc-noise'
import {
  ORE_MAX_Y,
  ORE_MIN_Y_FLOOR,
  type OreHeightConfig,
  growVein,
  oreFeatureStreamSeed,
  sampleOreY,
} from './ore.js'
import { BLOCK } from './biome.js'
import { readBlock } from './chunk.js'

/** Vanilla `minecraft:ore_gravel` configured-feature size. */
export const GRAVEL_BLOB_SIZE = 33
/** Vanilla `minecraft:ore_gravel` placed-feature count. */
export const GRAVEL_ATTEMPTS_PER_CHUNK = 14
/** Vanilla height provider minimum (inclusive). */
export const GRAVEL_MIN_Y = -64
/** Vanilla height provider maximum (inclusive). */
export const GRAVEL_MAX_Y = 320
/** Vanilla height provider distribution. */
export const GRAVEL_DISTRIBUTION = 'uniform'
/** The stored blocks `base_stone_overworld` maps to in this repository. */
export const GRAVEL_HOST_BLOCKS: ReadonlyArray<BlockId> = [BLOCK.STONE, BLOCK.DEEPSLATE]

const GRAVEL_FEATURE_NAME = 'gravel'
const GRAVEL_ATTEMPT_START = 0
const GRAVEL_ATTEMPT_STEP = 1
const GRAVEL_HEIGHT: OreHeightConfig = { distribution: GRAVEL_DISTRIBUTION }

const gravelHostAt = (y: number): BlockId => {
  if (y < DEEPSLATE_CEILING) {
    return BLOCK.DEEPSLATE
  }
  return BLOCK.STONE
}

/** Draw one seed Y from the vanilla range, before the stored-height clip. */
export const sampleGravelY = (next: () => number): number =>
  sampleOreY(GRAVEL_HEIGHT, GRAVEL_MIN_Y, GRAVEL_MAX_Y, next)

/** Place one gravel-blob attempt with a supplied random stream. */
export const placeGravelAttempt = (blocks: Uint16Array, next: () => number): void => {
  const seedX = Math.floor(next() * CHUNK_SIZE_XZ)
  const seedY = sampleGravelY(next)
  const seedZ = Math.floor(next() * CHUNK_SIZE_XZ)
  if (seedY < ORE_MIN_Y_FLOOR || seedY > ORE_MAX_Y) {
    return
  }
  const host = gravelHostAt(seedY)
  if (readBlock(blocks, blockIndex(seedX, seedY, seedZ)) !== host) {
    return
  }
  growVein({
    blocks,
    host,
    next,
    ore: BLOCK.GRAVEL,
    resolveTargetAtY: (y) => ({ host: gravelHostAt(y), ore: BLOCK.GRAVEL }),
    seedX,
    seedY,
    seedZ,
    targetSize: GRAVEL_BLOB_SIZE,
    yMax: ORE_MAX_Y,
    yMin: ORE_MIN_Y_FLOOR,
  })
}

/** Place all vanilla gravel-blob attempts for one chunk, in place. */
export const placeGravelBlobs = (blocks: Uint16Array, seed: NoiseSeed, coord: ChunkCoord): void => {
  const next = mulberry32(
    oreFeatureStreamSeed(seed, GRAVEL_FEATURE_NAME, coord.cx * CHUNK_SIZE_XZ, coord.cz * CHUNK_SIZE_XZ),
  )
  for (let attempt = GRAVEL_ATTEMPT_START; attempt < GRAVEL_ATTEMPTS_PER_CHUNK; attempt += GRAVEL_ATTEMPT_STEP) {
    placeGravelAttempt(blocks, next)
  }
}
