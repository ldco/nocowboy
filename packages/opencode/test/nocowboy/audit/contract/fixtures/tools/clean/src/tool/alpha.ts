declare const Tool: { define: (id: string, init: () => unknown) => unknown }

export const AlphaTool = Tool.define("alpha", () => ({
  description: "alpha",
  parameters: {},
  execute: async () => ({ title: "alpha", metadata: {}, output: "ok" }),
}))
