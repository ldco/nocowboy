/**
 * On-demand heap snapshot of the server worker, for diagnostics.
 *
 * Kept out of worker.ts: the worker RPC table is the process wiring, and every
 * diagnostic method there pushes the file past its size budget.
 */
import { writeHeapSnapshot } from "v8"

export function heapSnapshot(): string {
  return writeHeapSnapshot("server.heapsnapshot")
}
