interface Socket {
  send(message: unknown): void
  close(): void
  bufferedAmount: number
  readyState: number
}
declare class WebSocketServer {
  constructor(options: { port: number })
  on(event: string, handler: (ws: Socket, req: { url?: string }) => void): void
}
declare function verify(url: string | undefined): unknown

const wss = new WebSocketServer({ port: 8080 })
declare const backlog: unknown[]

wss.on("connection", (ws, req) => {
  const token = verify(req.url)
  if (!token) return ws.close()
  for (const message of backlog) {
    if (ws.bufferedAmount > 0) continue
    ws.send(message)
  }
})
