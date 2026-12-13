---
'@nerima-games/mc-worldgen': patch
---

Narrow the `bonus-chest` loot table to `SpawnAnchoredPlan` markers so region-grid plans cannot carry it, and add boundary and compatibility tests for the bonus chest. A chunk that holds a `bonus-chest` marker cannot be read by a reader older than the release that added it: its closed marker lists reject the new literal and the whole chunk fails to decode.
