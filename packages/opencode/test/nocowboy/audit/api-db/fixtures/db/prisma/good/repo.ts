declare const prisma: {
  user: {
    findMany(args: { where: { id: { in: string[] } } }): Promise<unknown>
  }
}

export async function load(ids: string[]) {
  return prisma.user.findMany({ where: { id: { in: ids } } })
}
