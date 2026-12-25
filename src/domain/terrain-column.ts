/**
 * Pure climate, biome, and terrain-column resolution.
 *
 * Chunk generation consumes this result, while callers that need one world
 * column can use the same coordinate-absolute resolver directly.
 */
import type { BiomeType, KernelBiomeType } from './biome.js'
import {
  CONTINENTALNESS_RIVER_MAX,
  CONTINENTALNESS_RIVER_MIN,
  RIVER_CENTER,
  RIVER_HALF_WIDTH,
  RIVER_NOISE_SCALE,
  RIVER_WORLD_OFFSET,
} from './biome-classifier.config.js'
import {
  type ClimateSample,
  classifyBiomeFromClimate,
  peaksAndValleysFromWeirdness,
  refineKnownBiomeCategoryForKernel,
} from './biome-classifier.js'
import { DEFAULT_TERRAIN_LEVELS, type TerrainLevels } from './constants.js'
import {
  LAKE_NOISE_SCALE,
  LAKE_WORLD_OFFSET,
  RIVER_BANK_CONTINENTALNESS_WIDTH,
  RIVER_BANK_NOISE_WIDTH,
  RIVER_WATER_LEVEL,
} from './lake-config.js'
import { Option, Result } from 'effect'
import { type ResolvedSurfaceMaterial, resolveSurfaceMaterial } from './surface-resolver.js'
import { blockAxis, blockAxisFromKnownSafeInteger } from './coordinate-compatibility.js'
import { channelSeedValue, fbm2D, valueNoise2D } from './noise-compatibility.js'
import { computeLakeBasinY, determineWaterLevelValue, isLakeShoreColumnForGeneration, resolveSurfaceYFromBasin } from './lake-generator.js'
import { continentalnessAt, surfaceHeightFromContinentalness, surfaceHeightValueFromContinentalness } from './density-function.js'
import type { NoiseSeed } from '@nerima-games/mc-noise'

type BlockAxis = import('@nerima-games/mc-kernel/domain/coordinates').BlockAxis

/** Shared "one" numerator for every `frequency: 1 / wavelength` noise call. */
const NOISE_FREQUENCY_UNIT = 1
/** Temperature noise wavelength, in blocks. */
const TEMPERATURE_WAVELENGTH_BLOCKS = 320
/** Humidity noise wavelength, in blocks. */
const HUMIDITY_WAVELENGTH_BLOCKS = 280
/** Erosion noise wavelength, in blocks. */
const EROSION_WAVELENGTH_BLOCKS = 220
/** Weirdness noise wavelength, in blocks. */
const WEIRDNESS_WAVELENGTH_BLOCKS = 160
/** The river field's coordinates are pre-scaled, so this call samples at unit frequency. */
const RIVER_NOISE_UNIT_FREQUENCY = 1
/** Scale factor of the `[0, 1] -> [-1, 1]` remap. */
const BIPOLAR_SCALE = 2
/** Offset of the `[0, 1] -> [-1, 1]` remap. */
const BIPOLAR_OFFSET = 1
/** Unit frequency for the lake field after its world-space coordinates are scaled. */
const LAKE_NOISE_UNIT_FREQUENCY = 1
/** Bank distance at the edge of the river itself. */
const RIVER_BANK_INNER_EDGE = 0
/** Bank distance at which the terrain is no longer lowered. */
const RIVER_BANK_OUTER_EDGE = 1
/** How far the lowest bank block sits above the river's water. */
const RIVER_BANK_FREEBOARD = 1

/** Remaps a `[0, 1]` sample to `[-1, 1]`. */
const toBipolar = (unitValue: number): number => unitValue * BIPOLAR_SCALE - BIPOLAR_OFFSET

const climateAtWithContinentalness = (
  seed: NoiseSeed,
  wx: number,
  wz: number,
  continentalness: number = toBipolar(continentalnessAt(seed, wx, wz)),
): ClimateSample => {
  const temperature = fbm2D(channelSeedValue(seed, 'temperature'), wx, wz, {
    frequency: NOISE_FREQUENCY_UNIT / TEMPERATURE_WAVELENGTH_BLOCKS,
    octaves: 2,
    persistence: 0.5,
  })
  const humidity = fbm2D(channelSeedValue(seed, 'humidity'), wx, wz, {
    frequency: NOISE_FREQUENCY_UNIT / HUMIDITY_WAVELENGTH_BLOCKS,
    octaves: 2,
    persistence: 0.5,
  })
  const erosion = toBipolar(
    valueNoise2D(channelSeedValue(seed, 'erosion'), wx, wz, NOISE_FREQUENCY_UNIT / EROSION_WAVELENGTH_BLOCKS),
  )
  const weirdness = toBipolar(
    valueNoise2D(channelSeedValue(seed, 'weirdness'), wx, wz, NOISE_FREQUENCY_UNIT / WEIRDNESS_WAVELENGTH_BLOCKS),
  )
  const riverNoise = valueNoise2D(
    channelSeedValue(seed, 'river'),
    wx * RIVER_NOISE_SCALE + RIVER_WORLD_OFFSET,
    wz * RIVER_NOISE_SCALE + RIVER_WORLD_OFFSET,
    RIVER_NOISE_UNIT_FREQUENCY,
  )

  return {
    continentalness,
    erosion,
    humidity,
    pv: peaksAndValleysFromWeirdness(weirdness),
    riverNoise,
    temperature,
  }
}

export const climateAt = (seed: NoiseSeed, wx: BlockAxis, wz: BlockAxis): ClimateSample =>
  climateAtWithContinentalness(seed, wx, wz)

/** How far below sea level a column must sit before the OCEAN override applies. */
const OCEAN_BELOW_SEA_LEVEL_MARGIN = 2
/** How far above sea level a column may sit and still take the BEACH override. */
const BEACH_ABOVE_SEA_LEVEL_MARGIN = 1

type BiomeQuery = {
  readonly seed: NoiseSeed
  readonly wx: number
  readonly wz: number
  readonly surfaceY: number
  readonly levels: TerrainLevels
  readonly continentalness: number
}

/**
 * Biome for a column, after the submerged and shoreline overrides.
 *
 * The overrides run after climate classification, not instead of it: a desert
 * that happens to dip below sea level is an ocean there, whatever its climate
 * says.
 */
const biomeForWithClimate = (query: BiomeQuery, climate: ClimateSample): BiomeType => {
  const { surfaceY, levels } = query

  if (surfaceY < levels.seaLevel - OCEAN_BELOW_SEA_LEVEL_MARGIN) {
    return 'OCEAN'
  }
  if (surfaceY <= levels.seaLevel + BEACH_ABOVE_SEA_LEVEL_MARGIN) {
    return 'BEACH'
  }
  return classifyBiomeFromClimate(climate)
}

const biomeForWithContinentalness = (query: BiomeQuery): BiomeType =>
  biomeForWithClimate(
    query,
    climateAtWithContinentalness(query.seed, query.wx, query.wz, toBipolar(query.continentalness)),
  )

export type SurfaceBiome = Readonly<{
  readonly biome: BiomeType
  readonly surfaceY: BlockAxis
}>

/** Resolve the raw surface and its biome while sharing one continentalness sample. */
export const surfaceBiomeAt = (
  seed: NoiseSeed,
  wx: BlockAxis,
  wz: BlockAxis,
  levels: TerrainLevels,
): SurfaceBiome => {
  const continentalness = continentalnessAt(seed, wx, wz)
  const surfaceY = surfaceHeightFromContinentalness(continentalness)
  return {
    biome: biomeForWithContinentalness({ continentalness, levels, seed, surfaceY, wx, wz }),
    surfaceY,
  }
}

/** Resolve a public biome query using the fixed five-argument API. */
export const biomeFor = (
  seed: NoiseSeed,
  wx: BlockAxis,
  wz: BlockAxis,
  surfaceY: BlockAxis,
  levels: TerrainLevels,
): BiomeType =>
  biomeForWithContinentalness({ continentalness: continentalnessAt(seed, wx, wz), levels, seed, surfaceY, wx, wz })

export type TerrainColumn = Readonly<{
  readonly biome: BiomeType
  readonly initialSurfaceY: BlockAxis
  readonly lakeBasinY: Option.Option<BlockAxis>
  readonly surface: ResolvedSurfaceMaterial
  readonly surfaceY: BlockAxis
  readonly temperature: number
  readonly waterLevel: BlockAxis | null
}>

export type TerrainColumnForGeneration = Readonly<{
  readonly biome: BiomeType
  readonly kernelBiome: KernelBiomeType
  readonly initialSurfaceY: number
  readonly lakeBasinY: number | null
  readonly surface: ResolvedSurfaceMaterial
  readonly surfaceY: number
  readonly temperature: number
  readonly waterLevel: number | null
}>

type GenerationBiomeData = Readonly<{
  readonly biome: BiomeType
  readonly climate: ClimateSample
  readonly kernelBiome: KernelBiomeType
}>

const lakeNoiseAt = (seed: NoiseSeed, wx: number, wz: number): number =>
  valueNoise2D(
    channelSeedValue(seed, 'lake'),
    wx * LAKE_NOISE_SCALE + LAKE_WORLD_OFFSET,
    wz * LAKE_NOISE_SCALE + LAKE_WORLD_OFFSET,
    LAKE_NOISE_UNIT_FREQUENCY,
  )

const resolveGenerationBiomes = (
  seed: NoiseSeed,
  wx: BlockAxis,
  wz: BlockAxis,
  levels: TerrainLevels,
  initialSurfaceY: BlockAxis,
): GenerationBiomeData => {
  const climate = climateAt(seed, wx, wz)
  let biome = classifyBiomeFromClimate(climate)
  if (initialSurfaceY < levels.seaLevel - OCEAN_BELOW_SEA_LEVEL_MARGIN) {
    biome = 'OCEAN'
  } else if (initialSurfaceY <= levels.seaLevel + BEACH_ABOVE_SEA_LEVEL_MARGIN) {
    biome = 'BEACH'
  }
  const kernelBiome = refineKnownBiomeCategoryForKernel(biome, climate, initialSurfaceY)
  return { biome, climate, kernelBiome }
}

type TerrainSurfaceValues = Readonly<{
  readonly lakeBasinY: number | null
  readonly surface: ResolvedSurfaceMaterial
  readonly surfaceY: number
  readonly waterLevel: number | null
}>

type TerrainSurfaceQuery = Readonly<{
  readonly seed: NoiseSeed
  readonly wx: number
  readonly wz: number
  readonly levels: TerrainLevels
  readonly biome: BiomeType
  readonly climate: ClimateSample
  readonly initialSurfaceY: number
}>

/** 0 where the climate forms a river, rising to 1 where its banks meet the surrounding terrain. */
const riverBankDistance = ({ continentalness, riverNoise }: ClimateSample): number =>
  Math.min(
    RIVER_BANK_OUTER_EDGE,
    Math.max(
      RIVER_BANK_INNER_EDGE,
      (Math.abs(riverNoise - RIVER_CENTER) - RIVER_HALF_WIDTH) / RIVER_BANK_NOISE_WIDTH,
      (CONTINENTALNESS_RIVER_MIN - continentalness) / RIVER_BANK_CONTINENTALNESS_WIDTH,
      (continentalness - CONTINENTALNESS_RIVER_MAX) / RIVER_BANK_CONTINENTALNESS_WIDTH,
    ),
  )

/**
 * Lowers the terrain beside a river so its banks slope to the water.
 *
 * The result never drops below the first dry block above the river or below
 * sea level. A lake basin is cut from the lowered height afterwards, so it can
 * still put a bank under water. The river's own columns keep their height here,
 * because the river bed is cut from it.
 */
const riverBankSurfaceY = ({ biome, climate, initialSurfaceY, levels }: TerrainSurfaceQuery): number => {
  const waterlineY = Math.max(RIVER_WATER_LEVEL + RIVER_BANK_FREEBOARD, levels.seaLevel)
  if (biome === 'RIVER' || initialSurfaceY <= waterlineY) {
    return initialSurfaceY
  }
  const distance = riverBankDistance(climate)
  return Math.round(waterlineY + (initialSurfaceY - waterlineY) * distance * distance)
}

/** Shared by public column queries and chunk generation, which pass different initial heights. */
const resolveTerrainSurfaceValues = (query: TerrainSurfaceQuery): TerrainSurfaceValues => {
  const { seed, wx, wz, levels, biome } = query
  const groundY = riverBankSurfaceY(query)
  const lakeNoiseValue = lakeNoiseAt(seed, wx, wz)
  const lakeBasinY = computeLakeBasinY(biome, lakeNoiseValue, groundY, levels)
  const surfaceY = resolveSurfaceYFromBasin(biome, groundY, lakeBasinY)
  const waterLevel = determineWaterLevelValue(biome, surfaceY, lakeBasinY, levels)
  const surface = resolveSurfaceMaterial(biome, surfaceY, waterLevel ?? levels.seaLevel, {
    hasLakeBasin: lakeBasinY !== null,
    isShore: isLakeShoreColumnForGeneration(lakeBasinY, lakeNoiseValue, surfaceY, levels),
  })
  return { lakeBasinY, surface, surfaceY, waterLevel }
}

export const resolveTerrainColumnForGenerationValue = (
  seed: NoiseSeed,
  wx: BlockAxis,
  wz: BlockAxis,
  levels: TerrainLevels,
  initialSurfaceY: BlockAxis,
): TerrainColumnForGeneration => {
  const { biome, climate, kernelBiome } = resolveGenerationBiomes(seed, wx, wz, levels, initialSurfaceY)
  return {
    ...resolveTerrainSurfaceValues({ biome, climate, initialSurfaceY, levels, seed, wx, wz }),
    biome,
    initialSurfaceY,
    kernelBiome,
    temperature: climate.temperature,
  }
}

export const resolveTerrainColumnForGeneration = (
  seed: NoiseSeed,
  wx: BlockAxis,
  wz: BlockAxis,
  levels: TerrainLevels,
  initialSurfaceY: BlockAxis,
): Result.Result<TerrainColumnForGeneration, never> =>
  Result.succeed(resolveTerrainColumnForGenerationValue(seed, wx, wz, levels, initialSurfaceY))

type TerrainColumnValues = Readonly<{
  readonly biome: BiomeType
  readonly initialSurfaceY: number
  readonly lakeBasinY: number | null
  readonly surface: ResolvedSurfaceMaterial
  readonly surfaceY: number
  readonly temperature: number
  readonly waterLevel: number | null
}>

const resolveTerrainColumnValues = (seed: NoiseSeed, wx: number, wz: number, levels: TerrainLevels): TerrainColumnValues => {
  const continentalness = continentalnessAt(seed, wx, wz)
  const initialSurfaceY = surfaceHeightValueFromContinentalness(continentalness)
  const climate = climateAtWithContinentalness(seed, wx, wz, toBipolar(continentalness))
  const biome = biomeForWithClimate({ continentalness, levels, seed, surfaceY: initialSurfaceY, wx, wz }, climate)
  const surfaceValues = resolveTerrainSurfaceValues({ biome, climate, initialSurfaceY, levels, seed, wx, wz })
  return {
    biome,
    initialSurfaceY,
    lakeBasinY: surfaceValues.lakeBasinY,
    surface: surfaceValues.surface,
    surfaceY: surfaceValues.surfaceY,
    temperature: climate.temperature,
    waterLevel: surfaceValues.waterLevel,
  }
}

const blockAxisOrNull = (value: number | null): BlockAxis | null => {
  if (value === null) {
    return null
  }
  return blockAxisFromKnownSafeInteger(value)
}

export const resolveTerrainColumn = (seed: NoiseSeed, wx: number, wz: number, levels: TerrainLevels): TerrainColumn => {
  const column = resolveTerrainColumnValues(seed, wx, wz, levels)
  const columnWithBlockAxes = {
    ...column,
    initialSurfaceY: blockAxisFromKnownSafeInteger(column.initialSurfaceY),
    surfaceY: blockAxisFromKnownSafeInteger(column.surfaceY),
    waterLevel: blockAxisOrNull(column.waterLevel),
  }
  if (column.lakeBasinY === null) {
    return {
      ...columnWithBlockAxes,
      lakeBasinY: Option.none(),
    }
  }
  return {
    ...columnWithBlockAxes,
    lakeBasinY: Option.some(blockAxisFromKnownSafeInteger(column.lakeBasinY)),
  }
}

export const terrainColumnAt = (
  seed: NoiseSeed,
  wx: BlockAxis,
  wz: BlockAxis,
  levels: TerrainLevels = DEFAULT_TERRAIN_LEVELS,
): TerrainColumn => {
  blockAxis(wx)
  blockAxis(wz)
  blockAxis(levels.seaLevel)
  blockAxis(levels.lakeLevel)
  return resolveTerrainColumn(seed, wx, wz, levels)
}
