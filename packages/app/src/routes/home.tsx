import { A } from "@solidjs/router"

export default function Home() {
  return (
    <section class="panel">
      <p class="eyebrow">Web client</p>
      <h1>The NoCowboy binary now ships its own client.</h1>
      <p class="lede">
        This page, its JavaScript and its stylesheet are embedded in the executable. The server resolves them through the
        generated asset manifest, so <code>/</code> works offline and without a CDN.
      </p>
      <div class="actions">
        <A class="button" href="/sessions/demo">
          Open a demo route
        </A>
        <A class="button button-secondary" href="/this-route-does-not-exist">
          Check client-side fallback
        </A>
      </div>
    </section>
  )
}
