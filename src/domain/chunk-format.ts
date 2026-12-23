/**
 * The chunk save format — plan.md §3.7's 「永続化は mc-save のツールキットで
 * チャンクフォーマットを定義」.
 *
 * This is the DEFINITION only. Where the bytes go is `StoragePort`'s and
 * therefore mc-save's (docs/responsibility.md §2: 「永続化の機構 → mc-save」),
 * and `ChunkStore.unload` still does not persist — §5 records that as waiting
 * on the medium, which this file does not supply.
 *
 * ---------------------------------------------------------------------------
 * WHAT THE FORMAT IS FOR, stated before what it contains
 * ---------------------------------------------------------------------------
 *
 * The reference implementation persisted a chunk by handing the raw
 * `Uint8Array` to IndexedDB and letting structured clone do the rest. Nothing
 * was written alongside it: no format name, no version, no length. mc-save's
 * `domain/envelope.ts` header lists what that cost, and the item this file is
 * the direct answer to is the last one:
 *
 *     a stored buffer of the wrong size could only be detected by comparing it
 *     against a hard-coded expected length, and the only available recovery was
 *     to throw the save away
 *     (`chunk-manager-ops-storage.ts:47-50`: "has invalid buffer length ...
 *     regenerating")
 *
 * Below, a wrong-sized buffer is a `SaveDecodeError` naming the format, the
 * version and the two lengths. That is not a nicety — REGENERATING is the
 * destructive option, and the reference reached for it because a raw buffer
 * carries nothing else to reason about.
 *
 * ---------------------------------------------------------------------------
 * THE ENCODED FORM: mc-save's DN-6 asked for a decision, and this is it
 * ---------------------------------------------------------------------------
 *
 * `mc-save/docs/design-notes.md` DN-6 declines to choose and says so out loud —
 * 「structured clone は `Uint8Array` をそのまま通すので、エンベロープの
 * `payload` に `Uint8Array` を入れる設計は IndexedDB では成立する。ただし JSON
 * 化する経路（エクスポート、ネットワーク）では成立しない。**どちらを正とするか
 * を decide してから schema を書くこと。**」
 *
 * The decision is JSON, and mc-save had already made it everywhere except in
 * that paragraph. `test/binary-roundtrip.test.ts` states the rule at its own
 * toy chunk schema — 「`Schema.Uint8Array` and not `Schema.Uint8ArrayFromSelf`:
 * the encoded payload is the WIRE shape ... A save file that can only be read
 * by a JavaScript runtime is the reference's mistake, not a constraint」 — and
 * `test/format-roundtrip.test.ts` says the same about `Date`.
 *
 * So `Schema.Uint8ArrayFromSelf` is out. What is NOT settled by that rule is
 * WHICH wire shape, and here mc-save's toy and this format part company.
 * `Schema.Uint8Array` encodes to `ReadonlyArray<number>`. On a four-byte
 * fixture that is invisible. A chunk is `CHUNK_VOLUME` = 65,536 bytes, and
 * measured on this repository's own `effect` build:
 *
 *     JSON bytes, terrain-like chunk    number[]  233,985     base64   87,386
 *     JSON bytes, all-air chunk         number[]  131,073     base64   87,386
 *
 * — 2.7x on a realistic chunk, and that is before the in-memory cost of a
 * 65,536-element `Array` of boxed numbers against one string. `base64` is also
 * the shape with a fixed size, which matters for a format whose failure mode
 * this file exists to make legible.
 *
 * The divergence from mc-save's toy is therefore in the SIZE argument only, not
 * in the rule: both are wire shapes, both survive `JSON.stringify` and
 * structured clone, and neither ties a save file to a JavaScript runtime.
 *
 * ---------------------------------------------------------------------------
 * `Schema.Schema` IS INVARIANT IN BOTH PARAMETERS, and that decides the shape
 * of the two declarations below
 * ---------------------------------------------------------------------------
 *
 * `mc-save/domain/registry.ts:23-32` is where this is written down: a registry
 * cannot hold `SaveFormat<unknown, unknown>` because `Schema.Schema` is
 * invariant, so `AnySaveFormat` is `SaveFormat<any, any>` and callers 「recover
 * the real type by holding onto the `SaveFormat` value they defined」.
 *
 * Holding onto it is what `CHUNK_FORMAT` below does, and invariance is the
 * reason its two type parameters are handled in OPPOSITE directions:
 *
 *   `PersistableChunkWithStates` (the A side) is PINNED by annotation. Its TypeScript
 *       input requires a `ChunkWithBlockStates` plus optional structure
 *       metadata accepted by generation. The encoder also accepts raw
 *       generated chunks without a state buffer at runtime and materializes
 *       kernel defaults before checksumming. Callers that need a complete
 *       in-memory chunk can use `withDefaultBlockStates`.
 *
 *   `ChunkEncoded` (the I side) is DERIVED with `Schema.Schema.Encoded`. Hand
 *       writing it would be a transcription of the schema sitting beside it,
 *       and under invariance the two would have to agree EXACTLY — every
 *       `readonly`, every optionality — so the annotation would fail for
 *       spelling reasons far more often than for real ones, and the pressure
 *       would be to loosen it until it meant nothing. The encoded shape has no
 *       independent definition to check against; it is whatever the schema
 *       says, and saying it twice does not make it truer.
 *
 * The one place invariance genuinely costs something is the brand.
 * `ChunkCoord.cx` is `ChunkAxis = number & Brand.Brand<'ChunkAxis'>`, and the
 * obvious `Schema.Number.pipe(Schema.int(), Schema.brand('ChunkAxis'))` would
 * DECLARE A SECOND CONSTRUCTOR FOR THAT BRAND KEY. mc-dev-meta's
 * `domain/mirror-contract.ts` names that exact defect among the four this
 * project has already shipped — 「`DeltaTimeSecs` refined to `[0.001, 0.05]` in
 * one repository and `>= 0` in another, under the same brand key」 — and it is
 * invisible to every compiler involved, because two declarations sharing a key
 * are one nominal type to `tsc` and two unrelated refinements at runtime.
 *
 * `Schema.fromBrand` takes the EXISTING `Brand.Constructor` from
 * `mc-kernel` instead, so the refinement below is kernel's own and
 * there is only ever one of it.
 *
 * THE ARGUMENT IS STRUCTURAL, AND IT HAS TO BE, because today the two spellings
 * BEHAVE IDENTICALLY. That was measured rather than assumed: writing the rival
 * brand in and running `test/chunk-format.test.ts` leaves all sixteen green,
 * because `Schema.int()` refines on `Number.isSafeInteger` — not
 * `Number.isInteger`, which is the reasonable guess and is wrong — and so does
 * kernel's `ChunkAxis`. They agree on every value including
 * `MAX_SAFE_INTEGER + 1`.
 *
 * So no test in this repository pins this choice, and CF-15 should not be read
 * as pinning it: CF-15 passes under both spellings. What makes `fromBrand` the
 * right one anyway is that the agreement is a COINCIDENCE OF TWO PREDICATES
 * NOBODY IS HOLDING TOGETHER. Kernel is free to narrow `ChunkAxis` — to the
 * legal chunk range, say — and `Schema.int()` would not follow it, in silence,
 * under a brand key that claims they are the same type. Reusing the constructor
 * means there is no second predicate to drift.
 */
import {
  type AppliedNaturalStructureMarker,
  type NaturalStructureChunk,
} from './natural-structure.js'
import {
  BLOCK_STATE_CODEC_VERSION,
  BLOCK_STATE_ENCODING_BITS,
  type BlockStateCodecFailure,
  decodeBlockState,
} from '@nerima-games/mc-kernel/domain/block-state'
import {
  BYTES_PER_ELEMENT,
  BlockAxis,
  BlockId,
  type BlockPosition,
  ChunkAxis,
  type ChunkCoord,
} from '@nerima-games/mc-kernel'
import { CHUNK_BIOMES, type ChunkBiomeType } from './biome.js'
import { CHUNK_SIZE_XZ, CHUNK_VOLUME } from './constants.js'
import { type CellBuffer, packRuns, runBytesFor, unpackRuns } from './chunk-runs.js'
import { type Chunk, type ChunkWithBlockStates, defaultBlockStatesFor, readBlock } from './chunk.js'
import { Effect, Option, Result, Schema, SchemaAST, SchemaGetter, SchemaIssue } from 'effect'
import {
  type EndFeatureChunk,
  type EndFeatureMarker,
} from './end-features.js'
import {
  FIRST_VERSION,
  type SaveDecodeError,
  type SaveFormat,
  defineFormat,
  defineFormatMigration,
} from '@nerima-games/mc-save'

const literals = Schema.Literals

/** One biome per column. `domain/chunk.ts` indexes it `lz * CHUNK_SIZE_XZ + lx`. */
export const CHUNK_BIOME_COUNT: number = CHUNK_SIZE_XZ * CHUNK_SIZE_XZ

// Keep a fixed payload budget after reserving space for the block and state regions.
const BYTES_PER_KIBIBYTE = 1024
const MAX_CHUNK_PAYLOAD_BYTES = BYTES_PER_KIBIBYTE * BYTES_PER_KIBIBYTE
// Runs of one cell are wider than v3's raw buffers, so the run-length format
// Needs more room for every v3 record to stay migratable.
const MAX_RUN_LENGTH_PAYLOAD_KIBIBYTES = 1536
const MAX_RUN_LENGTH_PAYLOAD_BYTES = MAX_RUN_LENGTH_PAYLOAD_KIBIBYTES * BYTES_PER_KIBIBYTE
const MAX_CHUNK_METADATA_ITEMS = 512
const MAX_CHUNK_METADATA_STRING_LENGTH = 256
const FNV1A32_CHECKSUM_LENGTH = 8
const UTF8_ASCII_MAX = 0x7f
const UTF8_TWO_BYTE_MAX = 0x7ff
const UTF16_SURROGATE_PAIR_LENGTH = 2
const FIRST_CODE_UNIT_INDEX = 0
const UTF8_BYTES_PER_ASCII_CHARACTER = 1
const UTF8_BYTES_PER_TWO_BYTE_CHARACTER = 2
const UTF8_BYTES_PER_THREE_BYTE_CHARACTER = 3
const UTF8_BYTES_PER_SURROGATE_PAIR = 4

const utf8ByteLength = (value: string): number => {
  let bytes = 0
  for (const character of value) {
    const codeUnit = character.charCodeAt(FIRST_CODE_UNIT_INDEX)
    if (codeUnit <= UTF8_ASCII_MAX) {
      bytes += UTF8_BYTES_PER_ASCII_CHARACTER
    } else if (codeUnit <= UTF8_TWO_BYTE_MAX) {
      bytes += UTF8_BYTES_PER_TWO_BYTE_CHARACTER
    } else if (character.length === UTF16_SURROGATE_PAIR_LENGTH) {
      bytes += UTF8_BYTES_PER_SURROGATE_PAIR
    } else {
      bytes += UTF8_BYTES_PER_THREE_BYTE_CHARACTER
    }
  }
  return bytes
}

const isCustomToJSONDescriptor = (descriptor: PropertyDescriptor): boolean =>
  !('value' in descriptor) || typeof descriptor.value === 'function'

const inheritedToJSONDescriptor = (value: object): PropertyDescriptor | null => {
  let prototype = Object.getPrototypeOf(value)
  while (prototype !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'toJSON')
    if (descriptor) {
      return descriptor
    }
    prototype = Object.getPrototypeOf(prototype)
  }
  return null
}

const addNestedObjects = (value: object, pending: Set<object>): boolean => {
  for (const key of Object.keys(value)) {
    const property = Object.getOwnPropertyDescriptor(value, key)
    if (property && !('value' in property)) {
      return true
    }
    if (property && 'value' in property && typeof property.value === 'object' && property.value !== null) {
      pending.add(property.value)
    }
  }
  return false
}

const hasNonJsonPayloadBehavior = (root: object): boolean => {
  const pending = new Set<object>([root])
  for (const value of pending) {
    const ownToJSON = Object.getOwnPropertyDescriptor(value, 'toJSON')
    const toJSON = ownToJSON ?? inheritedToJSONDescriptor(value)
    if (toJSON !== null && isCustomToJSONDescriptor(toJSON)) {
      return true
    }
    if (addNestedObjects(value, pending)) {
      return true
    }
  }
  return false
}

const withChunkPayloadByteLimit = <Decoded, Encoded extends object>(
  schema: Schema.Codec<Decoded, Encoded>,
  maxBytes = MAX_CHUNK_PAYLOAD_BYTES,
): Schema.Codec<Decoded, Encoded> =>
  Schema.declare<Encoded>((payload: unknown): payload is Encoded => typeof payload === 'object' && payload !== null).pipe(
    Schema.check(Schema.makeFilter((payload: Encoded) => {
      const hasCustomSerialization = Result.try(() => hasNonJsonPayloadBehavior(payload))
      if (Result.isFailure(hasCustomSerialization) || hasCustomSerialization.success) {
        return 'expected a chunk payload without custom JSON serialization or accessors'
      }
      const serialized = Result.try(() => JSON.stringify(payload))
      if (Result.isFailure(serialized) || typeof serialized.success !== 'string') {
        return 'expected a JSON-serializable chunk payload'
      }
      const byteLength = utf8ByteLength(serialized.success)
      if (byteLength <= maxBytes) {
        return
      }
      return `expected at most ${String(maxBytes)} chunk payload bytes, received ${String(byteLength)}`
    })),
    Schema.decodeTo(schema),
  )

/**
 * The format's identity in the envelope, and it is a PERMANENT string.
 *
 * `decodeSave` refuses an envelope whose `format` differs, which is what stops
 * a key collision between two formats from decoding as success. Renaming this
 * makes every existing save foreign — not corrupt, but unreadable with no
 * migration able to help, because the chain is only consulted after the name
 * matches. Spelled like the `ChunkStore` tag (`application/chunk-store.ts:207`)
 * so that one repository's persisted things share one prefix.
 */
export const CHUNK_FORMAT_NAME = '@nerima-games/mc-worldgen/chunk'

/**
 * `ChunkAxis`, refined by kernel's OWN constructor rather than a second one.
 *
 * See this file's header. `Schema.fromBrand(ChunkAxis)` reuses the
 * `Brand.refined` in `mc-kernel`; `Schema.brand('ChunkAxis')` would
 * declare a rival under the same key. The two predicates agree TODAY — the
 * header records the measurement and why that is not a reason to rely on it.
 */
const ChunkAxisFromNumber = Schema.Number.pipe(Schema.fromBrand('ChunkAxis', ChunkAxis))
const BlockAxisFromNumber = Schema.Number.pipe(Schema.fromBrand('BlockAxis', BlockAxis))
const BlockIdFromNumber = Schema.Number.pipe(Schema.fromBrand('BlockId', BlockId))

const ChunkCoordSchema: Schema.Codec<ChunkCoord, { readonly cx: number; readonly cz: number }> =
  Schema.Struct({ cx: ChunkAxisFromNumber, cz: ChunkAxisFromNumber })

/**
 * ---------------------------------------------------------------------------
 * VERSION 2: the block buffer widened to two bytes per element
 * ---------------------------------------------------------------------------
 *
 * `domain/chunk.ts`'s `Chunk.blocks` widened from `Uint8Array` to `Uint16Array`
 * so the generation buffer can hold every id `@nerima-games/mc-kernel` can
 * issue — kernel's own block storage (`BlockState`, `block-state.ts:17`) is
 * two bytes per element and its `BlockId` brand tops out at `BLOCK_ID_MAX`
 * (`0xffff` = 65535, `block-registry-types.ts:18`). This package's OWN
 * `Uint8Array` ceiling of 255 was never derived from that constant — the
 * 0.3.1 changeset recorded it as "implicit in the generation buffer's storage
 * type", worth revisiting once the registry passed 256 entries. It has not
 * yet (kernel 0.7.0 tops out at id 122), so no existing save has ever needed
 * an id past 255; the widening is preventive, not a fix for observed
 * corruption.
 *
 * `BYTES_PER_ELEMENT` is imported from kernel rather than hardcoded as `2`,
 * for the same reason `Schema.fromBrand(ChunkAxis)` above reuses kernel's
 * brand constructor instead of declaring a rival: one constant, not two that
 * could quietly disagree if kernel ever widens `BlockId` again.
 *
 * The wire shape stays base64, not a JSON `number[]`, for the reason this
 * file's opening section measured (2.7x on a realistic chunk) — doubling the
 * per-element byte width does not remove that reason, it only doubles the
 * base64 payload alongside it. Packing follows kernel's own `BlockState`
 * convention (`block-state.ts:62-95`): a `DataView` over the raw bytes,
 * little-endian, explicit rather than aliasing a `Uint16Array` view directly
 * over the buffer, since a directly-aliased view reads host-endian and this
 * wire format must not depend on which machine wrote it.
 *
 * ---------------------------------------------------------------------------
 * VERSION 1 IS KEPT, READ-ONLY
 * ---------------------------------------------------------------------------
 *
 * `CHUNK_FORMAT` declares a migration from version 3 only, so mc-save refuses
 * versions 1 and 2 and `application/chunk-persistence.ts` dispatches on the
 * refused version to `CHUNK_FORMAT_V1` or `CHUNK_FORMAT_V2`. Refusing to load
 * them and forcing regeneration was rejected: this file's own header treats
 * REGENERATING an existing save as the destructive option of last resort.
 */
const CHUNK_BLOCK_ELEMENT_BYTES = BYTES_PER_ELEMENT

/**
 * Exported beyond this format's own decode/encode pipeline because it is also
 * the right way to turn a `Chunk.blocks` into bytes for anything that must
 * not depend on host endianness — `scripts/golden-fixture.ts`'s digest is the
 * first such caller. Hashing (or otherwise byte-comparing) a `Uint16Array`
 * directly reads ITS OWN buffer in host-native byte order; two little-endian
 * machines agree by the accident of sharing an architecture, not because
 * anything pins the order. `packBlocksV2` pins it explicitly, the same way
 * kernel's `BlockState` does.
 */
export const packBlocksV2 = (blocks: Uint16Array): Uint8Array => {
  const bytes = new Uint8Array(blocks.length * CHUNK_BLOCK_ELEMENT_BYTES)
  const view = new DataView(bytes.buffer)
  for (const [index, blockId] of blocks.entries()) {
    view.setUint16(index * CHUNK_BLOCK_ELEMENT_BYTES, blockId, true)
  }
  return bytes
}

const unpackBlocksV2 = (bytes: Uint8Array): Uint16Array => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const blocks = new Uint16Array(bytes.length / CHUNK_BLOCK_ELEMENT_BYTES)
  return blocks.map((_unused, index) => view.getUint16(index * CHUNK_BLOCK_ELEMENT_BYTES, true))
}

/**
 * No separate `BLOCK_ID_MAX` filter here: a `Uint16Array` element cannot
 * exceed 65535, which is exactly `BLOCK_ID_MAX` today — pinned by
 * `test/chunk-format.test.ts`'s "BLOCK_ID_MAX still equals the Uint16Array
 * ceiling" assertion, not left an unchecked coincidence. A filter that
 * re-tested `blockId > BLOCK_ID_MAX` here could never fail against a real
 * `Uint16Array` — it would be dead code kept alive only by a contrived test,
 * which proves nothing the pinned assertion does not already prove for free.
 * If kernel ever widens `BlockId` past 16 bits, THAT assertion is what goes
 * red first, and a real range filter belongs here again at that point.
 */
const Uint16ArraySchema = Schema.declare(
  (value: unknown): value is Uint16Array => value instanceof Uint16Array,
)

const boundedArray = <Value, Encoded>(
  itemSchema: Schema.Codec<Value, Encoded>,
  maxItems = MAX_CHUNK_METADATA_ITEMS,
) =>
  Schema.declare<ReadonlyArray<Encoded>>(
    (value: unknown): value is ReadonlyArray<Encoded> =>
      Array.isArray(value) && value.length <= maxItems,
  ).pipe(Schema.decodeTo(Schema.Array(itemSchema)))

const ChunkMetadataIdSchema = Schema.String.pipe(
  Schema.check(Schema.makeFilter((value: string) => {
    if (value.length <= MAX_CHUNK_METADATA_STRING_LENGTH) {
      return
    }
    return `expected at most ${String(MAX_CHUNK_METADATA_STRING_LENGTH)} identifier characters, received ${String(value.length)}`
  })),
)

const BASE64_BYTES_PER_QUANTUM = 3
const BASE64_CHARACTERS_PER_QUANTUM = 4

const encodedBase64Length = (byteLength: number): number =>
  Math.ceil(byteLength / BASE64_BYTES_PER_QUANTUM) * BASE64_CHARACTERS_PER_QUANTUM

const boundedBase64BytesSchema = (maximumByteLength: number) => Schema.String.pipe(
  Schema.check(Schema.makeFilter((encoded: string) => {
    const maximumLength = encodedBase64Length(maximumByteLength)
    if (encoded.length <= maximumLength) {
      return
    }
    return `expected at most ${String(maximumLength)} base64 characters, received ${String(encoded.length)}`
  })),
  Schema.decodeTo(Schema.Uint8ArrayFromBase64),
)

const chunkBase64BytesSchema = (expectedByteLength: number, label: string) => boundedBase64BytesSchema(expectedByteLength).pipe(
  Schema.check(Schema.makeFilter((bytes: Uint8Array) => {
    if (bytes.length === expectedByteLength) {
      return
    }
    return `expected ${String(expectedByteLength)} ${label} bytes, received ${String(bytes.length)}`
  })),
)

/**
 * The v2 block buffer, base64 on the wire, with its BYTE LENGTH part of the
 * format — `CHUNK_VOLUME * BYTES_PER_ELEMENT`, not `CHUNK_VOLUME`, now that
 * each element is two bytes. See the section header above for why the length
 * check exists at all: a truncated or doubled payload must fail loudly here
 * rather than decode into a buffer `readBlock` will silently treat as
 * authoritative (`domain/chunk.ts`'s total `readBlock`).
 */
const ChunkBlocksBytesSchema = chunkBase64BytesSchema(CHUNK_VOLUME * CHUNK_BLOCK_ELEMENT_BYTES, 'block')

const ChunkBlocksSchema = ChunkBlocksBytesSchema.pipe(
  Schema.decodeTo(Uint16ArraySchema, {
    decode: SchemaGetter.transform<Uint16Array, Uint8Array>(unpackBlocksV2),
    encode: SchemaGetter.transform<Uint8Array, Uint16Array>(packBlocksV2),
  }),
)

/**
 * The v1 block buffer: one byte per block, `BLOCK_ID_MAX` was 255 under the
 * `Uint8Array` generation buffer this format shipped alongside. Decode-only —
 * nothing in this package ever encodes a v1 payload again — and kept solely
 * so `CHUNK_FORMAT_V1` below can read a save written before this widening.
 */
const ChunkBlocksV1Schema = chunkBase64BytesSchema(CHUNK_VOLUME, 'block')

/**
 * The biome column, as a closed literal roster.
 *
 * `BIOMES` IS A SAVE FORMAT, just as the block-registry ids returned by
 * `blockIdOf` are: an entry that changes spelling is a world whose deserts
 * load as something else. Encoding the NAME rather than an index is what makes
 * that safe in one direction — reordering `BIOMES` cannot corrupt a save,
 * because nothing here depends on the order.
 *
 * The direction that is NOT safe is removal. Adding a biome leaves every
 * existing save decodable; deleting or renaming one makes saves containing it
 * fail this schema, and THAT is the trigger for a new format version with a migration step
 * mapping the retired name onto its replacement. `Migration` in
 * `mc-save` exists for exactly this and runs on the raw payload
 * before any schema sees it.
 */
const ChunkBiomesSchema = boundedArray(literals(CHUNK_BIOMES), CHUNK_BIOME_COUNT).pipe(
  Schema.check(Schema.makeFilter((biomes: ReadonlyArray<ChunkBiomeType>) => {
    if (biomes.length === CHUNK_BIOME_COUNT) {
      return
    }
    return `expected ${String(CHUNK_BIOME_COUNT)} biome columns, received ${String(biomes.length)}`
  })),
)

const NaturalStructureKindSchema = literals(['ancient-city', 'buried-treasure', 'desert-pyramid', 'desert-well', 'igloo', 'jungle-pyramid', 'mineshaft', 'ocean-monument', 'ocean-ruin', 'pillager-outpost', 'shipwreck', 'stronghold', 'swamp-hut', 'trail-ruins', 'trial-chambers', 'village', 'woodland-mansion', 'woodland-mansion-single-chunk', 'ruined-nether-portal', 'nether-fortress', 'bastion-remnant', 'end-city', 'bonus-chest'])

const NaturalStructureMarkerFields = {
  structureId: ChunkMetadataIdSchema,
  structureKind: NaturalStructureKindSchema,
  x: BlockAxisFromNumber,
  y: BlockAxisFromNumber,
  z: BlockAxisFromNumber,
}

/** Closed union of every semantic marker that generation can attach to a chunk. */
type UnbrandedMarkerCoordinates<Marker> = Marker extends AppliedNaturalStructureMarker
  ? Omit<Marker, 'x' | 'y' | 'z'> & { readonly x: number; readonly y: number; readonly z: number }
  : never
type AppliedNaturalStructureMarkerEncoded = UnbrandedMarkerCoordinates<AppliedNaturalStructureMarker>

const AppliedNaturalStructureMarkerSchema: Schema.Codec<AppliedNaturalStructureMarker, AppliedNaturalStructureMarkerEncoded> = Schema.Union([
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    kind: Schema.Literal('loot-chest'),
    lootTable: literals(['ancient-city', 'buried-treasure', 'desert-pyramid', 'igloo', 'jungle-pyramid', 'mineshaft', 'ocean-monument', 'ocean-ruin', 'pillager-outpost', 'shipwreck', 'stronghold', 'swamp-hut', 'trail-ruins', 'trial-chambers', 'village', 'woodland-mansion', 'woodland-mansion-single-chunk', 'ruined-nether-portal', 'nether-fortress', 'bastion-remnant', 'end-city', 'end-ship']),
  }),
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    kind: Schema.Literal('loot-chest'),
    lootTable: Schema.Literal('bonus-chest'),
  }),
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    entity: Schema.Literal('villager'),
    kind: Schema.Literal('entity-spawn'),
    profession: literals(['farmer', 'toolsmith']),
  }),
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    entity: Schema.Literal('zombie-villager'),
    kind: Schema.Literal('entity-spawn'),
  }),
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    entity: Schema.Literal('pillager'),
    kind: Schema.Literal('entity-spawn'),
  }),
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    entity: literals(['blaze', 'wither-skeleton']),
    kind: Schema.Literal('entity-spawn'),
  }),
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    entity: literals(['piglin', 'piglin-brute']),
    kind: Schema.Literal('entity-spawn'),
  }),
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    entity: literals(['shulker', 'blaze']),
    kind: Schema.Literal('spawner'),
  }),
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    axis: literals(['x', 'z']),
    complete: Schema.Literal(false),
    kind: Schema.Literal('portal-frame'),
  }),
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    eye: Schema.Boolean,
    facing: literals(['north', 'east', 'south', 'west']),
    kind: Schema.Literal('end-portal-frame'),
  }),
  Schema.Struct({
    ...NaturalStructureMarkerFields,
    kind: Schema.Literal('end-ship'),
  }),
] as const)

const BlockPositionSchema: Schema.Codec<BlockPosition, { readonly x: number; readonly y: number; readonly z: number }> =
  Schema.Struct({ x: BlockAxisFromNumber, y: BlockAxisFromNumber, z: BlockAxisFromNumber })

/** Closed union for entity-like End feature markers attached to a chunk. */
type EndFeatureMarkerEncoded =
  | {
      readonly at: { readonly x: number; readonly y: number; readonly z: number }
      readonly block: number
      readonly featureId: string
      readonly invulnerable: boolean
      readonly kind: 'end-crystal'
    }
  | {
      readonly center: { readonly x: number; readonly y: number; readonly z: number }
      readonly featureId: string
      readonly kind: 'end-crystal-cage'
      readonly material: 'iron_bars'
      readonly maxY: number
      readonly minY: number
      readonly radius: number
    }

const EndFeatureMarkerSchema: Schema.Codec<EndFeatureMarker, EndFeatureMarkerEncoded> = Schema.Union([
  Schema.Struct({
    at: BlockPositionSchema,
    block: BlockIdFromNumber,
    featureId: ChunkMetadataIdSchema,
    invulnerable: Schema.Boolean,
    kind: Schema.Literal('end-crystal'),
  }),
  Schema.Struct({
    center: BlockPositionSchema,
    featureId: ChunkMetadataIdSchema,
    kind: Schema.Literal('end-crystal-cage'),
    material: Schema.Literal('iron_bars'),
    maxY: BlockAxisFromNumber,
    minY: BlockAxisFromNumber,
    radius: Schema.Number,
  }),
] as const)

/**
 * `coord` is stored even though the storage KEY already carries it.
 *
 * That redundancy is the point. mc-save's `domain/storage-port.ts` leaves the
 * key to the caller, so nothing but this field can tell a chunk read under the
 * wrong key from a chunk read under the right one — and the reference
 * implementation, which built its key inside the adapter
 * (`storage-idb-model.ts:27-28`), had no way to notice either. Two integers per
 * save buys a check that the block buffer cannot perform on itself.
 */
const CHUNK_STRUCT_V2: Schema.Codec<
  {
    readonly biomes: ReadonlyArray<ChunkBiomeType>
    readonly blocks: Uint16Array
    readonly coord: ChunkCoord
    readonly endFeatureIds: ReadonlyArray<string>
    readonly endFeatureMarkers: ReadonlyArray<EndFeatureMarker>
    readonly naturalStructureIds: ReadonlyArray<string>
    readonly naturalStructureMarkers: ReadonlyArray<AppliedNaturalStructureMarker>
  },
  {
    readonly biomes: ReadonlyArray<ChunkBiomeType>
    readonly blocks: string
    readonly coord: { readonly cx: number; readonly cz: number }
    readonly endFeatureIds?: ReadonlyArray<string> | undefined
    readonly endFeatureMarkers?: ReadonlyArray<EndFeatureMarkerEncoded> | undefined
    readonly naturalStructureIds?: ReadonlyArray<string> | undefined
    readonly naturalStructureMarkers?: ReadonlyArray<AppliedNaturalStructureMarkerEncoded> | undefined
  }
> = Schema.Struct({
  biomes: ChunkBiomesSchema,
  blocks: ChunkBlocksSchema,
  coord: ChunkCoordSchema,
  endFeatureIds: boundedArray(ChunkMetadataIdSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  endFeatureMarkers: boundedArray(EndFeatureMarkerSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  naturalStructureIds: boundedArray(ChunkMetadataIdSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  naturalStructureMarkers: boundedArray(AppliedNaturalStructureMarkerSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
})

/**
 * The v1 struct: identical to `CHUNK_STRUCT_V2` in every field except `blocks`,
 * which decodes through `ChunkBlocksV1Schema` into the pre-widening
 * `Uint8Array` domain shape. Decode-only — see the section header above
 * `ChunkBlocksV1Schema` for why no encoder ever targets this again — and used
 * by `CHUNK_FORMAT_V1` purely so `application/chunk-persistence.ts` has a
 * `SaveFormat` it can hand to mc-save's own `loadFrom` for a save whose
 * envelope names version 1.
 */
const CHUNK_STRUCT_V1: Schema.Codec<
  {
    readonly biomes: ReadonlyArray<ChunkBiomeType>
    readonly blocks: Uint8Array
    readonly coord: ChunkCoord
    readonly endFeatureIds: ReadonlyArray<string>
    readonly endFeatureMarkers: ReadonlyArray<EndFeatureMarker>
    readonly naturalStructureIds: ReadonlyArray<string>
    readonly naturalStructureMarkers: ReadonlyArray<AppliedNaturalStructureMarker>
  },
  {
    readonly biomes: ReadonlyArray<ChunkBiomeType>
    readonly blocks: string
    readonly coord: { readonly cx: number; readonly cz: number }
    readonly endFeatureIds?: ReadonlyArray<string> | undefined
    readonly endFeatureMarkers?: ReadonlyArray<EndFeatureMarkerEncoded> | undefined
    readonly naturalStructureIds?: ReadonlyArray<string> | undefined
    readonly naturalStructureMarkers?: ReadonlyArray<AppliedNaturalStructureMarkerEncoded> | undefined
  }
> = Schema.Struct({
  biomes: ChunkBiomesSchema,
  blocks: ChunkBlocksV1Schema,
  coord: ChunkCoordSchema,
  endFeatureIds: boundedArray(ChunkMetadataIdSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  endFeatureMarkers: boundedArray(EndFeatureMarkerSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  naturalStructureIds: boundedArray(ChunkMetadataIdSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  naturalStructureMarkers: boundedArray(AppliedNaturalStructureMarkerSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
})

/**
 * Encoding also accepts terrain-only chunks. Decoding always materialises all
 * metadata arrays through `CHUNK_STRUCT_V2`'s defaults.
 */
type PersistableChunk = Chunk &
  Partial<Pick<EndFeatureChunk, 'endFeatureIds' | 'endFeatureMarkers'>> &
  Partial<Pick<NaturalStructureChunk, 'naturalStructureIds' | 'naturalStructureMarkers'>>

type PersistableChunkV2 = Omit<PersistableChunk, 'blockStates'>

const PersistableChunkSchema = Schema.declare(
  (value: unknown): value is PersistableChunkV2 => typeof value === 'object' && value !== null,
)

const ChunkSchemaV2 = CHUNK_STRUCT_V2.pipe(
  Schema.decodeTo(PersistableChunkSchema, {
    decode: SchemaGetter.transform<PersistableChunkV2, Schema.Schema.Type<typeof CHUNK_STRUCT_V2>>((chunk) => chunk),
    encode: SchemaGetter.transform<Schema.Schema.Type<typeof CHUNK_STRUCT_V2>, PersistableChunkV2>((chunk) => ({
      biomes: chunk.biomes,
      blocks: chunk.blocks,
      coord: chunk.coord,
      endFeatureIds: chunk.endFeatureIds ?? [],
      endFeatureMarkers: chunk.endFeatureMarkers ?? [],
      naturalStructureIds: chunk.naturalStructureIds ?? [],
      naturalStructureMarkers: chunk.naturalStructureMarkers ?? [],
    })),
  }),
)

/**
 * The wire shape, DERIVED from the struct rather than transcribed beside it.
 * See this file's header on why only the decoded side is annotated.
 */
export type ChunkEncodedV2 = Schema.Codec.Encoded<typeof CHUNK_STRUCT_V2>

/**
 * The annotation pins the accepted decoded domain to `PersistableChunkV2`.
 *
 * `ChunkEncodedV2` is read off `CHUNK_STRUCT_V2` above, so naming it here asserts
 * nothing about the encoded side and cannot fail for a spelling reason. What it
 * does assert is the half with an independent definition: every value remains
 * a `Chunk`, with natural-structure metadata accepted when present.
 */
export const CHUNK_SCHEMA_V2: Schema.Codec<PersistableChunkV2, ChunkEncodedV2> = withChunkPayloadByteLimit(ChunkSchemaV2)

/**
 * Version 2, the widened block buffer without block states, kept as a READ path
 * that `application/chunk-persistence.ts` dispatches to.
 *
 * Light is deliberately absent. `src/domain/light.ts` owns two grids and neither is
 * persisted — mc-save's DN-6 records that the reference recomputed them on load
 * (`chunk-manager-ops-storage.ts:61`) and that decision is kept: the grids are a
 * pure function of the blocks, and a persisted derivative is a second source of
 * truth that can disagree with the first.
 */
/**
 * The v2 format's version is a fixed wire identity, not a computed value.
 */
const CHUNK_FORMAT_V2_VERSION = 2

export const CHUNK_FORMAT_V2: SaveFormat<PersistableChunkV2, ChunkEncodedV2> = Result.getOrThrow(defineFormat({
  name: CHUNK_FORMAT_NAME,
  schema: CHUNK_SCHEMA_V2,
  version: CHUNK_FORMAT_V2_VERSION,
}))

/**
 * The pre-widening domain shape: `PersistableChunk` with `blocks` narrowed
 * back to the `Uint8Array` a v1 save actually decodes to.
 */
type PersistableChunkV1 = Omit<PersistableChunk, 'blocks' | 'blockStates'> & { readonly blocks: Uint8Array }

const PersistableChunkV1Schema = Schema.declare(
  (value: unknown): value is PersistableChunkV1 => typeof value === 'object' && value !== null,
)

const ChunkSchemaV1 = CHUNK_STRUCT_V1.pipe(
  Schema.decodeTo(PersistableChunkV1Schema, {
    decode: SchemaGetter.transform<PersistableChunkV1, Schema.Schema.Type<typeof CHUNK_STRUCT_V1>>((chunk) => chunk),
    encode: SchemaGetter.transform<Schema.Schema.Type<typeof CHUNK_STRUCT_V1>, PersistableChunkV1>((chunk) => ({
      biomes: chunk.biomes,
      blocks: chunk.blocks,
      coord: chunk.coord,
      endFeatureIds: chunk.endFeatureIds ?? [],
      endFeatureMarkers: chunk.endFeatureMarkers ?? [],
      naturalStructureIds: chunk.naturalStructureIds ?? [],
      naturalStructureMarkers: chunk.naturalStructureMarkers ?? [],
    })),
  }),
)

export type ChunkEncodedV1 = Schema.Codec.Encoded<typeof CHUNK_STRUCT_V1>

const CHUNK_SCHEMA_V1: Schema.Codec<PersistableChunkV1, ChunkEncodedV1> = withChunkPayloadByteLimit(ChunkSchemaV1)

/**
 * Version 1, the pre-widening format, kept forever as a READ path.
 *
 * Never used with `encodeSave`/`saveTo` — nothing in this package writes a v1
 * envelope again. `application/chunk-persistence.ts` hands this to mc-save's
 * `loadFrom` only when a stored envelope's own `version` field names 1, then
 * materializes the result with `migrateChunkV1ToV3` before handing it to a caller
 * that only ever sees the current `Chunk` shape.
 */
export const CHUNK_FORMAT_V1: SaveFormat<PersistableChunkV1, ChunkEncodedV1> = Result.getOrThrow(defineFormat({
  name: CHUNK_FORMAT_NAME,
  schema: CHUNK_SCHEMA_V1,
  version: FIRST_VERSION,
}))

/**
 * The upgrade `application/chunk-persistence.ts` applies to a v1 record, which
 * has no migration on `CHUNK_FORMAT`. A v1 block id is a byte,
 * 0-255 — already inside `[0, BLOCK_ID_MAX]` — so widening the container
 * loses nothing: every legacy id is representable as itself in the v3 range.
 */
export const migrateChunkV1ToV3 = (
  chunk: PersistableChunkV1,
): Result.Result<PersistableChunkWithStates, BlockStateCodecFailure> => {
  const blocks = Uint16Array.from(chunk.blocks)
  return Result.map(defaultBlockStatesFor(blocks), (blockStates) => ({
    ...chunk,
    blockStates,
    blocks,
  }))
}

const BITS_PER_BYTE = 8
const CHUNK_STATE_ELEMENT_BYTES = BLOCK_STATE_ENCODING_BITS / BITS_PER_BYTE

/** Pack kernel state codes explicitly so the wire byte order is host-independent. */
export const packBlockStatesV3 = (blockStates: Uint32Array): Uint8Array => {
  const bytes = new Uint8Array(blockStates.length * CHUNK_STATE_ELEMENT_BYTES)
  const view = new DataView(bytes.buffer)
  for (const [index, code] of blockStates.entries()) {
    view.setUint32(index * CHUNK_STATE_ELEMENT_BYTES, code, true)
  }
  return bytes
}

const unpackBlockStatesV3 = (bytes: Uint8Array): Uint32Array => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const blockStates = new Uint32Array(bytes.length / CHUNK_STATE_ELEMENT_BYTES)
  return blockStates.map((_unused, cellIndex) => view.getUint32(cellIndex * CHUNK_STATE_ELEMENT_BYTES, true))
}

export type ChunkIntegritySection = 'blocks' | 'blockStates' | 'biomes' | 'structureMarkers'

export type ChunkIntegrityFailure = Readonly<{
  readonly _tag: 'ChunkIntegrityFailure'
  readonly reason: 'byte-length-mismatch' | 'checksum-mismatch'
  readonly section: ChunkIntegritySection
}>

type ChunkSectionIntegrity = Readonly<{ readonly byteLength: number; readonly checksum: string }>
type ChunkIntegrityMetadata = Readonly<{
  readonly algorithm: 'fnv1a32'
  readonly sections: Readonly<Record<ChunkIntegritySection, ChunkSectionIntegrity>>
}>

const ChunkChecksumSchema = Schema.String.pipe(
  Schema.check(Schema.makeFilter((checksum: string) => {
    if (checksum.length <= FNV1A32_CHECKSUM_LENGTH) {
      return
    }
    return `expected at most ${String(FNV1A32_CHECKSUM_LENGTH)} checksum characters, received ${String(checksum.length)}`
  })),
)
const ChunkSectionIntegritySchema = Schema.Struct({ byteLength: Schema.Number, checksum: ChunkChecksumSchema })
const ChunkIntegritySchema: Schema.Codec<ChunkIntegrityMetadata, ChunkIntegrityMetadata> = Schema.Struct({
  algorithm: Schema.Literal('fnv1a32'),
  sections: Schema.Struct({
    biomes: ChunkSectionIntegritySchema,
    blockStates: ChunkSectionIntegritySchema,
    blocks: ChunkSectionIntegritySchema,
    structureMarkers: ChunkSectionIntegritySchema,
  }),
})

const FNV1A32_OFFSET_BASIS = 0x811c9dc5
const FNV1A32_PRIME = 0x01000193
const HEX_RADIX = 16
const HEX_PADDING = '0'
const CHARACTER_INDEX = 0
const UTF16_HEX_WIDTH = 4
const ORDER_BEFORE = -1
const ORDER_AFTER = 1
const ZERO = 0
const ONE = 1
const checksumOf = (bytes: Uint8Array): string => {
  let hash = FNV1A32_OFFSET_BASIS
  for (const byte of bytes) {
    // oxlint-disable-next-line no-bitwise -- FNV-1a is defined over bytes.
    hash = Math.imul(hash ^ byte, FNV1A32_PRIME) >>> ZERO
  }
  return hash.toString(HEX_RADIX).padStart(FNV1A32_CHECKSUM_LENGTH, HEX_PADDING)
}

type CanonicalJsonScalar = null | string | number | boolean
interface CanonicalJsonArray extends ReadonlyArray<CanonicalJsonValue> {}
interface CanonicalJsonObject {
  readonly [key: string]: CanonicalJsonValue
}
type CanonicalJsonValue = CanonicalJsonScalar | CanonicalJsonArray | CanonicalJsonObject

const canonicalJsonString = (value: string): string =>
  JSON.stringify(value).replace(/[\u007f-\uffff]/g, (character) =>
    `\\u${character.charCodeAt(CHARACTER_INDEX).toString(HEX_RADIX).padStart(UTF16_HEX_WIDTH, HEX_PADDING)}`,
  )

const canonicalJsonObjectText = (
  value: CanonicalJsonObject,
  stringifyValue: (value: CanonicalJsonValue) => string,
): string => {
  const entries = Object.entries(value).sort(([left], [right]) => {
    if (left < right) {
      return ORDER_BEFORE
    }
    // Object.entries has unique keys, so its comparator never sees equality.
    return ORDER_AFTER
  })
  return `{${entries.map(([key, entry]) => `${canonicalJsonString(key)}:${stringifyValue(entry)}`).join(',')}}`
}

const canonicalJsonScalarText = (value: CanonicalJsonScalar): string => {
  if (typeof value === 'string') {
    return canonicalJsonString(value)
  }
  if (value === null) {
    return 'null'
  }
  if (typeof value === 'boolean') {
    return value.toString()
  }
  if (Number.isFinite(value)) {
    return String(value)
  }
  return 'null'
}

const isCanonicalJsonObject = (value: CanonicalJsonValue): value is CanonicalJsonObject =>
  !Array.isArray(value) && typeof value === 'object' && value !== null
const isCanonicalJsonArray = (value: CanonicalJsonValue): value is CanonicalJsonArray => Array.isArray(value)

const canonicalJsonText = (value: CanonicalJsonValue): string => {
  if (isCanonicalJsonArray(value)) {
    return `[${value.map((entry) => canonicalJsonText(entry)).join(',')}]`
  }
  if (isCanonicalJsonObject(value)) {
    return canonicalJsonObjectText(value, canonicalJsonText)
  }
  return canonicalJsonScalarText(value)
}

const canonicalJsonBytes = (value: CanonicalJsonValue): Uint8Array => {
  const text = canonicalJsonText(value)
  const bytes = new Uint8Array(text.length)
  for (let index = ZERO; index < text.length; index += ONE) {
    bytes[index] = text.charCodeAt(index)
  }
  return bytes
}

const sectionIntegrityFor = (bytes: Uint8Array): ChunkSectionIntegrity => ({
  byteLength: bytes.length,
  checksum: checksumOf(bytes),
})

export type ChunkIntegrityContent = Readonly<Pick<ChunkStructV3Type,
  'biomes' | 'blockStates' | 'blocks' | 'endFeatureIds' | 'endFeatureMarkers' | 'naturalStructureIds' | 'naturalStructureMarkers'
>>

export const chunkIntegrityMetadataFor = (chunk: ChunkIntegrityContent): ChunkIntegrityMetadata => ({
  algorithm: 'fnv1a32',
  sections: {
    biomes: sectionIntegrityFor(canonicalJsonBytes(chunk.biomes)),
    blockStates: sectionIntegrityFor(packBlockStatesV3(chunk.blockStates)),
    blocks: sectionIntegrityFor(packBlocksV2(chunk.blocks)),
    structureMarkers: sectionIntegrityFor(canonicalJsonBytes([
      chunk.endFeatureIds,
      chunk.endFeatureMarkers,
      chunk.naturalStructureIds,
      chunk.naturalStructureMarkers,
    ])),
  },
})

const chunkIntegrityFailureFor = (
  chunk: ChunkIntegrityContent & Readonly<{ readonly integrity: ChunkIntegrityMetadata }>,
): Option.Option<ChunkIntegrityFailure> => {
  const actual = chunkIntegrityMetadataFor(chunk).sections
  for (const section of ['blocks', 'blockStates', 'biomes', 'structureMarkers'] as const) {
    const expected = chunk.integrity.sections[section]
    const received = actual[section]
    if (expected.byteLength !== received.byteLength) {
      return Option.some({
        _tag: 'ChunkIntegrityFailure',
        reason: 'byte-length-mismatch',
        section,
      })
    }
    if (expected.checksum !== received.checksum) {
      return Option.some({
        _tag: 'ChunkIntegrityFailure',
        reason: 'checksum-mismatch',
        section,
      })
    }
  }
  return Option.none()
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const isChunkIntegrityFailure = (value: unknown): value is ChunkIntegrityFailure => {
  if (!isRecord(value)) {
    return false
  }
  return value['_tag'] === 'ChunkIntegrityFailure' &&
    (value['section'] === 'blocks' || value['section'] === 'blockStates' || value['section'] === 'biomes' || value['section'] === 'structureMarkers') &&
    (value['reason'] === 'byte-length-mismatch' || value['reason'] === 'checksum-mismatch')
}

const schemaIssueChildren = (issue: Record<string, unknown>): ReadonlyArray<unknown> => {
  const children: Array<unknown> = []
  if ('issue' in issue) {
    children.push(issue['issue'])
  }
  if (Array.isArray(issue['issues'])) {
    children.push(...issue['issues'])
  }
  return children
}

const chunkIntegrityFailureFromIssue = (issue: unknown): Option.Option<ChunkIntegrityFailure> => {
  const pendingIssues: Array<unknown> = [issue]
  while (pendingIssues.length > ZERO) {
    const current = pendingIssues.pop()
    if (isRecord(current)) {
      if (isChunkIntegrityFailure(current['input'])) {
        return Option.some(current['input'])
      }
      pendingIssues.push(...schemaIssueChildren(current))
    }
  }
  return Option.none()
}

/** Extract a section-specific failure wrapped by mc-save's typed decode error. */
export const chunkIntegrityFailureFromSaveDecodeError = (
  error: SaveDecodeError,
): Option.Option<ChunkIntegrityFailure> => {
  if (!Schema.isSchemaError(error.cause)) {
    return Option.none()
  }
  return chunkIntegrityFailureFromIssue(error.cause.issue)
}

const Uint32ArraySchema = Schema.declare(
  (value: unknown): value is Uint32Array => value instanceof Uint32Array,
)

const ChunkBlockStatesSchema = chunkBase64BytesSchema(
  CHUNK_VOLUME * CHUNK_STATE_ELEMENT_BYTES,
  'block-state',
).pipe(
  Schema.decodeTo(Uint32ArraySchema, {
    decode: SchemaGetter.transform<Uint32Array, Uint8Array>(unpackBlockStatesV3),
    encode: SchemaGetter.transform<Uint8Array, Uint32Array>(packBlockStatesV3),
  }),
)

type ChunkStructV3Type = {
  readonly biomes: ReadonlyArray<ChunkBiomeType>
  readonly blockStateCodecVersion: typeof BLOCK_STATE_CODEC_VERSION
  readonly blockStates: Uint32Array
  readonly blocks: Uint16Array
  readonly coord: Chunk['coord']
  readonly endFeatureIds: ReadonlyArray<string>
  readonly endFeatureMarkers: ReadonlyArray<EndFeatureMarker>
  readonly integrity: ChunkIntegrityMetadata
  readonly naturalStructureIds: ReadonlyArray<string>
  readonly naturalStructureMarkers: ReadonlyArray<AppliedNaturalStructureMarker>
}

const CHUNK_STRUCT_V3_BASE: Schema.Codec<ChunkStructV3Type, {
  readonly biomes: ReadonlyArray<ChunkBiomeType>
  readonly blockStateCodecVersion: typeof BLOCK_STATE_CODEC_VERSION
  readonly blockStates: string
  readonly blocks: string
  readonly coord: { readonly cx: number; readonly cz: number }
  readonly endFeatureIds?: ReadonlyArray<string> | undefined
  readonly endFeatureMarkers?: ReadonlyArray<EndFeatureMarkerEncoded> | undefined
  readonly integrity: ChunkIntegrityMetadata
  readonly naturalStructureIds?: ReadonlyArray<string> | undefined
  readonly naturalStructureMarkers?: ReadonlyArray<AppliedNaturalStructureMarkerEncoded> | undefined
}> = Schema.Struct({
  biomes: ChunkBiomesSchema,
  blockStateCodecVersion: Schema.Literal(BLOCK_STATE_CODEC_VERSION),
  blockStates: ChunkBlockStatesSchema,
  blocks: ChunkBlocksSchema,
  coord: ChunkCoordSchema,
  endFeatureIds: boundedArray(ChunkMetadataIdSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  endFeatureMarkers: boundedArray(EndFeatureMarkerSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  integrity: ChunkIntegritySchema,
  naturalStructureIds: boundedArray(ChunkMetadataIdSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  naturalStructureMarkers: boundedArray(AppliedNaturalStructureMarkerSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
})

type ChunkCells = Readonly<{ readonly blocks: Uint16Array; readonly blockStates: Uint32Array }>

const NO_BLOCK_ID = -1

/** Decode each distinct block and state pair once; a repeat of the previous cell costs two comparisons. */
const blockStateChecker = () => {
  const validatedCodesByBlockId = new Map<number, Set<number | undefined>>()
  const checkPair = (blockIdValue: number, stateCode: number | undefined): Option.Option<string> => {
    const validatedCodes = validatedCodesByBlockId.get(blockIdValue) ?? new Set<number | undefined>()
    if (validatedCodes.has(stateCode)) {
      return Option.none()
    }
    const decoded = decodeBlockState(BlockId(blockIdValue), stateCode)
    if (Result.isFailure(decoded)) {
      return Option.some(decoded.failure.reason)
    }
    validatedCodesByBlockId.set(blockIdValue, validatedCodes.add(stateCode))
    return Option.none()
  }
  let previousBlockId = NO_BLOCK_ID
  let previousStateCode: number | undefined = ZERO
  return (blockIdValue: number, stateCode: number | undefined): Option.Option<string> => {
    if (blockIdValue === previousBlockId && stateCode === previousStateCode) {
      return Option.none()
    }
    previousBlockId = blockIdValue
    previousStateCode = stateCode
    return checkPair(blockIdValue, stateCode)
  }
}

const validateBlockStates = ({ blocks, blockStates }: ChunkCells): Schema.FilterOutput => {
  const failureFor = blockStateChecker()
  for (let cellIndex = ZERO; cellIndex < blocks.length; cellIndex += ONE) {
    const failure = failureFor(readBlock(blocks, cellIndex), blockStates[cellIndex])
    if (Option.isSome(failure)) {
      return `invalid block state at cell ${String(cellIndex)}: ${failure.value}`
    }
  }
  return true
}

const validateV3Integrity = (
  chunk: ChunkStructV3Type,
  _ast: SchemaAST.AST,
  options: SchemaAST.ParseOptions,
): Schema.FilterOutput => {
  const failure = chunkIntegrityFailureFor(chunk)
  if (Option.isNone(failure)) {
    return true
  }
  return new SchemaIssue.InvalidValue(
    { message: `chunk integrity ${failure.value.reason} in ${failure.value.section} section` },
    failure.value,
    { ...options, reportInput: true },
  )
}

const CHUNK_STRUCT_V3: Schema.Codec<
  ChunkStructV3Type,
  Schema.Codec.Encoded<typeof CHUNK_STRUCT_V3_BASE>
> = CHUNK_STRUCT_V3_BASE.pipe(
  Schema.check(Schema.makeFilter(validateV3Integrity)),
  Schema.check(Schema.makeFilter(validateBlockStates)),
)

type PersistableChunkWithStates = ChunkWithBlockStates &
  Partial<Pick<EndFeatureChunk, 'endFeatureIds' | 'endFeatureMarkers'>> &
  Partial<Pick<NaturalStructureChunk, 'naturalStructureIds' | 'naturalStructureMarkers'>>

// The decode direction always has states; the encode transform below also
// Accepts a raw generated chunk and materializes omitted defaults.
const PersistableChunkWithStatesSchema = Schema.declare(
  (value: unknown): value is PersistableChunkWithStates => {
    if (
      typeof value !== 'object' ||
      value === null ||
      !('blocks' in value) ||
      !(value.blocks instanceof Uint16Array)
    ) {
      return false
    }
    if (!('blockStates' in value)) {
      return true
    }
    if (value.blockStates === null) {
      return false
    }
    return Option.match(Option.fromNullishOr(value.blockStates), {
      onNone: () => true,
      onSome: (states) => states instanceof Uint32Array,
    })
  },
)

const blockStatesForEncoding = (
  chunk: PersistableChunkWithStates,
): Result.Result<Uint32Array, BlockStateCodecFailure> =>
  Option.match(Option.fromNullishOr(chunk.blockStates), {
    onNone: () => defaultBlockStatesFor(chunk.blocks),
    onSome: (blockStates) => Result.succeed(blockStates),
  })

const ChunkSchemaV3 = CHUNK_STRUCT_V3.pipe(
  Schema.decodeTo(PersistableChunkWithStatesSchema, {
    decode: SchemaGetter.transform<PersistableChunkWithStates, ChunkStructV3Type>((chunk) => ({
      biomes: chunk.biomes,
      blockStates: chunk.blockStates,
      blocks: chunk.blocks,
      coord: chunk.coord,
      endFeatureIds: chunk.endFeatureIds,
      endFeatureMarkers: chunk.endFeatureMarkers,
      naturalStructureIds: chunk.naturalStructureIds,
      naturalStructureMarkers: chunk.naturalStructureMarkers,
    })),
    encode: SchemaGetter.transformEffect<ChunkStructV3Type, PersistableChunkWithStates>((chunk, options) => {
      const defaultStates = blockStatesForEncoding(chunk)
      if (Result.isFailure(defaultStates)) {
        return Effect.fail(new SchemaIssue.InvalidValue({
          message: `cannot materialize default block states: ${defaultStates.failure.reason}`,
        }, chunk, options))
      }
      const encodedChunk: Omit<ChunkStructV3Type, 'integrity'> = {
        biomes: chunk.biomes,
        blockStateCodecVersion: BLOCK_STATE_CODEC_VERSION,
        blockStates: defaultStates.success,
        blocks: chunk.blocks,
        coord: chunk.coord,
        endFeatureIds: chunk.endFeatureIds ?? [],
        endFeatureMarkers: chunk.endFeatureMarkers ?? [],
        naturalStructureIds: chunk.naturalStructureIds ?? [],
        naturalStructureMarkers: chunk.naturalStructureMarkers ?? [],
      }
      return Effect.succeed({ ...encodedChunk, integrity: chunkIntegrityMetadataFor(encodedChunk) })
    }),
  }),
)

export type ChunkEncodedV3 = Schema.Codec.Encoded<typeof CHUNK_STRUCT_V3>

export const CHUNK_SCHEMA_V3: Schema.Codec<PersistableChunkWithStates, ChunkEncodedV3> = withChunkPayloadByteLimit(ChunkSchemaV3)

const CHUNK_FORMAT_V3_VERSION = 3

/** Version 3: whole base64 buffers with section checksums, kept as a READ path. */
export const CHUNK_FORMAT_V3: SaveFormat<PersistableChunkWithStates, ChunkEncodedV3> = Result.getOrThrow(defineFormat({
  name: CHUNK_FORMAT_NAME,
  schema: CHUNK_SCHEMA_V3,
  version: CHUNK_FORMAT_V3_VERSION,
}))

const chunkRunsSchema = <Cells extends CellBuffer>(
  cellsSchema: Schema.Codec<Cells, Cells>,
  allocate: () => Cells,
  label: string,
) => boundedBase64BytesSchema(CHUNK_VOLUME * runBytesFor(allocate().BYTES_PER_ELEMENT)).pipe(
  Schema.decodeTo(cellsSchema, {
    decode: SchemaGetter.transformEffect<Cells, Uint8Array>((bytes, options) => {
      const cells = unpackRuns(bytes, allocate(), label)
      if (Result.isFailure(cells)) {
        return Effect.fail(new SchemaIssue.InvalidValue({ message: cells.failure }, bytes, options))
      }
      return Effect.succeed(cells.success)
    }),
    encode: SchemaGetter.transformEffect<Uint8Array, Cells>((cells, options) => {
      if (cells.length !== CHUNK_VOLUME) {
        return Effect.fail(new SchemaIssue.InvalidValue({
          message: `expected ${String(CHUNK_VOLUME)} ${label} cells, received ${String(cells.length)}`,
        }, cells, options))
      }
      return Effect.succeed(packRuns(cells))
    }),
  }),
)

type ChunkStructV4Type = Omit<ChunkStructV3Type, 'integrity'>

// No section checksums: mc-save seals the whole payload and verifies it on load.
const CHUNK_STRUCT_V4_BASE: Schema.Codec<ChunkStructV4Type, {
  readonly biomes: ReadonlyArray<ChunkBiomeType>
  readonly blockStateCodecVersion: typeof BLOCK_STATE_CODEC_VERSION
  readonly blockStates: string
  readonly blocks: string
  readonly coord: { readonly cx: number; readonly cz: number }
  readonly endFeatureIds?: ReadonlyArray<string> | undefined
  readonly endFeatureMarkers?: ReadonlyArray<EndFeatureMarkerEncoded> | undefined
  readonly naturalStructureIds?: ReadonlyArray<string> | undefined
  readonly naturalStructureMarkers?: ReadonlyArray<AppliedNaturalStructureMarkerEncoded> | undefined
}> = Schema.Struct({
  biomes: ChunkBiomesSchema,
  blockStateCodecVersion: Schema.Literal(BLOCK_STATE_CODEC_VERSION),
  blockStates: chunkRunsSchema(Uint32ArraySchema, () => new Uint32Array(CHUNK_VOLUME), 'block-state'),
  blocks: chunkRunsSchema(Uint16ArraySchema, () => new Uint16Array(CHUNK_VOLUME), 'block'),
  coord: ChunkCoordSchema,
  endFeatureIds: boundedArray(ChunkMetadataIdSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  endFeatureMarkers: boundedArray(EndFeatureMarkerSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  naturalStructureIds: boundedArray(ChunkMetadataIdSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  naturalStructureMarkers: boundedArray(AppliedNaturalStructureMarkerSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
})

const CHUNK_STRUCT_V4: Schema.Codec<
  ChunkStructV4Type,
  Schema.Codec.Encoded<typeof CHUNK_STRUCT_V4_BASE>
> = CHUNK_STRUCT_V4_BASE.pipe(Schema.check(Schema.makeFilter(validateBlockStates)))

const ChunkSchemaV4 = CHUNK_STRUCT_V4.pipe(
  Schema.decodeTo(PersistableChunkWithStatesSchema, {
    decode: SchemaGetter.transform<PersistableChunkWithStates, ChunkStructV4Type>((chunk) => ({
      biomes: chunk.biomes,
      blockStates: chunk.blockStates,
      blocks: chunk.blocks,
      coord: chunk.coord,
      endFeatureIds: chunk.endFeatureIds,
      endFeatureMarkers: chunk.endFeatureMarkers,
      naturalStructureIds: chunk.naturalStructureIds,
      naturalStructureMarkers: chunk.naturalStructureMarkers,
    })),
    encode: SchemaGetter.transformEffect<ChunkStructV4Type, PersistableChunkWithStates>((chunk, options) => {
      const defaultStates = blockStatesForEncoding(chunk)
      if (Result.isFailure(defaultStates)) {
        return Effect.fail(new SchemaIssue.InvalidValue({
          message: `cannot materialize default block states: ${defaultStates.failure.reason}`,
        }, chunk, options))
      }
      return Effect.succeed({
        biomes: chunk.biomes,
        blockStateCodecVersion: BLOCK_STATE_CODEC_VERSION,
        blockStates: defaultStates.success,
        blocks: chunk.blocks,
        coord: chunk.coord,
        endFeatureIds: chunk.endFeatureIds ?? [],
        endFeatureMarkers: chunk.endFeatureMarkers ?? [],
        naturalStructureIds: chunk.naturalStructureIds ?? [],
        naturalStructureMarkers: chunk.naturalStructureMarkers ?? [],
      })
    }),
  }),
)

/** The v4 wire shape: run-length encoded block and state buffers. */
export type ChunkEncoded = Schema.Codec.Encoded<typeof CHUNK_STRUCT_V4>

export const CHUNK_SCHEMA: Schema.Codec<PersistableChunkWithStates, ChunkEncoded> =
  withChunkPayloadByteLimit(ChunkSchemaV4, MAX_RUN_LENGTH_PAYLOAD_BYTES)

const CHUNK_MIGRATION_V3 = Result.getOrThrow(defineFormatMigration({
  fromVersion: CHUNK_FORMAT_V3_VERSION,
  migrate: Schema.encodeSync(CHUNK_SCHEMA),
  schema: CHUNK_SCHEMA_V3,
}))

export const CHUNK_FORMAT: SaveFormat<PersistableChunkWithStates, ChunkEncoded> = Result.getOrThrow(defineFormat({
  migrations: [CHUNK_MIGRATION_V3],
  name: CHUNK_FORMAT_NAME,
  schema: CHUNK_SCHEMA,
  version: 4,
}))

/** V2 had no state array, so migration derives each block's kernel default. */
export const migrateChunkV2ToV3 = (
  chunk: PersistableChunkV2,
): Result.Result<PersistableChunkWithStates, BlockStateCodecFailure> =>
  Result.map(defaultBlockStatesFor(chunk.blocks), (blockStates) => ({ ...chunk, blockStates }))
