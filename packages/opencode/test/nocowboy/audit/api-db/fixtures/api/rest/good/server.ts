declare const requireAuth: unknown

interface App {
  get(path: string, ...handlers: unknown[]): void
  post(path: string, ...handlers: unknown[]): void
}

declare const app: App
app.get("/pets", requireAuth, () => [])
app.post("/pets", requireAuth, () => ({ id: "1" }))
