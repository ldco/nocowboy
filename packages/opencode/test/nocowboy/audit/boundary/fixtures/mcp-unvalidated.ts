declare const server: any
declare const CallToolRequestSchema: any

server.setRequestHandler(CallToolRequestSchema, async (request: any) => {
  return request.params.arguments
})
