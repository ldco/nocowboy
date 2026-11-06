import { z } from "zod"

const CreateUser = z.object({ name: z.string() })
declare const app: any

app.post("/users", async (req: any, res: any) => {
  const body = req.body
  res.json(body)
})
