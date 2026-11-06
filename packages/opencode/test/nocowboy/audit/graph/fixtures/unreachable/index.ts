// @ts-expect-error fixture: the exact target is deliberately not exported
import { exactTarget } from "./exact"
exactTarget()
// @ts-expect-error fixture: an unresolved name produces a heuristic call edge
heuristicTarget()
