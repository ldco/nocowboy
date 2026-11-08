import { eq, sql } from "drizzle-orm"
import { users } from "./schema"

declare const db: {
  select(): { from(table: unknown): { where(condition: unknown): Promise<unknown[]> } }
  execute(query: unknown): Promise<unknown>
}

export async function load(ids: string[]) {
  for (const id of ids) {
    const rows = await db.select().from(users).where(eq(users.id, id))
    console.log(rows)
  }
}

export async function raw(id: string) {
  return db.execute(sql.raw(`SELECT * FROM users WHERE id = ${id}`))
}
