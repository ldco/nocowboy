import { A, Route, Router } from "@solidjs/router"
import type { JSX } from "solid-js"
import ApprovalsTray from "./components/approvals-tray"
import NotificationToggle from "./components/notification-toggle"
import ComposeView from "./routes/composer"
import Home from "./routes/home"
import NotFound from "./routes/not-found"
import SessionView from "./routes/session"
import Sessions from "./routes/sessions"
import { ControlPlaneProvider } from "./state/context"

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
            Projects
          </A>
          <A href="/sessions">Sessions</A>
        </nav>
        <NotificationToggle />
      </header>
      <main class="app-main">{props.children}</main>
      <ApprovalsTray />
    </div>
  )
}

/** Routing shell: project picker, session list, session view. */
export default function App() {
  return (
    <ControlPlaneProvider>
      <Router root={Shell}>
        <Route path="/" component={Home} />
        <Route path="/sessions" component={Sessions} />
        <Route path="/sessions/:id" component={SessionView} />
        <Route path="/compose" component={ComposeView} />
        <Route path="*" component={NotFound} />
      </Router>
    </ControlPlaneProvider>
  )
}
