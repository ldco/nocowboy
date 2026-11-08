declare const prisma: {
  user: {
    findUnique(args: { where: { id: string } }): Promise<unknown>
  }
  $queryRawUnsafe(query: string): Promise<unknown>
}

export async function load(ids: string[]) {
  for (const id of ids) {
    const user = await prisma.user.findUnique({ where: { id } })
    console.log(user)
  }
}

export async function raw(id: string) {
  return prisma.$queryRawUnsafe(`SELECT * FROM "User" WHERE id = ${id}`)
}
