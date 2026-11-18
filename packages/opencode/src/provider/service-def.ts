// The Effect service tag of the provider module.

import { Context } from "effect"
import type { Interface } from "./interface"

export class Service extends Context.Service<Service, Interface>()("@nocowboy/Provider") {}
