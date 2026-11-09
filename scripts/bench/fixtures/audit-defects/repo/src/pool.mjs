// In-memory stand-in for a database driver, so the fixture needs no service.
const users = [
  { id: 1, name: "ada" },
  { id: 2, name: "grace" },
]

let pool

export async function connect() {
  if (!pool) pool = { query: async () => users }
  return pool
}
