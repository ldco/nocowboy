interface Socket {
  send(message: unknown): void
  close(): void
}
declare class WebSocketServer {
  constructor(options: { port: number })
  on(event: string, handler: (ws: Socket, req: { url?: string }) => void): void
}

const wss = new WebSocketServer({ port: 8080 })
declare const backlog: unknown[]

wss.on("connection", (ws) => {
  for (const message of backlog) {
    ws.send(message)
  }
})
