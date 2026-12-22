---
'@nerima-games/mc-worldgen': minor
---

Generate underground lava pools: one deterministic bowl of lava sources at y 7 to 10 in each 64×64 world cell, with a solid seal around its underside and sides. Pools use absolute world coordinates so chunk generation order does not change them, and they leave existing ore ids intact. This changes generated terrain for every seed.
