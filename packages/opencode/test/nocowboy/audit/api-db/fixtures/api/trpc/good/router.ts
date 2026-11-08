interface Ctx {
  db: { user: { delete(args: unknown): unknown } }
}
interface Procedure {
  use(middleware: unknown): Procedure
  input(schema: unknown): Procedure
  mutation(handler: (args: { ctx: Ctx; input: { id: string } }) => unknown): unknown
  query(handler: (args: { ctx: Ctx; input: { id: string } }) => unknown): unknown
}

declare const t: { procedure: Procedure; router(routes: Record<string, unknown>): unknown }
declare const isAuthed: unknown
declare const idSchema: unknown
const publicProcedure = t.procedure
const protectedProcedure = t.procedure.use(isAuthed)

export const userRouter = t.router({
  deleteUser: protectedProcedure.input(idSchema).mutation(async ({ ctx, input }) => {
    return ctx.db.user.delete({ where: { id: input.id } })
  }),
})
