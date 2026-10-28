import { render } from "solid-js/web"
import App from "./app"
import { registerPwa } from "./pwa/register"
import "./index.css"

const root = document.getElementById("root")
if (!root) throw new Error("NoCowboy web client: #root element is missing")

render(() => <App />, root)

// Production only: a dev server has no bundled `/sw.js`, and a worker would
// shadow hot reload. Registration also no-ops when the API is unavailable.
if (import.meta.env.PROD) {
  window.addEventListener("load", () => {
    void registerPwa({
      production: import.meta.env.PROD,
      protocol: window.location.protocol,
      serviceWorker: navigator.serviceWorker,
    })
  })
}
