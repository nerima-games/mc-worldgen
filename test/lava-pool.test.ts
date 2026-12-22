import { describe, expect, it } from 'vitest'
import { Result } from 'effect'
import { BlockId, propertyOfBlockId } from '@nerima-games/mc-kernel'
import { BLOCK } from '../src/domain/biome'
import { CHUNK_HEIGHT, CHUNK_SIZE_XZ, blockIndex } from '../src/domain/constants'
import { generateChunkAt } from '../src/domain/terrain'
import { ORE_IDS } from '../src/domain/ore'
import { placeLavaPools } from '../src/domain/lava-pool'
import { chunkAxis, noiseSeed } from './fixtures/validated-inputs'

/**
 * Acceptance for Q17 (option A): underground lava pools.
 *
 * The default `makeGeneratedWorld` spawn is (0.5, 0.5) (mx-gameplay
 * src/domain/in-memory-world.ts:372-373), so the horizontal window searched
 * here is the 128×128 block area x,z in [-64, 63]. A generated chunk stores no
 * block-state overrides, so every `lava` block is its default level-0 source.
 */
const SPAWN_X = 0.5
const SPAWN_Z = 0.5
const WINDOW_MIN = -64
const WINDOW_BLOCKS = 128
const WINDOW_CHUNKS = 8
const FIRST_CHUNK = WINDOW_MIN / CHUNK_SIZE_XZ
const MAX_POOL_Y = 10
const MIN_POOL_SOURCE_COUNT = 10
const MAX_HORIZONTAL_DISTANCE = 64
const LAVA_VOLUME = WINDOW_BLOCKS * WINDOW_BLOCKS * CHUNK_HEIGHT

type LavaComponent = Readonly<{
  readonly size: number
  readonly minDistance: number
  readonly minY: number
  readonly maxY: number
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
  readonly sealed: boolean
  readonly crossesChunkBoundary: boolean
}>

type SeedScan = Readonly<{
  readonly components: ReadonlyArray<LavaComponent>
  readonly highestLavaY: number
}>

const windowIndex = (worldX: number, y: number, worldZ: number): number =>
  ((worldX - WINDOW_MIN) * WINDOW_BLOCKS + (worldZ - WINDOW_MIN)) * CHUNK_HEIGHT + y

const decodeWindowIndex = (index: number): Readonly<{ x: number; y: number; z: number }> => {
  const y = index % CHUNK_HEIGHT
  const column = Math.floor(index / CHUNK_HEIGHT)
  const z = column % WINDOW_BLOCKS
  const x = Math.floor(column / WINDOW_BLOCKS)
  return { x: x + WINDOW_MIN, y, z: z + WINDOW_MIN }
}

const inWindow = (worldX: number, worldZ: number): boolean =>
  worldX >= WINDOW_MIN
  && worldX < WINDOW_MIN + WINDOW_BLOCKS
  && worldZ >= WINDOW_MIN
  && worldZ < WINDOW_MIN + WINDOW_BLOCKS

const isSolidForLavaFlow = (block: number): boolean => {
  const shape = propertyOfBlockId(BlockId(block), 'collisionShape')
  return Result.isSuccess(shape) && shape.success !== 'none'
}

const isSealed = (
  lava: Uint8Array,
  blocks: Uint16Array,
  component: {
    readonly minX: number
    readonly maxX: number
    readonly minY: number
    readonly maxY: number
    readonly minZ: number
    readonly maxZ: number
  },
): boolean => {
  for (let worldX = component.minX; worldX <= component.maxX; worldX += 1) {
    for (let worldZ = component.minZ; worldZ <= component.maxZ; worldZ += 1) {
      for (let y = component.minY; y <= component.maxY; y += 1) {
        if (lava[windowIndex(worldX, y, worldZ)] !== 1) {
          continue
        }
        const contacts: ReadonlyArray<readonly [number, number, number]> = [
          [worldX, y - 1, worldZ],
          [worldX - 1, y, worldZ],
          [worldX + 1, y, worldZ],
          [worldX, y, worldZ - 1],
          [worldX, y, worldZ + 1],
        ]
        for (const [x, neighbourY, z] of contacts) {
          if (!inWindow(x, z) || neighbourY < 0) {
            return false
          }
          const neighbourIndex = windowIndex(x, neighbourY, z)
          if (lava[neighbourIndex] === 1) {
            continue
          }
          const block = blocks[neighbourIndex] ?? BLOCK.AIR
          if (!isSolidForLavaFlow(block)) {
            return false
          }
        }
      }
    }
  }
  return true
}

/**
 * Components that touch the edge of the scanned window have neighbours the
 * test did not load, so their seal cannot be judged here. Everything else
 * lives entirely inside the window and must be sealed.
 */
const touchesWindowEdge = (component: LavaComponent): boolean =>
  component.minX <= WINDOW_MIN
  || component.maxX >= WINDOW_MIN + WINDOW_BLOCKS - 1
  || component.minZ <= WINDOW_MIN
  || component.maxZ >= WINDOW_MIN + WINDOW_BLOCKS - 1
  || component.minY <= 0
  || component.maxY >= CHUNK_HEIGHT - 1

const loadWindowBlocks = (seedNumber: number): Uint16Array => {
  const blocks = new Uint16Array(LAVA_VOLUME)
  const seed = noiseSeed(seedNumber)

  for (let chunkX = 0; chunkX < WINDOW_CHUNKS; chunkX += 1) {
    for (let chunkZ = 0; chunkZ < WINDOW_CHUNKS; chunkZ += 1) {
      const chunk = Result.getOrThrow(
        generateChunkAt(seed, chunkAxis(FIRST_CHUNK + chunkX), chunkAxis(FIRST_CHUNK + chunkZ)),
      )
      for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
        for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
          const worldX = WINDOW_MIN + chunkX * CHUNK_SIZE_XZ + lx
          const worldZ = WINDOW_MIN + chunkZ * CHUNK_SIZE_XZ + lz
          for (let y = 0; y < CHUNK_HEIGHT; y += 1) {
            blocks[windowIndex(worldX, y, worldZ)] = chunk.blocks[blockIndex(lx, y, lz)] ?? BLOCK.AIR
          }
        }
      }
    }
  }
  return blocks
}

const markLava = (blocks: Uint16Array): Readonly<{ lava: Uint8Array; highestLavaY: number }> => {
  const lava = new Uint8Array(LAVA_VOLUME)
  let highestLavaY = -1
  for (let index = 0; index < LAVA_VOLUME; index += 1) {
    if (blocks[index] === BLOCK.LAVA) {
      lava[index] = 1
      highestLavaY = Math.max(highestLavaY, index % CHUNK_HEIGHT)
    }
  }
  return { highestLavaY, lava }
}

type ComponentStats = Readonly<{
  readonly maxX: number
  readonly maxY: number
  readonly maxZ: number
  readonly minDistance: number
  readonly minX: number
  readonly minY: number
  readonly minZ: number
  readonly size: number
}>

const collectComponent = (start: number, lava: Uint8Array, visited: Uint8Array): ComponentStats => {
  const stack: Array<number> = [start]
  visited[start] = 1
  let size = 0
  let minDistance = Number.POSITIVE_INFINITY
  let minY = CHUNK_HEIGHT
  let maxY = -1
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY

  while (stack.length > 0) {
    const index = stack.pop()
    if (index === undefined) {
      continue
    }
    size += 1
    const cell = decodeWindowIndex(index)
    minY = Math.min(minY, cell.y)
    maxY = Math.max(maxY, cell.y)
    minX = Math.min(minX, cell.x)
    maxX = Math.max(maxX, cell.x)
    minZ = Math.min(minZ, cell.z)
    maxZ = Math.max(maxZ, cell.z)
    minDistance = Math.min(
      minDistance,
      Math.hypot(cell.x + 0.5 - SPAWN_X, cell.z + 0.5 - SPAWN_Z),
    )

    const neighbours: ReadonlyArray<readonly [number, number, number]> = [
      [cell.x - 1, cell.y, cell.z],
      [cell.x + 1, cell.y, cell.z],
      [cell.x, cell.y - 1, cell.z],
      [cell.x, cell.y + 1, cell.z],
      [cell.x, cell.y, cell.z - 1],
      [cell.x, cell.y, cell.z + 1],
    ]
    for (const [x, y, z] of neighbours) {
      if (!inWindow(x, z) || y < 0 || y >= CHUNK_HEIGHT) {
        continue
      }
      const next = windowIndex(x, y, z)
      if (lava[next] !== 1 || visited[next] === 1) {
        continue
      }
      visited[next] = 1
      stack.push(next)
    }
  }

  return { maxX, maxY, maxZ, minDistance, minX, minY, minZ, size }
}

const scanSeedUncached = (seedNumber: number): SeedScan => {
  const blocks = loadWindowBlocks(seedNumber)
  const { highestLavaY, lava } = markLava(blocks)
  const visited = new Uint8Array(LAVA_VOLUME)
  const components: Array<LavaComponent> = []
  for (let start = 0; start < LAVA_VOLUME; start += 1) {
    if (lava[start] !== 1 || visited[start] === 1) {
      continue
    }
    const component = collectComponent(start, lava, visited)
    components.push({
      ...component,
      crossesChunkBoundary:
        Math.floor(component.minX / CHUNK_SIZE_XZ) !== Math.floor(component.maxX / CHUNK_SIZE_XZ)
        || Math.floor(component.minZ / CHUNK_SIZE_XZ) !== Math.floor(component.maxZ / CHUNK_SIZE_XZ),
      sealed: isSealed(lava, blocks, component),
    })
  }
  return { components, highestLavaY }
}

const scans = new Map<number, SeedScan>()

const scanSeed = (seedNumber: number): SeedScan => {
  const cached = scans.get(seedNumber)
  if (cached !== undefined) {
    return cached
  }
  const scan = scanSeedUncached(seedNumber)
  scans.set(seedNumber, scan)
  return scan
}

const qualifyingComponents = (scan: SeedScan): ReadonlyArray<LavaComponent> =>
  scan.components.filter(
    (component) =>
      component.size >= MIN_POOL_SOURCE_COUNT
      && component.maxY <= MAX_POOL_Y
      && component.minDistance <= MAX_HORIZONTAL_DISTANCE,
  )

const SEED_NUMBERS: ReadonlyArray<number> = Array.from({ length: 20 }, (_, index) => index)

describe('underground lava pools (Q17 option A)', () => {
  // One test per seed: scanning a seed generates 64 chunks and takes long
  // enough that a single test looping over all 20 would hit the 60s timeout
  // under v8 coverage instrumentation. The module-level scan cache keeps the
  // later all-seed checks cheap.
  it.each(SEED_NUMBERS)(
    'puts a connected sealed pool of at least 10 lava sources within 64 blocks of spawn for seed %i',
    (seedNumber) => {
      const scan = scanSeed(seedNumber)
      const qualifying = qualifyingComponents(scan)
      expect(qualifying.length, `seed ${String(seedNumber)} has no qualifying pool`).toBeGreaterThan(0)

      const nearest = qualifying.reduce((left, right) =>
        left.minDistance <= right.minDistance ? left : right,
      )
      expect(nearest.minDistance).toBeLessThanOrEqual(MAX_HORIZONTAL_DISTANCE)
      expect(nearest.maxY).toBeLessThanOrEqual(MAX_POOL_Y)
      expect(nearest.sealed, `seed ${String(seedNumber)} pool is not sealed`).toBe(true)

      const sealedComponents = scan.components.filter((component) => !touchesWindowEdge(component))
      const skippedEdgeComponents = scan.components.length - sealedComponents.length
      for (const component of sealedComponents) {
        expect(
          component.sealed,
          `seed ${String(seedNumber)} lava component x=${String(component.minX)}..${String(component.maxX)} z=${String(component.minZ)}..${String(component.maxZ)} y=${String(component.minY)}..${String(component.maxY)} is not sealed`,
        ).toBe(true)
      }

      process.stdout.write(
        `lava pool seed ${String(seedNumber)} distance=${nearest.minDistance.toFixed(1)} size=${String(nearest.size)} y=${String(nearest.minY)}..${String(nearest.maxY)} sealed=${String(sealedComponents.length)} skippedEdge=${String(skippedEdgeComponents)}\n`,
      )
    },
  )

  it('never puts lava above y 10 in the inspected window', () => {
    for (let seedNumber = 0; seedNumber < 20; seedNumber += 1) {
      expect(scanSeed(seedNumber).highestLavaY, `seed ${String(seedNumber)}`).toBeLessThanOrEqual(MAX_POOL_Y)
    }
  })

  it('keeps a chunk-crossing pool identical when its chunks are generated in different orders', () => {
    let witnessSeed = -1
    let witnessComponent: LavaComponent | undefined
    for (let seedNumber = 0; seedNumber < 20 && witnessComponent === undefined; seedNumber += 1) {
      for (const component of qualifyingComponents(scanSeed(seedNumber))) {
        if (component.crossesChunkBoundary) {
          witnessSeed = seedNumber
          witnessComponent = component
          break
        }
      }
    }
    expect(witnessComponent, 'no chunk-crossing pool found in seeds 0-19').toBeDefined()
    if (witnessComponent === undefined) {
      return
    }

    const seed = noiseSeed(witnessSeed)
    const firstChunkX = Math.floor(witnessComponent.minX / CHUNK_SIZE_XZ)
    const lastChunkX = Math.floor(witnessComponent.maxX / CHUNK_SIZE_XZ)
    const firstChunkZ = Math.floor(witnessComponent.minZ / CHUNK_SIZE_XZ)
    const lastChunkZ = Math.floor(witnessComponent.maxZ / CHUNK_SIZE_XZ)
    const coords: Array<Readonly<{ cx: number; cz: number }>> = []
    for (let chunkX = firstChunkX; chunkX <= lastChunkX; chunkX += 1) {
      for (let chunkZ = firstChunkZ; chunkZ <= lastChunkZ; chunkZ += 1) {
        coords.push({ cx: chunkX, cz: chunkZ })
      }
    }
    const forward = coords.map(({ cx, cz }) => Result.getOrThrow(generateChunkAt(seed, chunkAxis(cx), chunkAxis(cz))))
    const backward = [...coords].reverse().map(({ cx, cz }) =>
      Result.getOrThrow(generateChunkAt(seed, chunkAxis(cx), chunkAxis(cz))),
    )
    for (let index = 0; index < coords.length; index += 1) {
      const forwardChunk = forward[index]
      const backwardChunk = backward[coords.length - 1 - index]
      expect(forwardChunk?.blocks).toStrictEqual(backwardChunk?.blocks)
    }
  })

  it('does not replace ore cells in a pool location and treats gravel as an ordinary host', () => {
    const seed = noiseSeed(0)
    let blocks: Uint16Array | undefined
    let coord: Readonly<{ cx: ReturnType<typeof chunkAxis>; cz: ReturnType<typeof chunkAxis> }> | undefined
    for (let chunkX = 0; chunkX < 4 && blocks === undefined; chunkX += 1) {
      for (let chunkZ = 0; chunkZ < 4 && blocks === undefined; chunkZ += 1) {
        const candidate = new Uint16Array(CHUNK_HEIGHT * CHUNK_SIZE_XZ * CHUNK_SIZE_XZ).fill(BLOCK.STONE)
        const candidateCoord = { cx: chunkAxis(chunkX), cz: chunkAxis(chunkZ) }
        placeLavaPools(candidate, seed, candidateCoord)
        for (let index = 0; index < candidate.length; index += 1) {
          if (candidate[index] === BLOCK.LAVA) {
            blocks = candidate
            coord = candidateCoord
            break
          }
        }
      }
    }
    expect(blocks, 'seed 0 has no pool in cell (0, 0)').toBeDefined()
    expect(coord).toBeDefined()
    if (blocks === undefined || coord === undefined) {
      return
    }

    let oreIndex = -1
    for (let index = 0; index < blocks.length; index += 1) {
      if (blocks[index] === BLOCK.LAVA) {
        oreIndex = index
        break
      }
    }
    expect(oreIndex).toBeGreaterThanOrEqual(0)
    if (oreIndex < 0) {
      return
    }

    for (const oreId of ORE_IDS) {
      const withOre = blocks.slice()
      withOre[oreIndex] = oreId
      placeLavaPools(withOre, seed, coord)
      expect(withOre[oreIndex]).toBe(oreId)
    }

    let shellIndex = -1
    for (let index = 0; index < blocks.length; index += 1) {
      if (blocks[index] === BLOCK.LAVA && index % CHUNK_HEIGHT > 0 && blocks[index - 1] === BLOCK.DEEPSLATE) {
        shellIndex = index - 1
        break
      }
    }
    expect(shellIndex).toBeGreaterThanOrEqual(0)
    for (const oreId of ORE_IDS) {
      const withOre = blocks.slice()
      withOre[shellIndex] = oreId
      placeLavaPools(withOre, seed, coord)
      expect(withOre[shellIndex]).toBe(oreId)
    }

    const withGravelInBowl = blocks.slice()
    withGravelInBowl[oreIndex] = BLOCK.GRAVEL
    placeLavaPools(withGravelInBowl, seed, coord)
    expect(withGravelInBowl[oreIndex]).toBe(BLOCK.LAVA)

    const withGravelInShell = blocks.slice()
    withGravelInShell[shellIndex] = BLOCK.GRAVEL
    placeLavaPools(withGravelInShell, seed, coord)
    expect(withGravelInShell[shellIndex]).toBe(BLOCK.DEEPSLATE)
  })
})
