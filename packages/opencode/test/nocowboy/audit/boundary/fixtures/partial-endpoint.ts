import { z } from "zod"

declare const HttpApiEndpoint: any
declare const Schema: any

const PartialUser = z.object({ name: z.string() }).partial()

HttpApiEndpoint.post("update", "/users", {
  payload: PartialUser,
  success: Schema.Boolean,
})
