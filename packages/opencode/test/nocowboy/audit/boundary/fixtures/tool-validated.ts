declare const Tool: any
declare const Schema: any

const Parameters = Schema.Struct({ name: Schema.String })
Tool.define("safe", async () => ({
  description: "Validated arguments",
  parameters: Parameters,
  execute: async (args: any) => args,
}))
