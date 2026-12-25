---
"@nerima-games/mc-worldgen": patch
---

`terrainColumnAt` now returns the column that chunk generation produces. Its `biome`, `initialSurfaceY`, `lakeBasinY`, `surface`, `surfaceY`, and `waterLevel` change for most columns, because it used to start from a separate height estimate. The type is unchanged, and so is generated terrain. The result describes the ground before caves, ravines, structures, and plants. Pass its `biome` and `surfaceY` to `villageVillagerSpawnsForChunk`: `surfaceHeightAt` returns the height before rivers and lakes lower the ground, so villagers planned from it can end up in the air or where no village was generated.
