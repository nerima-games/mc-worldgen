---
'@nerima-games/mc-worldgen': minor
---

`CHUNK_FORMAT` is now version 4: block IDs and block states are run-length encoded, which shrinks a generated chunk record from about 520 KB to under 40 KB. Existing records need no action: `ChunkPersistence.load` still reads versions 1 to 3, and `loadFrom(CHUNK_FORMAT, …)` reads version 3 through a migration. A record changes to version 4 only when it is saved again. Earlier releases cannot read a version 4 record, so downgrading loses access to those chunks. Damage to a version 4 record is reported as `SaveDecodeError`, not `ChunkIntegrityFailure`.
