import { z } from "zod"

declare const mcpServer: any

mcpServer.tool("x", { name: z.string() }, async () => ({ ok: true }))
