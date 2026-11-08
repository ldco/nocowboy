interface Response {
  status(code: number): { json(body: unknown): void; end(): void }
}
interface Request {
  body: unknown
  headers: Record<string, string>
}
declare const app: { post(path: string, handler: (req: Request, res: Response) => void): void }
declare const stripe: { webhooks: { constructEvent(body: unknown, signature: string, secret: string): unknown } }
declare const secret: string

app.post("/webhook/github", (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers["x-hub-signature"] ?? "", secret)
  console.log(event)
  res.status(200).json({ received: true })
})
