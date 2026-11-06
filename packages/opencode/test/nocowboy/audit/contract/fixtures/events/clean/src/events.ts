declare const BusEvent: { define: (type: string, schema: unknown) => unknown }
declare const Schema: { Struct: (shape: Record<string, unknown>) => unknown }

export const SessionIdle = BusEvent.define("session.idle", Schema.Struct({}))
export const SessionGhost = BusEvent.define("session.ghost", Schema.Struct({}))
