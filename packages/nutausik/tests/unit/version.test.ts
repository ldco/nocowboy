import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NUTAUSIK_VERSION } from '../../src/version.js'

const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }

describe('version truth', () => {
  it('src/version.ts matches package.json', () => {
    expect(NUTAUSIK_VERSION).toBe(pkg.version)
  })
})
