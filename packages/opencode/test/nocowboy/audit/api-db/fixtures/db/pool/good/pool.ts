declare const connectionString: string
declare class Pool {
  constructor(options: Record<string, unknown>)
}

export const pool = new Pool({ connectionString, max: 10 })
