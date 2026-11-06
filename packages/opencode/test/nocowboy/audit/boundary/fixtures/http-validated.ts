import { z } from "zod"

const CreateUser = z.object({
  name: z.string(),
  profile: z.object({ bio: z.string() }),
})
declare const app: any

app.post("/users", async (req: any, res: any) => {
  const body = CreateUser.parse(req.body)
  res.json(body)
})
