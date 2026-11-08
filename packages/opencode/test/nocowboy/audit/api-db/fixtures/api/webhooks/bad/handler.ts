interface Response {
  status(code: number): { json(body: unknown): void; end(): void }
}
interface Request {
  body: unknown
  headers: Record<string, string>
}
declare const app: { post(path: string, handler: (req: Request, res: Response) => void): void }

app.post("/webhook/stripe", (req, res) => {
  res.status(200).json({ received: true })
})
