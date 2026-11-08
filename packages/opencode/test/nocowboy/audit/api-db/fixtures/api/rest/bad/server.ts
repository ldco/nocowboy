declare const requireAuth: unknown
declare function cors(options: Record<string, unknown>): unknown

interface App {
  use(handler: unknown): void
  get(path: string, ...handlers: unknown[]): void
  post(path: string, ...handlers: unknown[]): void
}

declare const app: App
app.use(cors({ origin: "*", credentials: true }))

app.get("/pets", requireAuth, () => [])
app.post("/pets", () => ({ id: "1" }))
