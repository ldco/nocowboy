declare const typeDefs: unknown
declare const resolvers: unknown
declare class ApolloServer {
  constructor(options: Record<string, unknown>)
}

export const server = new ApolloServer({ typeDefs, resolvers, introspection: true })
