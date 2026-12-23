---
'@nerima-games/mc-worldgen': patch
---

A chunk snapshot now keeps the structure ids and markers of the resident chunk, so saving an unloaded or evicted chunk no longer drops them.
