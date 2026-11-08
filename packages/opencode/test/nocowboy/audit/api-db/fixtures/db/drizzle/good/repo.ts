import { inArray } from "drizzle-orm"
import { users } from "./schema"

declare const db: {
  select(): { from(table: unknown): { where(condition: unknown): Promise<unknown[]> } }
}

export async function load(ids: string[]) {
  return db.select().from(users).where(inArray(users.id, ids))
}
