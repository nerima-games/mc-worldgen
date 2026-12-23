import { describe, expect, it } from '@effect/vitest'
import { Option, Result } from 'effect'
import { blockIdOf, chunkKeyOf, type BlockId, type ChunkCoord } from '@nerima-games/mc-kernel'
import { BLOCK } from '../src/domain/biome'
import { emptyBlockStates, emptyBlocks, type ChunkWithBlockStates } from '../src/domain/chunk'
import { blockIndex, CHUNK_HEIGHT, CHUNK_SIZE_XZ } from '../src/domain/constants'
import {
  drained,
  emptyChunkStoreState,
  lightAt,
  prepareBlockWrites,
  publishPreparedBlockWrite,
  subscribed,
  withBlockAt,
  withChunk,
  type ChunkStoreState,
  type SubscriberId,
} from '../src/domain/chunk-store-state'
import { blockAxis, validatedBlockPosition as blockPosition, validatedChunkCoord as chunkCoord } from './fixtures/validated-inputs'

const TORCH = Option.getOrThrow(blockIdOf('torch'))
const GAP_Y = 5
const CEILING_Y = 8

type Wall = (x: number, z: number) => boolean

const NO_WALL: Wall = () => false

/** Solid stone with one air layer at `GAP_Y`, so block light travels across chunks and nothing else is lit. */
const layeredChunk = (coord: ChunkCoord, wall: Wall = NO_WALL): ChunkWithBlockStates => {
  const blocks = emptyBlocks()
  for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
    for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
      for (let y = 0; y <= CEILING_Y; y += 1) {
        if (y !== GAP_Y || wall(x, z)) blocks[blockIndex(x, y, z)] = BLOCK.STONE
      }
    }
  }
  return {
    coord,
    blocks,
    blockStates: emptyBlockStates(),
    biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'PLAINS' as const),
  }
}

const at = (x: number, y: number, z: number) => blockPosition(blockAxis(x), y, blockAxis(z))

const full = (cx: number, cz: number) => ({
  ...chunkCoord(cx, cz),
  min: [0, 0, 0],
  max: [CHUNK_SIZE_XZ, CHUNK_HEIGHT, CHUNK_SIZE_XZ],
})

const box = (cx: number, cz: number, x: number, y: number, z: number) => ({
  ...chunkCoord(cx, cz),
  min: [x, y, z],
  max: [x + 1, y + 1, z + 1],
})

type Fixture = readonly [SubscriberId, ChunkStoreState]

const worldOf = (...coords: ReadonlyArray<readonly [number, number]>): Fixture => {
  const [id, initial] = subscribed(emptyChunkStoreState)
  const loaded = coords.reduce((state, [cx, cz]) => withChunk(state, layeredChunk(chunkCoord(cx, cz))), initial)
  return [id, drained(loaded, id)[1]]
}

const blockLightAt = (state: ChunkStoreState, x: number, y: number, z: number): number => {
  const [reading] = Result.getOrThrow(lightAt(state, at(x, y, z)))
  if (reading._tag !== 'Light') throw new Error(reading._tag)
  return reading.block
}

/** Fill the light cache for every resident chunk, as a consumer reading light does. */
const lit = ([id, state]: Fixture): Fixture => [id, Result.getOrThrow(lightAt(state, at(0, GAP_Y, 0)))[1]]

const write = ([id, state]: Fixture, x: number, y: number, z: number, block: BlockId) => {
  const [, next] = Result.getOrThrow(withBlockAt(state, at(x, y, z), block))
  const [batch, after] = drained(next, id)
  const changed = [...batch.changed].sort((left, right) => chunkKeyOf(left).localeCompare(chunkKeyOf(right)))
  return { changed, state: after, fixture: [id, after] as Fixture }
}

describe('chunks dirtied by a block write', () => {
  it('dirties a neighbour whose block light changed although the write is not on the boundary', () => {
    const { changed, state } = write(lit(worldOf([0, 0], [1, 0])), 14, GAP_Y, 8, TORCH)

    expect(changed).toStrictEqual([box(0, 0, 14, GAP_Y, 8), full(1, 0)])
    expect(blockLightAt(state, 16, GAP_Y, 8)).toBe(12)
  })

  it('dirties a diagonal chunk that the new light reaches, and not one out of reach', () => {
    const { changed } = write(lit(worldOf([0, 0], [1, 0], [0, 1], [1, 1], [2, 0])), 14, GAP_Y, 14, TORCH)

    expect(changed).toStrictEqual([box(0, 0, 14, GAP_Y, 14), full(0, 1), full(1, 0), full(1, 1)])
  })

  it('dirties the neighbour again when the light is removed', () => {
    const placed = write(lit(worldOf([0, 0], [1, 0])), 14, GAP_Y, 8, TORCH)
    const removed = write(placed.fixture, 14, GAP_Y, 8, BLOCK.AIR)

    expect(removed.changed).toStrictEqual([box(0, 0, 14, GAP_Y, 8), full(1, 0)])
    expect(blockLightAt(removed.state, 16, GAP_Y, 8)).toBe(0)
  })

  it.each([
    ['cold', (fixture: Fixture) => fixture],
    ['warm', lit],
  ])('dirties the neighbour across a boundary face with a %s light cache', (_, prepare) => {
    const world = prepare(worldOf([0, 0], [-1, 0], [0, -1], [1, 0]))

    expect(write(world, 0, 2, 0, BLOCK.DIRT).changed).toStrictEqual([full(-1, 0), full(0, -1), box(0, 0, 0, 2, 0)])
  })

  it.each([
    ['cold', (fixture: Fixture) => fixture],
    ['warm', lit],
  ])('dirties only the written chunk for a central write with a %s light cache', (_, prepare) => {
    const world = prepare(worldOf([0, 0], [-1, 0], [0, -1], [1, 0], [0, 1]))

    expect(write(world, 8, 2, 8, BLOCK.DIRT).changed).toStrictEqual([box(0, 0, 8, 2, 8)])
  })

  /** A neighbour whose column facing the written chunk is stone, so its own grid cannot change. */
  const walledWorld = (cx: number, cz: number, wall: Wall): Fixture => {
    const [id, state] = worldOf([0, 0])
    return lit([id, drained(withChunk(state, layeredChunk(chunkCoord(cx, cz), wall)), id)[1]])
  }

  it.each([
    { side: 'xNeg', cx: -1, cz: 0, x: 3, z: 8, wall: ((x) => x === 15) as Wall },
    { side: 'xPos', cx: 1, cz: 0, x: 12, z: 8, wall: ((x) => x === 0) as Wall },
    { side: 'zNeg', cx: 0, cz: -1, x: 8, z: 3, wall: ((_, z) => z === 15) as Wall },
    { side: 'zPos', cx: 0, cz: 1, x: 8, z: 12, wall: ((_, z) => z === 0) as Wall },
  ])('dirties the $side neighbour, whose boundary faces sample the changed block light', ({ cx, cz, x, z, wall }) => {
    const world = walledWorld(cx, cz, wall)
    const neighbourBefore = world[1].lights.get(chunkKeyOf(chunkCoord(cx, cz)))

    const { changed, state } = write(world, x, GAP_Y, z, TORCH)

    expect(changed.map(chunkKeyOf)).toStrictEqual([chunkKeyOf(chunkCoord(0, 0)), chunkKeyOf(chunkCoord(cx, cz))].sort((left, right) => left.localeCompare(right)))
    expect(state.lights.get(chunkKeyOf(chunkCoord(cx, cz)))).toStrictEqual(neighbourBefore)
  })

  it('dirties the neighbour whose boundary faces sample newly admitted sky light', () => {
    const dug = write(walledWorld(1, 0, (x) => x === 0), 12, CEILING_Y, 8, BLOCK.AIR)
    const deeper = write(dug.fixture, 12, CEILING_Y - 1, 8, BLOCK.AIR)

    expect(write(deeper.fixture, 12, GAP_Y + 1, 8, BLOCK.AIR).changed).toStrictEqual([box(0, 0, 12, GAP_Y + 1, 8), full(1, 0)])
  })

  it('leaves a walled neighbour alone when the light does not reach the shared face', () => {
    const { changed } = write(walledWorld(1, 0, (x) => x === 0), 1, GAP_Y, 8, TORCH)

    expect(changed).toStrictEqual([box(0, 0, 1, GAP_Y, 8)])
  })

  it('drops and dirties cached chunks within light reach when the cache is partial', () => {
    const [id, cached] = lit(worldOf([0, 0], [1, 0], [3, 0]))
    const partial = drained(withChunk(cached, layeredChunk(chunkCoord(9, 9))), id)[1]

    const { changed, state } = write([id, partial], 14, GAP_Y, 8, TORCH)

    expect(changed).toStrictEqual([box(0, 0, 14, GAP_Y, 8), full(1, 0)])
    expect(state.lights.has(chunkKeyOf(chunkCoord(3, 0)))).toBe(true)
    expect(blockLightAt(state, 16, GAP_Y, 8)).toBe(12)
  })

  it('applies the same rule to a published batch', () => {
    const [id, state] = lit(worldOf([0, 0], [1, 0]))
    const prepared = prepareBlockWrites(state, [
      { position: at(14, GAP_Y, 8), block: TORCH },
      { position: at(8, 2, 8), block: BLOCK.DIRT },
    ])
    if (prepared._tag !== 'Prepared') throw new Error(prepared.error._tag)
    const [batch] = drained(Result.getOrThrow(publishPreparedBlockWrite(state, prepared.candidate)), id)

    expect(batch.changed.map(chunkKeyOf)).toStrictEqual(['0,0', '1,0'])
    expect(batch.changed[1]).toStrictEqual(full(1, 0))
  })
})
