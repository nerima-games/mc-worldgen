---
'@nerima-games/mc-worldgen': patch
---

A block write now marks every resident chunk whose mesh inputs it changed: chunks sharing a face with a written boundary block, chunks whose sky or block light changed, and chunks whose boundary faces are lit by a changed light level in the neighbouring chunk. With an incomplete light cache, cached grids within light reach are dropped and their chunks marked, so they can no longer return stale levels.
