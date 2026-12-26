---
"@nerima-games/mc-worldgen": minor
---

Export `ravineDistanceAt` and `ravineDepthAt` from the package root. `ravineDepthAt(ravineDistanceAt(seed, x, z))` is the number of blocks a ravine cuts down from the `surfaceY` of `terrainColumnAt`, or 0 where no ravine reaches the column. `generateChunk` still skips the cut in `OCEAN` columns and under water, ice, and aquatic plants. Generated terrain does not change.
