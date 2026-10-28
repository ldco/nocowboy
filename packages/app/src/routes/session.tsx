import { A, useParams } from "@solidjs/router"

export default function SessionView() {
  const params = useParams<{ id: string }>()
  return (
    <section class="panel">
      <p class="eyebrow">Session</p>
      <h1>{params.id}</h1>
      <p class="lede">
        This route exists on the client only. On a cold request the server answers with the embedded
        <code> index.html</code> and the router takes over.
      </p>
      <div class="actions">
        <A class="button button-secondary" href="/">
          Back home
        </A>
      </div>
    </section>
  )
}
