import type { BlockAxis, ChunkAxis } from '@nerima-games/mc-kernel/domain/coordinates'
import type { BlockId, Dimension } from '@nerima-games/mc-kernel'
import type {
  OverworldTerrainResultSampler,
  OverworldTerrainSampler,
  OverworldTerrainSamplingFailure,
} from './structure-siting.js'
import type { Chunk } from './chunk.js'
import type { CompactStructureKind } from './compact-structure-data.js'
import type { InvalidNaturalStructureCoordinate } from './natural-structure-plan-builder.js'

export type NaturalStructureKind = CompactStructureKind | 'desert-pyramid' | 'desert-well' | 'igloo' | 'jungle-pyramid' | 'mineshaft' | 'ocean-monument' | 'ocean-ruin' | 'pillager-outpost' | 'shipwreck' | 'stronghold' | 'village' | 'ruined-nether-portal' | 'nether-fortress' | 'bastion-remnant' | 'end-city'

/** Structures anchored to the world spawn point instead of the region grid. */
export type SpawnAnchoredStructureKind = 'bonus-chest'

type NaturalStructureLootTable = Exclude<NaturalStructureKind, 'desert-well'> | 'end-ship'

export type NaturalStructureGrid = {
  /** Distance between candidate-region origins, in blocks. */
  readonly spacing: number
  /** Guaranteed minimum distance between candidates in adjacent regions, in blocks. */
  readonly separation: number
  /** Fraction of regions that reach terrain validation, in permille. */
  readonly spawnPermille: number
}

export type NaturalStructureRegion = { readonly x: number; readonly z: number }
export type NaturalStructurePositionDraft = { readonly x: number; readonly y: number; readonly z: number }
export type NaturalStructureBlockPlacementDraft = Omit<NaturalStructureBlockPlacement, 'x' | 'y' | 'z'> & NaturalStructurePositionDraft
export type NaturalStructurePosition = { readonly x: BlockAxis; readonly y: BlockAxis; readonly z: BlockAxis }
export type NaturalStructureBounds = {
  readonly minX: BlockAxis
  readonly maxX: BlockAxis
  readonly minY: BlockAxis
  readonly maxY: BlockAxis
  readonly minZ: BlockAxis
  readonly maxZ: BlockAxis
}
export type NaturalStructureBlockPlacement = NaturalStructurePosition & { readonly block: BlockId }

export type NaturalStructureMarker = NaturalStructurePosition & (
  | { readonly kind: 'loot-chest'; readonly lootTable: NaturalStructureLootTable }
  | { readonly kind: 'entity-spawn'; readonly entity: 'villager'; readonly profession: 'farmer' | 'toolsmith' }
  | { readonly kind: 'entity-spawn'; readonly entity: 'zombie-villager' }
  | { readonly kind: 'entity-spawn'; readonly entity: 'pillager' }
  | { readonly kind: 'entity-spawn'; readonly entity: 'blaze' | 'wither-skeleton' }
  | { readonly kind: 'entity-spawn'; readonly entity: 'piglin' | 'piglin-brute' }
  | { readonly kind: 'spawner'; readonly entity: 'shulker' | 'blaze' }
  | { readonly kind: 'portal-frame'; readonly axis: 'x' | 'z'; readonly complete: false }
  | { readonly kind: 'end-portal-frame'; readonly facing: 'north' | 'east' | 'south' | 'west'; readonly eye: boolean }
  | { readonly kind: 'end-ship' }
)

type UnbrandedCoordinates<Coordinates> = Coordinates extends NaturalStructurePosition
  ? Omit<Coordinates, 'x' | 'y' | 'z'> & NaturalStructurePositionDraft
  : never
export type NaturalStructureMarkerDraft = UnbrandedCoordinates<NaturalStructureMarker>

export type NaturalStructurePlan = {
  readonly id: string
  readonly kind: NaturalStructureKind
  readonly dimension: Dimension
  readonly region: NaturalStructureRegion
  readonly origin: NaturalStructurePosition
  readonly bounds: NaturalStructureBounds
  readonly blocks: ReadonlyArray<NaturalStructureBlockPlacement>
  readonly markers: ReadonlyArray<NaturalStructureMarker>
}

/** A plan placed relative to the world spawn point; it has no region-grid coordinates. */
export type SpawnAnchoredMarker = NaturalStructurePosition & {
  readonly kind: 'loot-chest'
  readonly lootTable: SpawnAnchoredStructureKind
}

export type SpawnAnchoredPlan = Omit<NaturalStructurePlan, 'kind' | 'markers' | 'region'> & {
  readonly kind: SpawnAnchoredStructureKind
  readonly markers: ReadonlyArray<SpawnAnchoredMarker>
  readonly spawn: { readonly x: BlockAxis; readonly z: BlockAxis }
}

/** Any plan that `applyNaturalStructurePlansToChunk` can write into a chunk. */
export type ChunkAppliablePlan = NaturalStructurePlan | SpawnAnchoredPlan

export type NaturalStructureChunkSlice = {
  readonly chunkX: ChunkAxis
  readonly chunkZ: ChunkAxis
  readonly blocks: ReadonlyArray<NaturalStructureBlockPlacement>
  readonly markers: ReadonlyArray<NaturalStructureMarker | SpawnAnchoredMarker>
}

export type AppliedNaturalStructureMarker = (NaturalStructureMarker | SpawnAnchoredMarker) & {
  readonly structureId: string
  readonly structureKind: NaturalStructureKind | SpawnAnchoredStructureKind
}

/** A normal chunk with generation-time semantic markers kept for downstream systems. */
export type NaturalStructureChunk = Chunk & {
  readonly naturalStructureIds: ReadonlyArray<string>
  readonly naturalStructureMarkers: ReadonlyArray<AppliedNaturalStructureMarker>
}

export type NaturalStructureSamplers = {
  readonly nether?: NetherStructureTerrainSampler
  readonly end?: EndStructureTerrainSampler
  readonly overworld?: OverworldTerrainSampler
  readonly overworldResult?: OverworldTerrainResultSampler
}

export type NaturalStructurePlanFailure = InvalidNaturalStructureCoordinate | OverworldTerrainSamplingFailure

export type NetherStructureTerrainSample = {
  readonly surfaceY: BlockAxis
  readonly ceilingY: BlockAxis
}
export type NetherStructureTerrainSampler = (x: BlockAxis, z: BlockAxis) => NetherStructureTerrainSample | undefined
export type EndStructureTerrainSampler = (x: BlockAxis, z: BlockAxis) => BlockAxis | undefined
