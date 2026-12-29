# @nerima-games/mc-worldgen

## 0.17.1

### Patch Changes

- Reuse tree placement candidates within each generated chunk.

## 0.17.0

### Minor Changes

- Generate spruce, jungle, and acacia trees in their respective biomes.

## 0.16.0

### Minor Changes

- Export `ravineDistanceAt` and `ravineDepthAt` from the package root. `ravineDepthAt(ravineDistanceAt(seed, x, z))` is the number of blocks a ravine cuts down from the `surfaceY` of `terrainColumnAt`, or 0 where no ravine reaches the column. `generateChunk` still skips the cut in `OCEAN` columns and under water, ice, and aquatic plants. Generated terrain does not change.

## 0.15.0

### Minor Changes

- Grow trees with a four-layer crown that covers the trunk. Leaves used to form one flat layer level with the top log, so the end grain of the log showed from above. A tree now has up to 53 leaf blocks instead of 20, still within two blocks of its trunk. Generated terrain changes for every seed that has trees: crowns differ between chunks a world has already saved and chunks it generates later, and a few ground plants next to trees on slopes give way to leaves. Trunks, ground, biomes and structures stay where they were.

- Slope river banks down to the water instead of leaving cliffs, keep rivers continuous where a lake basin crosses them, and stop covering dry basins in mountains and other biomes with sand. Generated terrain changes for every seed: chunks that a saved world has not generated yet can meet its existing chunks with a step. Biomes stay where they were. Lakes can cover ground that was dry beside a river, and villages and other structures can appear or disappear where the ground changed.

### Patch Changes

- `terrainColumnAt` now returns the column that chunk generation produces. Its `biome`, `initialSurfaceY`, `lakeBasinY`, `surface`, `surfaceY`, and `waterLevel` change for most columns, because it used to start from a separate height estimate. The type is unchanged, and so is generated terrain. The result describes the ground before caves, ravines, structures, and plants. Pass its `biome` and `surfaceY` to `villageVillagerSpawnsForChunk`: `surfaceHeightAt` returns the height before rivers and lakes lower the ground, so villagers planned from it can end up in the air or where no village was generated.

## 0.14.0

### Minor Changes

- `CHUNK_FORMAT` is now version 4: block IDs and block states are run-length encoded, which shrinks a generated chunk record from about 520 KB to under 40 KB. Existing records need no action: `ChunkPersistence.load` still reads versions 1 to 3, and `loadFrom(CHUNK_FORMAT, …)` reads version 3 through a migration. A record changes to version 4 only when it is saved again. Earlier releases cannot read a version 4 record, so downgrading loses access to those chunks. Damage to a version 4 record is reported as `SaveDecodeError`, not `ChunkIntegrityFailure`.

## 0.13.0

### Minor Changes

- Generate one loot chest with a `stronghold` marker in each stronghold corridor. This changes generated terrain: newly generated stronghold chunks differ from earlier versions at the chest position, and already saved chunks are not changed.

### Patch Changes

- Add `woodland-mansion-single-chunk` to the chunk format's structure kind and loot table lists, so a chunk carrying its chest marker can be saved and read back. Existing saves decode as before.

- A chunk snapshot now keeps the structure ids and markers of the resident chunk, so saving an unloaded or evicted chunk no longer drops them.

- `villageVillagerSpawnsForChunk` samples floor heights only for the houses the requested chunk owns. The returned spawns are unchanged.

- A block write now marks every resident chunk whose mesh inputs it changed: chunks sharing a face with a written boundary block, chunks whose sky or block light changed, and chunks whose boundary faces are lit by a changed light level in the neighbouring chunk. With an incomplete light cache, cached grids within light reach are dropped and their chunks marked, so they can no longer return stale levels.

## 0.12.0

### Minor Changes

- Generate underground gravel blobs with Java Edition's `minecraft:ore_gravel` settings: 14 attempts per chunk, blob size 33, a uniform height over Y=-64..320 sampled whole with out-of-buffer samples skipped (not clamped) for this chunk format's stored Y=0..255, in every biome, with no air-exposure discard, replacing only stone and deepslate. Gravel is applied after the ore pass and fills only cells the ore features left, so existing ore veins do not change. This changes generated terrain for every seed.
  
  Existing saved chunks are loaded from storage unchanged; only chunks that have not yet been generated, the unexplored parts of existing worlds, get the new terrain. The chunk format is unchanged.

## 0.11.0

### Minor Changes

- Generate underground lava pools: one deterministic bowl of lava sources at y 5 to 10 in each 64×64 world cell, with a solid seal around its underside and sides. Pools use absolute world coordinates so chunk generation order does not change them, and they leave existing ore ids intact. This changes generated terrain for every seed.

### Patch Changes

- Update the `@nerima-games/mc-kernel` dependency to 0.20.0.

## 0.10.0

### Minor Changes

- Add `planBonusChestForSpawn`, which plans one chest and four torches 2 to 4 blocks from the world spawn point as a `SpawnAnchoredPlan`. The chest is a V3 `loot-chest` marker with the new `bonus-chest` loot table and structure kind; the chunk format version stays 3. `applyNaturalStructurePlansToChunk` now accepts `SpawnAnchoredPlan` as well as `NaturalStructurePlan`.

- Ocean kelp and seagrass placement now follows the reference rules: kelp (1 to 8 blocks, with two water cells of clearance above each block) rolls at 0.16 per ocean column, and a column without kelp rolls seagrass at 0.22. Only the OCEAN biome carries aquatic plants. Generated terrain changes for every seed.

### Patch Changes

- Narrow the `bonus-chest` loot table to `SpawnAnchoredPlan` markers so region-grid plans cannot carry it, and add boundary and compatibility tests for the bonus chest. A chunk that holds a `bonus-chest` marker cannot be read by a reader older than the release that added it: its closed marker lists reject the new literal and the whole chunk fails to decode.

## 0.9.3

### Patch Changes

- Reduce repeated block state validation during chunk encoding and decoding.

## 0.9.2

### Patch Changes

- Recalculate lighting after block-state changes while preserving unchanged writes.

- Gate ChunkStore cold-load and consumer lighting performance against the PR base or preceding release, with alternating samples and bounded retries for inconclusive measurements.

## 0.9.1

### Patch Changes

- Speed up cave carving and chunk state materialization without changing generated output.

## 0.9.0

### Minor Changes

- Generate terrain from 3D density, select oak tree forms and densities by biome without substituting for unavailable species, carve 3D caves, and add vanilla ore features with mountain-restricted emeralds. Resolve generated tree profiles from the exhaustive biome table, type tree-placement coordinates and grid-cell inputs with their coordinate brands, and retain typed failures for unknown lookup biomes. Make `carveCaves` return a typed failure for invalid water-floor margins and validate positive finite integer margins at both public generation entry points. Keep the zero-margin regression hook under the `./testing` export. Align village rate metadata with the runtime setting.

- Persist block states and section integrity checks in chunk format v3, accumulate dirty AABBs, and limit concurrent chunk loads to four.

- Update runtime dependencies to `@nerima-games/mc-kernel` 0.17.0, `@nerima-games/mc-noise` 0.7.0, and `@nerima-games/mc-save` 0.8.0.

- Use the registered kernel copper ore block IDs for the new copper generation features.

- Represent terrain validation and lighting queue failures in public return types.

- Pin mc-kernel 0.17.0, mc-noise 0.7.0, and mc-save 0.8.0.

## 0.8.0

### Minor Changes

- Upgrade mc-kernel from 0.11.0 to 0.14.0, mc-noise from 0.5.0 to 0.6.0, and mc-save from 0.6.0 to 0.7.0.

## 0.7.0

### Minor Changes

- Add atomic copy-on-write `prepare`/`publish` writes with typed stale and invalid-token failures. Publishing copies changed block buffers so earlier read references retain their values. Block and biome helpers also accept readonly chunk views.
  
  Pin `@nerima-games/mc-kernel` to `0.11.0`.

## 0.6.0

### Minor Changes

- From 0.6 onward, non-integer world seeds and integers outside the safe-integer range return a typed failure. Region planners, village and stronghold site selectors, chunk enumeration, and chunk generators return `Result` values; invalid region or derived footprint coordinates fail with `InvalidNaturalStructureCoordinate`, separately from a valid region with no candidate.

## 0.5.0

### Minor Changes

- [#35](https://github.com/nerima-games/mc-worldgen/pull/35) [`9d785ec`](https://github.com/nerima-games/mc-worldgen/commit/9d785ec65fb56e07666d4cd8735730091cd06af3) Thanks [@takeokunn](https://github.com/takeokunn)! - Enforce assertion-free TypeScript boundaries and align the supporting documentation. `ChunkKey` is now a branded string constructed by the chunk-key factory, so consumers can no longer pass arbitrary strings where a validated chunk key is required.

- [#36](https://github.com/nerima-games/mc-worldgen/pull/36) [`ea1e9f4`](https://github.com/nerima-games/mc-worldgen/commit/ea1e9f43d4673e61281ea0133191bbfe9fd2138a) Thanks [@takeokunn](https://github.com/takeokunn)! - Follow the published mc-kernel, mc-noise, and mc-save contracts and adopt the kernel-owned dimension and chunk-key brands. This is a breaking public-type migration: `ChunkKey` is removed from the `@nerima-games/mc-worldgen` root export and consumers must import it from `@nerima-games/mc-kernel`; `chunkKeyOf` remains exported by worldgen. The public generation buffer and worldgen-specific biome vocabulary remain unchanged. The audited downstream source trees (mc-sim, mc-render, mc-playground-kit, and mc-compose) contain no `ChunkKey` import from worldgen.

## 0.4.0

### Minor Changes

- [#25](https://github.com/nerima-games/mc-worldgen/pull/25) [`e3996be`](https://github.com/nerima-games/mc-worldgen/commit/e3996be8cb3a021597a061cbf78a8647ef302851) Thanks [@takeokunn](https://github.com/takeokunn)! - Widened the chunk block buffer from one byte per block (`Uint8Array`, ceiling 255) to two bytes per block (`Uint16Array`, ceiling `BLOCK_ID_MAX` = 65535), matching `@nerima-games/mc-kernel`'s own `BlockState` width. The registry currently tops out at id 122 (kernel 0.7.0), so nothing was truncating yet — this closes the gap before it could, as recorded in the 0.3.1 changeset. `domain/chunk.ts`'s `Chunk.blocks`, `emptyBlocks`, `readBlock` and `setBlockAt` all changed type; every generation-pass function that takes a block buffer (`terrain.ts`, `carver.ts`, `ravine.ts`, `ore.ts`, `vegetation.ts`, `lake-generator.ts`, `end-features.ts`, `end-vegetation.ts`, `natural-structure-application.ts`) changed its parameter type to match.
  
  The persisted chunk format (`domain/chunk-format.ts`) bumped from version 1 to version 2 and now encodes the block buffer as base64 over two bytes per element, little-endian, sized `CHUNK_VOLUME * BYTES_PER_ELEMENT` (kernel's own constant, not a second hardcoded `2`). `@nerima-games/mc-save`'s `decodeSave` has no automatic version-upgrade path (confirmed against mc-save's own `test/migration.test.ts`, 0.4.2) — the version 1 format is kept, unexported changes aside, as a read-only `CHUNK_FORMAT_V1`, and `application/chunk-persistence.ts` now tries `CHUNK_FORMAT` first and falls back to `CHUNK_FORMAT_V1` plus a new `migrateChunkV1ToV2` widening step when the stored envelope's version is 1. A world saved before this change still loads; every chunk saved after it is written in the v2 format, and nothing re-writes an untouched v1 save on load.
  
  `scripts/golden-fixture.ts`'s `blocksSha256` now hashes an explicit little-endian packing (`packBlocksV2`, newly exported from `domain/chunk-format.ts`) rather than a `Uint16Array`'s own host-endian memory, so the digest cannot depend on which machine produced it. `test/golden/chunk-goldens.json`'s sixteen `blocksSha256` entries all moved as a result — this is the storage width doubling the byte sequence being hashed, not a change to generated terrain; every other invariant the golden suite checks (bedrock floor, sea level, ore/tree/water counts, biome digests) is unchanged.
  
  No public API removed: `Chunk`, `emptyBlocks`, `readBlock`, `setBlockAt`, `computeWaterFloorYs`, `carveCaves` keep their names and are still exported from `src/index.ts`, only their `blocks` parameter's type widened. `CHUNK_FORMAT_V1`, `migrateChunkV1ToV2` and `packBlocksV2` are new named exports of `domain/chunk-format.ts`, used by `application/chunk-persistence.ts` and `scripts/golden-fixture.ts`; `src/index.ts` re-exports only `CHUNK_FORMAT` from that module (its existing, deliberately narrow barrel selection — see `src/index.ts:33`), so these three stay internal to the package rather than widening its public surface. A consumer that needs migration-aware loading already gets it through `makeChunkPersistence`/`ChunkPersistence.load`, which is exported.
  
  `typecheck`, `lint`, `test` (429/429), `test:coverage` (100% statements/branches/functions/lines), `build`, and `package:verify` all pass.

## 0.3.2

### Patch Changes

- [#23](https://github.com/nerima-games/mc-worldgen/pull/23) [`3b0a74c`](https://github.com/nerima-games/mc-worldgen/commit/3b0a74cd9a158609472e4f7b47229d5ca4943ac0) Thanks [@takeokunn](https://github.com/takeokunn)! - Align internal pins to the current published versions
  
  - `@nerima-games/mc-noise` to 0.3.1
  Each of these upstream releases contained a pin change and no source change,
  so no behaviour moves with this bump.

## 0.3.1

### Patch Changes

- [#21](https://github.com/nerima-games/mc-worldgen/pull/21) [`df269bd`](https://github.com/nerima-games/mc-worldgen/commit/df269bd3a57b7c8752929b898e2620cc7ebd2574) Thanks [@takeokunn](https://github.com/takeokunn)! - Pin `@nerima-games/mc-kernel` to 0.7.0 and `@nerima-games/mc-save` to 0.4.1. No source changes were required: this package never imports the kernel's binary chunk codec (`encodeChunk`/`decodeChunk`/`EncodedChunk`) — its own persisted chunk format (`domain/chunk-format.ts`) is an independent `Uint8Array`-per-block schema defined through `mc-save`'s `defineFormat`, unrelated to kernel's wire layout — and never consumes `BLOCK_ID_MAX`, whose meaning widened from an 8-bit ceiling (255) to a 16-bit one (65535) in this kernel release. The registry kernel 0.7.0 ships today still tops out at block id 122, well inside this package's own `Uint8Array` storage ceiling, so no truncation occurs; that ceiling is implicit in the generation buffer's storage type rather than derived from any kernel constant, and is worth re-checking if the registry ever grows past 256 entries. `typecheck`, `lint`, `test` (416/416), `test:coverage` (100% statements/branches/functions/lines), `build`, and `package:verify` all pass. The golden-chunk suite (`test/chunk-golden.test.ts`) reproduces its committed digests exactly, confirming generated terrain for the goldens' fixed seeds is byte-identical to before the bump.

## 0.3.0

### Minor Changes

- [#19](https://github.com/nerima-games/mc-worldgen/pull/19) [`38a1152`](https://github.com/nerima-games/mc-worldgen/commit/38a11525e2356ed35c71b8806bd46ca88dc1f6ec) Thanks [@takeokunn](https://github.com/takeokunn)! - Remove the duplicate `domain/portal-frame.ts` (export set identical to `@nerima-games/mc-kernel`'s) and repoint `nether-travel.ts`, its tests, and the `preview-terrain` app to import `detectNetherPortal`, `generatePortalLayout`, `PortalFrame`, `PortalLayout`, `PortalAxis`, `BlockAt`, and the `MIN_PORTAL_*`/`MAX_PORTAL_*` bounds from `@nerima-games/mc-kernel` (pinned to 0.5.1). `detectNetherPortal` now returns `PortalFrame | undefined` (kernel's convention) instead of `Option.Option<PortalFrame>`; callers that pattern-matched on `Option` have been updated. `src/index.ts` no longer re-exports these symbols — consumers must import them from `@nerima-games/mc-kernel` directly.

### Patch Changes

- [#18](https://github.com/nerima-games/mc-worldgen/pull/18) [`6509a2f`](https://github.com/nerima-games/mc-worldgen/commit/6509a2fb62338c026aa9cd60f49ce7dafc13623e) Thanks [@takeokunn](https://github.com/takeokunn)! - Complete the org toolchain devDependency pin set: knip 6.33.0 (its verify gate arrives in Wave 3; the pin belongs to the Wave 0 table) plus @effect/vitest 0.30.0 where it was missing.

## 0.2.1

### Patch Changes

- [#16](https://github.com/nerima-games/mc-worldgen/pull/16) [`01e756d`](https://github.com/nerima-games/mc-worldgen/commit/01e756d8a37fca67ef240a4d7eb673db294e603b) Thanks [@takeokunn](https://github.com/takeokunn)! - Restore village availability under the expanded biome classifier (worldgen-village-availability). `feat(worldgen): expand climate biome classifier` (2026-08-08) fragmented PLAINS to ~6.6% of real terrain, a week after the single-candidate-per-region village siting design shipped assuming PLAINS was common and contiguous — villages had become effectively extinct on real terrain (zero found within a 1681-region radius-200-chunk search for several seeds). Fixed by trying up to `VILLAGE_SITE_ATTEMPTS` (64) independent seeded candidate offsets per region instead of one, and raising `VILLAGE_REGION_SPAWN_PERMILLE` from 120 to 500 (matching this file's existing `STRONGHOLD_REGION_SPAWN_PERMILLE` precedent) — retries alone cannot help a region whose presence roll was never selected in the first place. Determinism is unchanged: same seed still produces the same village layout. Added a real-sampler availability battery (25 seeds, ≤48 chunk rings) that would have caught the original regression.

## 0.2.0

### Minor Changes

- [#14](https://github.com/nerima-games/mc-worldgen/pull/14) [`02e57c1`](https://github.com/nerima-games/mc-worldgen/commit/02e57c1fe1471e913e580630fad62d7a53b49465) Thanks [@takeokunn](https://github.com/takeokunn)! - Adopted @nerima-games/mc-save 0.3.0's new contract: removed `MigrationError` from the exported `ChunkPersistenceError` and `PortalRegistryPersistenceError` unions (mc-save dropped its migration-chain feature — `SaveFormat.migrations` and `validateMigrationChain` no longer exist), and switched the two tests that write directly through `StoragePort.put` to seal their envelopes with mc-save's `sealSaveEnvelope()`, since `SaveEnvelope.integrity` is now required. No change to chunk or portal-registry persistence behavior; `application/chunk-persistence.ts` and `application/portal-registry.ts` already went through mc-save's own `saveTo`/`loadFrom`, which seal internally.

- [#14](https://github.com/nerima-games/mc-worldgen/pull/14) [`02e57c1`](https://github.com/nerima-games/mc-worldgen/commit/02e57c1fe1471e913e580630fad62d7a53b49465) Thanks [@takeokunn](https://github.com/takeokunn)! - Toolchain frozen to org pin set (TypeScript 7.0.2, vitest 4.1.11, effect 3.22.1, node 24, pnpm 11.24.0); build switched to tsc emit; release workflow added
  
  mc-save 0.3.0 and mc-noise 0.3.0 adopted; mc-save no longer provides a migration chain, so error unions no longer include MigrationError.

### Patch Changes

- [#11](https://github.com/nerima-games/mc-worldgen/pull/11) [`f517022`](https://github.com/nerima-games/mc-worldgen/commit/f517022d099f343b96f2b8fe19bcd9f45a5f8216) Thanks [@takeokunn](https://github.com/takeokunn)! - Fix the CI lint gate: scope oxlint strictness so `test/**`, `scripts/**` and
  `apps/**` get overrides for rules that fire on patterns those directories use
  by design (literal expected values, terse fixtures, console-reporting
  scripts), while `src/**` stays fully strict. Every remaining `src/**`
  violation was fixed in source — named constants replacing magic numbers,
  `if`/`else` replacing ternaries, extracted helper functions replacing
  over-long functions, and parameters bundled into options objects where a
  function had grown past four positional arguments.
  
  No public API changes: `src/index.ts`'s re-exports are unchanged. Three
  internal (non-exported) functions changed shape to fix `max-params` —
  `growVein`, `carveRavines`, and `plantGroundCover` now take an options/target
  object instead of several positional parameters; `chunk.ts`'s `setBlockAt`
  switched its trailing four positional parameters to a labeled rest tuple,
  which type-checks identically at every existing call site.

- [`2bcf227`](https://github.com/nerima-games/mc-worldgen/commit/2bcf227ede8db34b4919340943dc26a36726d3f2) Thanks [@takeokunn](https://github.com/takeokunn)! - Add deterministic End terrain generation with a central island, void ring, outer islands, and End biome serialization.

- [`b32d504`](https://github.com/nerima-games/mc-worldgen/commit/b32d504f7c040f0b1e2a5d69d702fc53b7328009) Thanks [@takeokunn](https://github.com/takeokunn)! - Migrate to the nerima-games org standard (MIGRATION_RUNBOOK.md): move shipped
  source under `src/`, drop the bespoke `api-lock` and
  `check-dependency-whitelist` tooling in favour of `oxlint`'s
  `no-restricted-imports`, SHA-pin third-party GitHub Actions, add Dependabot,
  and adopt changesets.
  
  Also fixes a dependency-graph drift flagged by DEPENDENCY_POLICY.md §4:
  `package.json#dependencies` now declares `@nerima-games/mc-kernel` (0.2.8) and
  `@nerima-games/mc-save` (0.1.0), matching the parents `docs/architecture.md`
  has always said this package depends on.
  `@nerima-games/mc-noise` is intentionally NOT added yet — it has never been
  published to GitHub Packages (confirmed with an authenticated request, which
  returned 404), so declaring it as a dependency today would break `pnpm
  install` for every consumer. That remains open until mc-noise is published.
  
  No public API changes: `src/index.ts`'s re-exports are unchanged.

- [#13](https://github.com/nerima-games/mc-worldgen/pull/13) [`9ef0ea3`](https://github.com/nerima-games/mc-worldgen/commit/9ef0ea3f2cff8c8293d586c5b6e9f24edee603af) Thanks [@takeokunn](https://github.com/takeokunn)! - Land the local main: complete worldgen implementation and artifact verification.
