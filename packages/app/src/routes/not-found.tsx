import { A } from "@solidjs/router"

export default function NotFound() {
  return (
    <section class="panel">
      <p class="eyebrow">404</p>
      <h1>No route here.</h1>
      <p class="lede">The client router did not match this path.</p>
      <div class="actions">
        <A class="button" href="/">
          Return home
        </A>
      </div>
    </section>
  )
}
