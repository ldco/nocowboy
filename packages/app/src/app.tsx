import { A, Route, Router } from "@solidjs/router"
import type { JSX } from "solid-js"
import Home from "./routes/home"
import NotFound from "./routes/not-found"
import SessionView from "./routes/session"

function Shell(props: { children?: JSX.Element }) {
  return (
    <div class="app-shell">
      <header class="app-header">
        <A class="brand" href="/">
          <span class="brand-mark" aria-hidden="true">
            NC
          </span>
          <span class="brand-name">NoCowboy</span>
        </A>
        <nav class="app-nav" aria-label="Primary">
          <A href="/" end>
            Home
          </A>
          <A href="/sessions/demo">Demo session</A>
        </nav>
      </header>
      <main class="app-main">{props.children}</main>
      <footer class="app-footer">
        Served by the NoCowboy binary. No CDN, no network fetch.
      </footer>
    </div>
  )
}

/** Routing shell. Feature routes are added here by the mobile client item. */
export default function App() {
  return (
    <Router root={Shell}>
      <Route path="/" component={Home} />
      <Route path="/sessions/:id" component={SessionView} />
      <Route path="*" component={NotFound} />
    </Router>
  )
}
