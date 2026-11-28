import { describe, expect, it } from '@effect/vitest'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { atomicWrite } from '../scripts/atomic-write'

describe('atomicWrite', () => {
  it('replaces a complete file and removes the temporary directory', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'worldgen-atomic-'))
    try {
      const destination = path.join(directory, 'fixture.json')
      writeFileSync(destination, 'old')
      atomicWrite(destination, 'new')
      expect(readFileSync(destination, 'utf8')).toBe('new')
      expect(readdirSync(directory)).toEqual(['fixture.json'])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('preserves the destination and removes temporary output when rename fails', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'worldgen-atomic-'))
    try {
      const destination = path.join(directory, 'fixture')
      mkdirSync(destination)
      writeFileSync(path.join(destination, 'sentinel'), 'old')
      expect(() => atomicWrite(destination, 'new')).toThrow()
      expect(readFileSync(path.join(destination, 'sentinel'), 'utf8')).toBe('old')
      expect(readdirSync(directory)).toEqual(['fixture'])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
