declare const Tool: { define: (id: string, init: () => unknown) => unknown }

export const BetaTool = Tool.define("beta", () => ({
  description: "beta",
  parameters: {},
}))
