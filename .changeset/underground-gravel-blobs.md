---
'@nerima-games/mc-worldgen': minor
---

Generate underground gravel blobs with Java Edition's `minecraft:ore_gravel` settings: 14 attempts per chunk, blob size 33, a uniform height over Y=-64..320 sampled whole with out-of-buffer samples skipped (not clamped) for this chunk format's stored Y=0..255, in every biome, with no air-exposure discard, replacing only stone and deepslate. Gravel is applied after the ore pass and fills only cells the ore features left, so existing ore veins do not change. This changes generated terrain for every seed.

Existing saved chunks are loaded from storage unchanged; only chunks that have not yet been generated, the unexplored parts of existing worlds, get the new terrain. The chunk format is unchanged.
