declare const ipcMain: any

ipcMain.handle("users:create", async (_event: any, payload: any) => {
  return payload
})
