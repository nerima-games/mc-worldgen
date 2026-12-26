/**
 * golden-fixture.ts — the seed-fixed golden matrix, and the digest taken over it.
 *
 * docs/testing.md §3 (完了条件 3) asks for "シード固定ゴールデンハッシュがコミット
 * されている", and spells out three implementation rules that shape this file:
 *
 *   - the hash is written BY GENERATING CODE, never by hand;
 *   - updating it must be a deliberate act, never something `vitest -u` does
 *     quietly;
 *   - a changed hash means "the terrain changed" and is a review item.
 *
 * The second rule is why nothing here uses `toMatchSnapshot` or
 * `toMatchInlineSnapshot`. mc-noise pins its frozen contract with
 * `toMatchInlineSnapshot` (test/public-api.test.ts:60), which is fine there
 * because those are nine scalars a reviewer reads directly — but a snapshot is
 * exactly the artefact `-u` rewrites without comment, and a 64-character digest
 * is not something a reviewer can sanity-check by eye. So the digests live in a
 * committed JSON file, the test compares them with `toBe`, and the only way to
 * move them is `pnpm goldens:update`.
 *
 * ---------------------------------------------------------------------------
 * A golden agrees with whatever produced it — including a bug
 * ---------------------------------------------------------------------------
 *
 * This is not hypothetical in this organisation. mc-noise's `buildPermutation`
 * had its name pinned by the public-API lock and its OUTPUT pinned by goldens,
 * and neither could see that the table might not be a bijection: the goldens
 * are whatever the table produces, so a duplicated gradient index reproduced
 * perfectly (mc-noise/test/permutation.test.ts:5-26). The first moment anyone
 * could have SEEN it was the day the goldens were regenerated, by which point
 * the regeneration had blessed it.
 *
 * The conclusion drawn there applies unchanged here: a digest is a drift
 * detector and nothing else. It is worth having because it is nearly free and
 * because property tests structurally cannot see a version-to-version drift
 * that keeps every property true. It is worth NOTHING as a statement that the
 * terrain is correct. So two things sit alongside every digest in this file:
 *
 *   1. a readable SUMMARY — block histogram, biome histogram, water surface,
 *      terrain top — so that a diff of `chunk-goldens.json` says "OCEAN 256 ->
 *      31, water 1166 -> 0" instead of saying that 64 hex characters changed;
 *
 *   2. INDEPENDENT INVARIANTS, asserted by `test/chunk-golden.test.ts` against
 *      freshly generated chunks and never against this file. Those are what
 *      make a blessed-bug regeneration fail. They are listed one by one in that
 *      file, each naming the digest field it backs.
 *
 * ---------------------------------------------------------------------------
 * Legacy sample coordinates
 * ---------------------------------------------------------------------------
 *
 * The first thirteen coordinates came from the previous coarse-biome matrix.
 * That selection no longer describes generated columns after the 3D density
 * change.
 *
 * Actual coarse-biome reachability is checked across a fixed multi-seed grid
 * in test/biome-distribution.test.ts. The goldens pin blocks and concrete
 * kernel IDs at the retained coordinates.
 *
 * The fourteenth entry repeats one coordinate with decorate=false to pin the
 * undecorated generation path separately.
 *
 * The final two entries exercise the water-floor guard and ravine features.
 */
import { createHash } from 'node:crypto'
import { Option, Result } from 'effect'
import { blockIdOf } from '@nerima-games/mc-kernel/domain/block-registry'
import { NoiseSeed, type NoiseSeed as NoiseSeedValue } from '@nerima-games/mc-noise'
import path from 'node:path'
import { KERNEL_BIOMES, BLOCK, type ChunkBiomeType } from '../src/domain/biome'
import { CAVE_CEILING_Y, CAVE_FLOOR_Y } from '../src/domain/carver'
import { columnIndex, readBlock, type Chunk } from '../src/domain/chunk'
import { chunkAxis, localAxis } from '../src/domain/coordinate-compatibility'
import { packBlocksV2 } from '../src/domain/chunk-format'
import { blockIndex, CHUNK_HEIGHT, CHUNK_SIZE_XZ, SEA_LEVEL } from '../src/domain/constants'
import { DEEPSLATE_ORE_BLOCK, ORE_BLOCK } from '../src/domain/ore'
import { generateChunkAt } from '../src/domain/terrain'
import { PLANT } from '../src/domain/vegetation'

/**
 * The seed every golden is taken at.
 *
 * The same literal as `apps/preview-terrain/options.ts` and
 * `scripts/bench-terrain.ts`, so that a digest which moves can be looked at
 * with `pnpm preview --seed 20260726` without translating coordinates between
 * two different worlds.
 */
export const GOLDEN_SEED: NoiseSeedValue = Result.getOrThrow(NoiseSeed.result(20260726))

export type GoldenSpec = {
  readonly cx: number
  readonly cz: number
  /** False generates without the vegetation pass. Only the fourteenth row sets it. */
  readonly decorate: boolean
}

/**
 * Fixed coordinates keep the golden matrix stable while terrain changes.
 * Biome category coverage is measured independently by
 * test/biome-distribution.test.ts.
 */
export const GOLDEN_SPECS: ReadonlyArray<GoldenSpec> = [
  { cx: 5, cz: 7, decorate: true },
  { cx: 3, cz: 5, decorate: true },
  { cx: 11, cz: 3, decorate: true },
  { cx: 11, cz: -1, decorate: true },
  { cx: 5, cz: -6, decorate: true },
  { cx: -8, cz: 8, decorate: true },
  { cx: -9, cz: 0, decorate: true },
  { cx: 0, cz: 0, decorate: true },
  { cx: 4, cz: -16, decorate: true },
  { cx: -4, cz: -1, decorate: true },
  { cx: -28, cz: -52, decorate: true },
  { cx: -10, cz: 8, decorate: true },
  { cx: -14, cz: -1, decorate: true },
  { cx: -8, cz: 8, decorate: false },
  {
    cx: 4,
    cz: 9,
    decorate: true,
    // The water-floor guard changes generated blocks at this fixed coordinate.
  },
  {
    cx: 21,
    cz: 12,
    decorate: true,
    // Dedicated ravine fixture: the feature must change its committed digest.
  },
]

/**
 * Block id -> the name this repository generates it under. Every id, so a zero
 * is visible.
 *
 * THE ORE AND PLANT TABLES ARE HERE AND NOT IN `BLOCK`, and the summary is the
 * place that difference shows. `domain/ore.ts` and `domain/vegetation.ts` hold
 * their own id tables rather than extending `domain/biome.ts`'s `BLOCK`, because
 * `BLOCK` is re-exported by `index.ts` and therefore sits in `api-lock.md`,
 * whose four-week clock is plan.md §6 Step 3's gate on publishing.
 *
 * The cost of that choice is paid right here: three tables have to be joined by
 * hand, and an id added to one of them and not to this list would be counted as
 * `UNKNOWN_<n>` in every golden summary. `summarise` below does exactly that
 * rather than dropping it, and `test/chunk-golden.test.ts` I-1 fails on it
 * separately, so the failure mode is a loud diff rather than a silent one.
 */
export const NEW_TREE_BLOCK_NAMES = [
  'spruce_log', 'spruce_leaves', 'jungle_log', 'jungle_leaves', 'acacia_log', 'acacia_leaves',
] as const
export const NEW_TREE_IDS: ReadonlyArray<number> = NEW_TREE_BLOCK_NAMES.map((name) => Option.getOrThrow(blockIdOf(name)))
export const TREE_LOG_IDS: ReadonlySet<number> = new Set([BLOCK.LOG, ...NEW_TREE_BLOCK_NAMES.filter((name) => name.endsWith('_log')).map((name) => Option.getOrThrow(blockIdOf(name)))])

export const BLOCK_NAMES: ReadonlyArray<readonly [string, number]> = [
  ...Object.entries(BLOCK),
  ...NEW_TREE_BLOCK_NAMES.map((name) => [name.toUpperCase(), Option.getOrThrow(blockIdOf(name))] as const),
  ...Object.entries(ORE_BLOCK).map(([name, id]) => [`${name}_ORE`, id] as const),
  ...Object.entries(DEEPSLATE_ORE_BLOCK).map(([name, id]) => [`DEEPSLATE_${name}_ORE`, id] as const),
  ...Object.entries(PLANT),
].map(([name, id]) => [name, id] as const)

export type GoldenSummary = {
  /** Every id in `BLOCK_NAMES` — terrain, ore and plant — including the zeroes, which is how the unreachable `GRAVEL` of docs/design-notes.md DN-11 was found. */
  readonly blockCounts: Readonly<Record<string, number>>
  /** Every concrete kernel biome id, including the zeroes. */
  readonly biomeCounts: Readonly<Record<string, number>>
  /** Y of the topmost water block, min and max over water columns. Null when the chunk is dry. */
  readonly waterSurfaceY: { readonly min: number; readonly max: number } | null
  /**
   * Y of the topmost non-AIR block, min and max over all 256 columns. Water
   * counts, which is why this is not called `topSolidY`: over an ocean chunk it
   * reports the water surface, and reporting the sea bed instead would make the
   * ocean rows silently disagree with `waterSurfaceY` for no reason.
   */
  readonly topBlockY: { readonly min: number; readonly max: number }
  /**
   * AIR inside the carver's band, `CAVE_FLOOR_Y..CAVE_CEILING_Y`.
   *
   * Broken out of `blockCounts.AIR` because otherwise it is not in the diff at
   * all: this band is at most 53/256 of a column and the sky above the terrain
   * dominates the AIR total, so a carver that stopped carving entirely would
   * move `AIR` by a few percent and be indistinguishable from a shaper nudge.
   * docs/testing.md §7 records the reverse direction of the same coupling — the
   * F-1 shaper fix made the carver 34% more expensive.
   */
  readonly caveBandAir: number
  /**
   * Columns whose topmost non-AIR block is below `SEA_LEVEL`. The ravine count.
   *
   * Broken out for the reason `caveBandAir` gives, and the coupling here is
   * worse: a ravine floor lands between y=35 and y=64, which is largely INSIDE
   * `CAVE_FLOOR_Y..CAVE_CEILING_Y`, so without this field a ravine pass that
   * stopped carving would move `caveBandAir` and be indistinguishable from a
   * change to `carveCaves`.
   *
   * It is an exact signature rather than a proxy, and the argument is short
   * enough to check: `domain/terrain.ts` fills water from `surfaceY + 1` to
   * `seaLevel`, so any column with `surfaceY < SEA_LEVEL` has water or ice —
   * which is non-AIR — at `SEA_LEVEL`. A dry column therefore has its top at
   * `SEA_LEVEL` or above, and `carveCaves` cannot lower it because
   * `CAVE_CEILING_Y` is 58. Only a ravine can put the top of a column below
   * sea level. It reads 0 on the non-ravine samples and a positive value on
   * the dedicated ravine sample.
   *
   * It UNDERCOUNTS, deliberately and by a knowable amount: a shallow cut on
   * high ground can leave the floor above sea level, so this is the number of
   * columns cut BELOW SEA LEVEL and not the number of ravine-band columns. A
   * drift detector does not need to be a census.
   */
  readonly ravineCutColumns: number
}

export type GoldenEntry = {
  readonly cx: number
  readonly cz: number
  readonly decorate: boolean
  /**
   * SHA-256 over the 131,072-byte block buffer: `CHUNK_VOLUME` elements at
   * `BYTES_PER_ELEMENT` (kernel's) bytes each, little-endian — `packBlocksV2`,
   * not the `Uint16Array`'s own memory, which is host-endian and therefore
   * not a fact about the chunk.
   */
  readonly blocksSha256: string
  /** SHA-256 over the 256 biome names, newline-joined in column-index order. */
  readonly biomesSha256: string
  readonly summary: GoldenSummary
}

export type GoldenFile = {
  readonly generatedBy: string
  readonly seed: number
  readonly entries: ReadonlyArray<GoldenEntry>
}

export const GOLDEN_FILE_PATH: string = path.join('test', 'golden', 'chunk-goldens.json')

const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')

/**
 * The stored biome digest is taken over concrete kernel id names, not over
 * indices into the registry. Names make the digest track the values callers
 * observe, and a rename changes the digest.
 */
const biomesDigest = (biomes: ReadonlyArray<ChunkBiomeType>): string => sha256(biomes.join('\n'))

export const summarise = (chunk: Chunk): GoldenSummary => {
  const blockCounts: Record<string, number> = {}
  for (const [name] of BLOCK_NAMES) {
    blockCounts[name] = 0
  }
  const biomeCounts: Record<string, number> = {}
  for (const biome of KERNEL_BIOMES) {
    biomeCounts[biome] = 0
  }

  const idToName = new Map<number, string>(BLOCK_NAMES.map(([name, id]) => [id, name]))

  let waterMin = Number.POSITIVE_INFINITY
  let waterMax = Number.NEGATIVE_INFINITY
  let waterColumns = 0
  let topMin = Number.POSITIVE_INFINITY
  let topMax = Number.NEGATIVE_INFINITY
  let caveBandAir = 0
  let ravineCutColumns = 0

  for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
    for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
      const biome = chunk.biomes[columnIndex(localAxis(lx), localAxis(lz))]
      if (biome !== undefined) {
        biomeCounts[biome] = (biomeCounts[biome] ?? 0) + 1
      }

      let columnWaterTop = -1
      let columnTop = -1

      for (let y = 0; y < CHUNK_HEIGHT; y += 1) {
        const id = readBlock(chunk.blocks, blockIndex(lx, y, lz))
        // An unknown id is counted under its number so that the summary still
        // adds up to 65,536 and the discrepancy is visible in the diff rather
        // than swallowed. `test/chunk-golden.test.ts` fails on it separately.
        const name = idToName.get(id) ?? `UNKNOWN_${String(id)}`
        blockCounts[name] = (blockCounts[name] ?? 0) + 1

        if (id === BLOCK.WATER) {
          columnWaterTop = y
        }
        if (id === BLOCK.AIR) {
          if (y >= CAVE_FLOOR_Y && y <= CAVE_CEILING_Y) {
            caveBandAir += 1
          }
        } else {
          columnTop = y
        }
      }

      if (columnWaterTop >= 0) {
        waterColumns += 1
        waterMin = Math.min(waterMin, columnWaterTop)
        waterMax = Math.max(waterMax, columnWaterTop)
      }
      topMin = Math.min(topMin, columnTop)
      topMax = Math.max(topMax, columnTop)
      if (columnTop >= 0 && columnTop < SEA_LEVEL) {
        ravineCutColumns += 1
      }
    }
  }

  return {
    blockCounts,
    biomeCounts,
    waterSurfaceY: waterColumns === 0 ? null : { min: waterMin, max: waterMax },
    topBlockY: { min: topMin, max: topMax },
    caveBandAir,
    ravineCutColumns,
  }
}

export const generateGoldenChunk = (spec: GoldenSpec): Chunk =>
  Result.getOrThrow(generateChunkAt(GOLDEN_SEED, chunkAxis(spec.cx), chunkAxis(spec.cz), { decorate: spec.decorate }))

export const goldenEntry = (spec: GoldenSpec): GoldenEntry => {
  const chunk = generateGoldenChunk(spec)
  return {
    cx: spec.cx,
    cz: spec.cz,
    decorate: spec.decorate,
    blocksSha256: sha256(packBlocksV2(chunk.blocks)),
    biomesSha256: biomesDigest(chunk.biomes),
    summary: summarise(chunk),
  }
}

export const buildGoldenFile = (): GoldenFile => ({
  generatedBy: 'pnpm goldens:update — do NOT edit by hand (scripts/update-goldens.ts)',
  seed: GOLDEN_SEED,
  entries: GOLDEN_SPECS.map(goldenEntry),
})

/** Two-space JSON with a trailing newline, so the committed file diffs line by line. */
export const renderGoldenFile = (file: GoldenFile): string => `${JSON.stringify(file, null, 2)}\n`
