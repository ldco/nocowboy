declare const typeDefs: unknown
declare const resolvers: unknown
declare class ApolloServer {
  constructor(options: Record<string, unknown>)
}
declare function depthLimit(depth: number): unknown

export const server = new ApolloServer({
  typeDefs,
  resolvers,
  introspection: false,
  validationRules: [depthLimit(10)],
})
