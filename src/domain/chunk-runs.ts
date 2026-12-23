/**
 * Run-length layout of a chunk's cell buffers, in cell-index order.
 *
 * Each run is the value (little-endian, as wide as the buffer's element)
 * followed by a little-endian `Uint16` cell count of at least one. A longer
 * stretch of one value is split: a `Uint32` count would grow a chunk with no
 * repeated neighbours from about 850 KiB of base64 to about 1.2 MiB.
 */
import { Brand, Result } from 'effect'

export type CellBuffer = Uint16Array | Uint32Array
export type CellLabel = 'block' | 'block-state'
export type RunByteLength = number & Brand.Brand<'RunByteLength'>
export type RunDefect = string & Brand.Brand<'RunDefect'>

const runByteLength = Brand.nominal<RunByteLength>()
const runDefect = Brand.nominal<RunDefect>()

const LENGTH_BYTES = Uint16Array.BYTES_PER_ELEMENT
const MAX_RUN_CELLS = 0xffff
const START = 0
const STEP = 1
const EMPTY = 0

const runBytesFor = (valueBytes: number): number => valueBytes + LENGTH_BYTES

/** The packed size of `cells` when no cell repeats its neighbour. */
export const maxPackedBytes = (cells: CellBuffer): RunByteLength =>
  runByteLength(cells.length * runBytesFor(cells.BYTES_PER_ELEMENT))

const writeValue = (view: DataView, offset: number, valueBytes: number, value: number): void => {
  if (valueBytes === Uint16Array.BYTES_PER_ELEMENT) {
    view.setUint16(offset, value, true)
  } else {
    view.setUint32(offset, value, true)
  }
}

const readValue = (view: DataView, offset: number, valueBytes: number): number => {
  if (valueBytes === Uint16Array.BYTES_PER_ELEMENT) {
    return view.getUint16(offset, true)
  }
  return view.getUint32(offset, true)
}

const runEndFrom = (cells: CellBuffer, start: number): number => {
  const value = cells[start]
  const limit = Math.min(cells.length, start + MAX_RUN_CELLS)
  let end = start + STEP
  while (end < limit && cells[end] === value) {
    end += STEP
  }
  return end
}

type RunPosition = Readonly<{ readonly offset: number; readonly start: number }>

/** Write the run beginning at `start` and return the cell index after it. */
const writeRun = (view: DataView, cells: CellBuffer, { offset, start }: RunPosition): number => {
  const valueBytes = cells.BYTES_PER_ELEMENT
  const end = runEndFrom(cells, start)
  writeValue(view, offset, valueBytes, Number(cells[start]))
  view.setUint16(offset + valueBytes, end - start, true)
  return end
}

export const packRuns = (cells: CellBuffer): Uint8Array => {
  const runBytes = runBytesFor(cells.BYTES_PER_ELEMENT)
  const bytes = new Uint8Array(maxPackedBytes(cells))
  const view = new DataView(bytes.buffer)
  let offset = START
  let start = START
  while (start < cells.length) {
    start = writeRun(view, cells, { offset, start })
    offset += runBytes
  }
  return bytes.slice(START, offset)
}

const coveredCells = (view: DataView, valueBytes: number, label: CellLabel): Result.Result<number, RunDefect> => {
  let cells = START
  for (let offset = START; offset < view.byteLength; offset += runBytesFor(valueBytes)) {
    const length = view.getUint16(offset + valueBytes, true)
    if (length === EMPTY) {
      return Result.fail(runDefect(`empty ${label} run at byte ${String(offset)}`))
    }
    cells += length
  }
  return Result.succeed(cells)
}

const fillRuns = <Cells extends CellBuffer>(view: DataView, cells: Cells): Cells => {
  const valueBytes = cells.BYTES_PER_ELEMENT
  let start = START
  for (let offset = START; offset < view.byteLength; offset += runBytesFor(valueBytes)) {
    const end = start + view.getUint16(offset + valueBytes, true)
    cells.fill(readValue(view, offset, valueBytes), start, end)
    start = end
  }
  return cells
}

/** Fill `cells` from `bytes`, checking every run length before writing any cell. */
export const unpackRuns = <Cells extends CellBuffer>(
  bytes: Uint8Array,
  cells: Cells,
  label: CellLabel,
): Result.Result<Cells, RunDefect> => {
  const valueBytes = cells.BYTES_PER_ELEMENT
  if (bytes.byteLength % runBytesFor(valueBytes) !== EMPTY) {
    return Result.fail(runDefect(`expected a whole number of ${String(runBytesFor(valueBytes))}-byte ${label} runs, received ${String(bytes.byteLength)} bytes`))
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Result.flatMap(coveredCells(view, valueBytes, label), (covered) => {
    if (covered !== cells.length) {
      return Result.fail(runDefect(`expected ${String(cells.length)} cells of ${label} runs, received ${String(covered)}`))
    }
    return Result.succeed(fillRuns(view, cells))
  })
}
