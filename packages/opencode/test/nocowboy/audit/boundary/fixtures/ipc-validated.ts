import { z } from "zod"

const Payload = z.object({ name: z.string() })
declare const ipcMain: any

ipcMain.handle("users:create", async (_event: any, payload: any) => {
  return Payload.parse(payload)
})
