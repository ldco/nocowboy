declare const HttpApiEndpoint: any
declare const Schema: any

const CreatePayload = Schema.Struct({ name: Schema.String })

HttpApiEndpoint.post("create", "/users", {
  payload: CreatePayload,
  success: Schema.Boolean,
})
