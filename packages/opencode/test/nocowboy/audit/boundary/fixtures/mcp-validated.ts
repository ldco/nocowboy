import { z } from "zod"

const Args = z.object({ name: z.string() })
declare const server: any
declare const CallToolRequestSchema: any

server.setRequestHandler(CallToolRequestSchema, async (request: any) => {
  return Args.parse(request.params.arguments)
})
