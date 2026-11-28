import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const atomicWrite = (destination: string, content: string): void => {
  const directory = mkdtempSync(path.join(path.dirname(destination), '.golden-'))
  try {
    const temporary = path.join(directory, 'output')
    writeFileSync(temporary, content, 'utf8')
    renameSync(temporary, destination)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
