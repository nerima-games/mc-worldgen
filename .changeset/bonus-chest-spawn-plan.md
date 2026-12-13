---
'@nerima-games/mc-worldgen': minor
---

Add `planBonusChestForSpawn`, which plans one chest and four torches 2 to 4 blocks from the world spawn point as a `SpawnAnchoredPlan`. The chest is a V3 `loot-chest` marker with the new `bonus-chest` loot table and structure kind; the chunk format version stays 3. `applyNaturalStructurePlansToChunk` now accepts `SpawnAnchoredPlan` as well as `NaturalStructurePlan`.
