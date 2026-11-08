interface Response {
  status(code: number): { json(body: unknown): void; end(): void }
}
interface Request {
  body: unknown
  headers: Record<string, string>
}
declare const app: { post(path: string, handler: (req: Request, res: Response) => void): void }
declare const stripe: { webhooks: { constructEvent(body: unknown, signature: string, secret: string): { id: string } } }
declare const secret: string

const seenEvents = new Set<string>()

app.post("/webhook/stripe", (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"] ?? "", secret)
  if (seenEvents.has(event.id)) return res.status(409).end()
  seenEvents.add(event.id)
  res.status(200).json({ received: true })
})
