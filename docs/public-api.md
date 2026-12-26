# Public API

## mc-worldgen public surface

Import production mc-worldgen APIs from the package root. Testing utilities are at `@nerima-games/mc-worldgen/testing`. For seed and coordinate constructors and validation, see [validate world seeds](./migration-0.6.0.md#validate-world-seeds) and [validate raw coordinates](./migration-0.6.0.md#validate-coordinates-at-raw-input-boundaries).

`Result.Result<A, E>` is an `effect` result with `Success(A)` or `Failure(E)`; `Option.Option<A>` is `Some(A)` or `None`. A typed error in an `Effect.Effect<A, E, R>` is reported through the Effect error channel.

- Generation APIs accept mc-noise's `NoiseSeed`. The package root re-exports it. Validate external numbers with `NoiseSeed.result`; fractional values, `NaN`, infinities, and integers outside the safe-integer range fail. Valid integer seeds retain their generated output.
- Coordinates use mc-kernel brands. `ChunkCoord` contains `ChunkAxis` values, block positions use `BlockAxis`, and chunk-local horizontal positions use `LocalAxis`.
- Every chunk-store factory and layer requires a positive safe-integer `ChunkCapacity`. A full store evicts its least recently used clean chunk. Dirty chunks are persisted before eviction; a failed save leaves the chunk resident and returns a typed error.
- `ChunkStoreRegistry` provides an independent bounded `ChunkStoreApi` for each dimension. Its renderer-facing reads are `peek`, `neighbours`, `subscribeDirty`, and `getLight`.
- The package root exports `Chunk`, `ChunkWithBlockStates`, `ReadonlyChunk`, `ReadonlyChunkWithBlockStates`, `ReadonlyUint16Array`, `ReadonlyUint32Array`, `ChunkDirtyBatch`, `ChunkDirtyChunk`, `ChunkLocalAabb`, `ChunkIntegrityFailure`, `ChunkIntegritySection`, `BlockWithStateReading`, and `DimensionRevision`. It also re-exports the `BlockStateValues` and `BlockStateCodecFailure` types from mc-kernel. `ChunkNeighbours`, `LightReading`, `CHUNK_HEIGHT`, and `chunkKeyOf` are exported too. `chunkKeyOf` returns mc-kernel's branded `ChunkKey`; import the `ChunkKey` type from mc-kernel.
- The package root exports `detectNetherPortal` and `generatePortalLayout`; shared portal types remain defined by mc-kernel.
- `ravineDepthAt(ravineDistanceAt(seed, x, z))` returns how many blocks a ravine cuts down from the `surfaceY` of `terrainColumnAt`, or 0 where no ravine reaches the column. `generateChunk` skips the cut in `OCEAN` columns and in columns with water, ice, or an aquatic plant above the ground, so check for those before treating a positive depth as a hole.
- `woodland-mansion-single-chunk` is a `CompactStructureKind` included in `NaturalStructureKind`. It keeps its blocks and markers in one chunk; the existing `woodland-mansion` kind may span chunks.
- Natural-structure region planners return a typed `Result` containing an `Option`. Invalid regions or unrepresentable structure footprints return `InvalidNaturalStructureCoordinate`; a valid region with no candidate returns `Success(None)`.
- `emptyBlocks`, `setBlockAt`, and type `SubscriberId` are exported from `@nerima-games/mc-worldgen/testing`, not from the production package root.

## Natural-structure coordinate failures

Region coordinates are plain-number region indices, not chunk coordinates. Planners validate that both indices are safe integers and that each candidate structure's derived block-coordinate bounds are representable as safe integers before branding coordinates or sampling terrain.

`InvalidNaturalStructureCoordinate` is exported from the package root. Its failure value identifies the structure kind, region, coordinate axis, and invalid value:

```ts
type InvalidNaturalStructureCoordinate = {
  readonly _tag: 'InvalidNaturalStructureCoordinate'
  readonly axis: 'region-x' | 'region-z' | 'footprint-x' | 'footprint-y' | 'footprint-z'
  readonly kind: NaturalStructureKind
  readonly region: { readonly x: number; readonly z: number }
  readonly value: number
}
```

The `*ForRegion` planners and `planNaturalStructureForRegion` return `Result<Option<NaturalStructurePlan>, InvalidNaturalStructureCoordinate>`. The direct `villageSiteForRegion` and `strongholdSiteForRegion` selectors use the same result shape for their site type. A valid region without a candidate is `Success(None)`; invalid input or an unsafe derived footprint is `Failure(InvalidNaturalStructureCoordinate)`.

`naturalStructurePlansForChunk` returns a `Result` containing the candidate plans. `generateChunk`, `generateNetherChunk`, `generateEndChunk`, and their `*At` forms propagate the same coordinate failure. Generated `ChunkSource` values carry it in the Effect error channel, and `ChunkStoreError` includes it when a generated source fails.

The chunk-scoped queries return these results. The near queries search bounds extending from the requested chunk: village sites use an internal 30-block half extent, while strongholds use a caller-supplied `halfExtent` margin in blocks.

- `villageSitesNearChunk`: `Result.Result<ReadonlyArray<VillageSite>, InvalidNaturalStructureCoordinate>`.
- `strongholdSitesNearChunk`: `Result.Result<ReadonlyArray<StrongholdSite>, InvalidNaturalStructureCoordinate>`.
- `villageVillagerSpawnsForChunk`: `Result.Result<ReadonlyArray<VillageVillagerSpawn>, InvalidNaturalStructureCoordinate>`.

`strongholdSitesNearChunk` requires `halfExtent` to be a nonnegative safe integer. An invalid value returns `Failure(InvalidNaturalStructureCoordinate)`.

`InvalidNaturalStructureCoordinate.axis` identifies an invalid region index (`region-x` or `region-z`) or an unrepresentable derived footprint coordinate (`footprint-x`, `footprint-y`, or `footprint-z`). `Success([])` means the valid query found no sites or spawns.

The End feature API is separate from natural-structure region planning. `endFeaturePlanForSeed` returns an `EndFeaturePlan` for spikes; `createEndGatewayPlacement`, `resolveEndGatewayExit`, and `knownEndGatewayExit` cover gateway placement and travel.

## Store services and persistence

`ChunkCapacity` is required by `makeChunkStore(source, capacity)` and the store layers. `ChunkStoreRegistryLayer(sourceForDimension, capacity)` provides an in-memory registry with one independent store per dimension.

`PersistentChunkStoreRegistryLayer(sourceForDimension, worldId, capacity)` takes the world ID as a function argument and requires `StoragePort` from `@nerima-games/mc-save` in its Effect layer environment. The service key `@nerima-games/mc-worldgen/ChunkStoreRegistry` is an Effect service identifier, not a package subpath. The [dimension-store migration example](./migration-0.6.0.md#select-a-store-by-dimension) shows how to provide the layer.

`ChunkStoreApi.getBlockWithState(position): Effect.Effect<BlockWithStateReading, BlockStateCodecFailure>` reads a block ID, its decoded state, and the `DimensionRevision` from one store snapshot. Its `Block` variant is `{ _tag: 'Block', block: BlockId, state?: BlockStateValues, dimensionRevision: DimensionRevision }`; the `state` property is omitted for blocks with no state. `ChunkNotLoaded` and `OutOfWorld` variants also include `dimensionRevision`. Chunks migrated from v1 or v2 saves expose the kernel default state for each block because those formats did not store block states. This read is suitable for simulation rules that branch on door openness or crop age.

`ChunkStoreApi.prepare(edits)` accepts `{ position, block, state? }` edits and validates a nonempty array, safe-integer world positions, valid block IDs and states, unique positions, in-world Y values, and a resident chunk at every position. If `state` is omitted, the edit uses the kernel default state for its block ID. It fails with `ChunkWriteInvalidBatch`, `ChunkWriteChunkUnavailable`, or `BlockStateCodecFailure`; a failure leaves the store unchanged. `ChunkWriteInvalidBatch.reason` distinguishes `empty`, `not-array`, `invalid-edit`, `invalid-position`, `invalid-block-id`, `duplicate-position`, and `out-of-world`. Its `PreparedChunkWrite.changes` lists positions where a block ID or state changes, with the previous and next block IDs. The change entry does not include state codes, so a state-only edit has equal previous and next block IDs.

`ChunkStoreApi.prepare(edits)` records the store-local revision of each changed chunk. `ChunkStoreApi.publish(prepared)` compares every recorded revision with the current revision before applying any edit; it fails with `ChunkWriteStale` if any changed chunk differs or is no longer resident. A stale multi-chunk batch changes no chunks, light data, dirty notifications, or revisions. A `ChunkWriteStale` failure does not consume the token; publishing that token again still fails as stale, so callers must prepare again. `ChunkWriteStale` includes the chunk `key`, `expectedRevision`, and `actualRevision`; `actualRevision` is `undefined` if the chunk is no longer resident. `ChunkWriteTokenInvalid` reports `foreign_store`, `already_published`, or `unknown_token`. These revisions guard one store; callers must coordinate transactions spanning multiple stores or dimensions.

`load`, `peek`, and present entries in `neighbours` return live chunk references typed as `ReadonlyChunkWithBlockStates`; that view always has one `blockStates` code per block. `snapshot` returns a detached `ChunkWithBlockStates` copy. The root-level `getBlockAt` and `biomeAt` readers accept the readonly chunk shape. Published writes copy each changed chunk's block and state buffers, so earlier read references retain their values. Readonly is a TypeScript guarantee only: JavaScript can still mutate a live chunk object or its `Uint16Array` and `Uint32Array`, bypassing dirty notifications and light invalidation. Callers must treat these references as immutable.

`setBlock(position, block, state?)` uses the kernel default state for `block` when `state` is omitted. A change to either the block ID or its state returns `Written`, marks the local block dirty, and updates light. Invalid state values fail through the Effect error channel with `BlockStateCodecFailure`; light queue invariant failures use `LightQueueUnderflowError`.

`withBlockAt(state: ChunkStoreState, position: BlockPosition, block: BlockId, stateValues?: BlockStateValues)` is the package-root store-state transition with the same default-state and state-only update rules. `BlockPosition` and `BlockId` are imported from mc-kernel. Its `Result` success is `[BlockWriteOutcome, ChunkStoreState]`; the outcome is `Written` (previous block ID and chunk), `Unchanged` (previous block ID), `ChunkNotLoaded`, or `OutOfWorld`. Its error type includes `BlockStateCodecFailure` and `LightQueueUnderflowError`.

`ChunkDirtySubscription.drain` returns a `ChunkDirtyBatch`. Its `changed` array contains `ChunkDirtyChunk` values, combining a `ChunkCoord` with a `ChunkLocalAabb`; `removed` remains an array of `ChunkCoord`. The AABB's `min` and `max` are readonly three-element tuples in X/Y/Z order, in chunk-local block coordinates. The minimum is inclusive and the maximum is exclusive. A block edit contributes its one-block box, and edits accumulated before `drain` are combined into one enclosing AABB for that chunk. Whole-chunk changes use the full chunk bounds.

A block write marks each written chunk. It also marks a resident chunk that shares a face with a written block, a resident chunk whose cached sky or block light changed, and a resident chunk facing a side column whose light changed, because its boundary faces take their light from that column. These report full chunk bounds. A written chunk reports the AABB of its block changes only, which does not cover light that changed elsewhere in the chunk, or faces exposed by a write in a neighbouring chunk. When the light cache is incomplete, the write cannot compare levels, so it drops and marks the cached chunks in the 3 by 3 square around each written chunk. A chunk without cached light is marked only for a shared face. An `Unchanged` write marks nothing.

Chunk-cache misses can perform up to four cold loads concurrently, including a persistence lookup or terrain generation. A separate single permit serializes chunk insertion and eviction.

Persistent chunk saves use `CHUNK_FORMAT` version 4. The payload holds `coord`, `biomes`, `blocks`, `blockStates`, `blockStateCodecVersion` (kernel codec version 1), and `endFeatureIds`, `endFeatureMarkers`, `naturalStructureIds` and `naturalStructureMarkers`; a reader treats each of these four as empty when absent.

`blocks` and `blockStates` are base64-encoded run-length buffers in cell-index order. Each run is the value followed by a little-endian `Uint16` cell count from 1 to 65535; block values are little-endian `Uint16` IDs and state values are little-endian `Uint32` codes. A longer stretch of one value is split into several runs. Decoding refuses a buffer that is not a whole number of runs, holds an empty run, or does not cover exactly 65,536 cells, and checks every run length before filling any cell. It then checks each block ID and state code pair. A v4 payload may be up to 1.5 MiB of JSON (versions 1 to 3: 1 MiB); a chunk with no repeated neighbouring cells takes far more space than generated terrain.

A v4 payload has no section checksums. mc-save seals the whole payload and verifies it in `loadFrom`, so a damaged v4 record fails with a `SaveDecodeError`, not a `ChunkIntegrityFailure`. `decodeSave` does not verify the seal; load stored records with `ChunkPersistence.load` or `loadFrom`.

`CHUNK_FORMAT` declares a migration from version 3, so `loadFrom(CHUNK_FORMAT, key)` reads version 3 records. A version 3 record carries four section checksums (`blocks`, `blockStates`, `biomes`, `structureMarkers`), each an eight-character lowercase hexadecimal FNV-1a32 value with a byte length. The migration checks them, and on mismatch the `SaveDecodeError` cause carries a `ChunkIntegrityFailure`; `chunkIntegrityFailureFromSaveDecodeError(error)` returns it as `Option.Option<ChunkIntegrityFailure>`, and `ChunkPersistenceError` exposes it directly.

Version 1 saves stored `Uint8` block IDs, and version 2 stored `Uint16` block IDs; neither stored block states or section checksums. `CHUNK_FORMAT` has no migration for them, so `loadFrom(CHUNK_FORMAT, key)` fails with a `SaveDecodeError`. `ChunkPersistence.load` reads them and derives each block's kernel default state.

Opening a chunk does not rewrite its record. The next save writes version 4, which earlier releases of this library refuse as written by a newer version.

For a complete capacity example, see [Provide a chunk-store capacity](./migration-0.6.0.md#provide-a-chunk-store-capacity).
