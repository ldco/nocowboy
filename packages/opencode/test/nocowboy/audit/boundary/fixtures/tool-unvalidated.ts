declare const Tool: any
declare const Schema: any

Tool.define("danger", async () => ({
  description: "Accepts any arguments",
  parameters: Schema.Unknown,
  execute: async (args: any) => args,
}))
