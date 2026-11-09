import { describe, expect, it } from 'vitest'
import { serverInfo } from '../../../src/mcp/index.js'
import { NUTAUSIK_VERSION } from '../../../src/version.js'

// The static package version reports "which package", never "which harness
// build". A bundled harness passes its build id so the daemon is identifiable
// in-band after an upgrade.
describe('MCP server identity', () => {
  it('defaults to the package version', () => {
    expect(serverInfo()).toEqual({ name: 'nutausik', version: NUTAUSIK_VERSION })
    expect(serverInfo('')).toEqual({ name: 'nutausik', version: NUTAUSIK_VERSION })
    expect(serverInfo('   ')).toEqual({ name: 'nutausik', version: NUTAUSIK_VERSION })
  })

  it('reports the build id the harness passes', () => {
    expect(serverInfo('source:1.27.1:abc1234')).toEqual({ name: 'nutausik', version: 'source:1.27.1:abc1234' })
    expect(serverInfo('1.27.1+abc1234.2026-11-09T00:00:00.000Z').version).toBe('1.27.1+abc1234.2026-11-09T00:00:00.000Z')
  })
})
