import { z } from "zod"

const PartialUser = z.object({ name: z.string() }).partial()
declare const app: any

app.patch("/users", async (req: any, res: any) => {
  const body = PartialUser.safeParse(req.body)
  res.json(body)
})
