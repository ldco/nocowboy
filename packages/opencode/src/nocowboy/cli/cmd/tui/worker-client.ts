/**
 * The typed client for the worker RPC table.
 *
 * A type-only module: thread.ts and the transport adapters both need the client
 * shape, and importing it from thread.ts made a thread → transport → thread
 * cycle that the graph gate refuses.
 */
import { Rpc } from "@/util/rpc"
import { type rpc } from "./worker"

export type RpcClient = ReturnType<typeof Rpc.client<typeof rpc>>
