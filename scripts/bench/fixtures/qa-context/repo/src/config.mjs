// Runtime configuration for the HTTP server.
export const config = {
  httpPort: Number(process.env.HTTP_PORT ?? 8081),
  shutdownGraceMs: 5000,
}
