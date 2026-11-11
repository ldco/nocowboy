import { createStore, reconcile, unwrap } from "solid-js/store"
import { createSimpleContext } from "./helper"
import type { PromptInfo } from "./prompt"
import * as Log from "@nocowboy/core/util/log"

const routeLog = Log.create({ service: "route" })

export type HomeRoute = {
  type: "home"
  prompt?: PromptInfo
}

export type SessionRoute = {
  type: "session"
  sessionID: string
  prompt?: PromptInfo
}

export type NoCowboyClawRoute = {
  type: "nocowboy-claw"
}

export type PluginRoute = {
  type: "plugin"
  id: string
  data?: Record<string, unknown>
}

export type Route = HomeRoute | SessionRoute | PluginRoute | NoCowboyClawRoute

export const { use: useRoute, provider: RouteProvider } = createSimpleContext({
  name: "Route",
  init: (props: { initialRoute?: Route }) => {
    const [store, setStore] = createStore<Route>(
      props.initialRoute ??
        (process.env["NOCOWBOY_ROUTE"]
          ? JSON.parse(process.env["NOCOWBOY_ROUTE"])
          : {
              type: "home",
            }),
    )

    let previous: Route | undefined

    return {
      get data() {
        return store
      },
      navigate(route: Route) {
        routeLog.info("navigate", {
          to: route.type,
          from: store.type,
          sessionID: route.type === "session" ? route.sessionID : undefined,
        })
        previous = structuredClone(unwrap(store))
        setStore(reconcile(route))
      },
      back() {
        const target = previous ?? ({ type: "home" } as const)
        previous = undefined
        console.log("navigate", target)
        setStore(target)
      },
    }
  },
})

export type RouteContext = ReturnType<typeof useRoute>

export function useRouteData<T extends Route["type"]>(type: T) {
  const route = useRoute()
  return route.data as Extract<Route, { type: typeof type }>
}
