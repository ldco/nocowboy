declare const api: any

api.post("/users", async (req: any, res: any) => {
  const body = req.body
  res.json(body)
})
