declare const app: any

app.post("/users", async (req: any, res: any) => {
  const body = req.body
  res.json(body)
})
