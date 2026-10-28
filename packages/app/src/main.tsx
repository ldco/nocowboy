import { render } from "solid-js/web"
import App from "./app"
import "./index.css"

const root = document.getElementById("root")
if (!root) throw new Error("NoCowboy web client: #root element is missing")

render(() => <App />, root)
