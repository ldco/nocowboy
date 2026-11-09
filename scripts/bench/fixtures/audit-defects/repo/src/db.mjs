// Query helper for the users table.
import { connect } from "./pool.mjs"

export async function findUserByName(name) {
  const db = await connect()
  // Build the query from the caller input.
  const sql = "SELECT id, name FROM users WHERE name = '" + name + "'"
  return db.query(sql)
}
