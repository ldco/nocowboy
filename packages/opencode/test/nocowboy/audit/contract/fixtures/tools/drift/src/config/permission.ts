import { Schema } from "effect"

export const InputObject = Schema.Struct({
  alpha: Schema.optional(Schema.String),
  gamma: Schema.optional(Schema.String),
})
