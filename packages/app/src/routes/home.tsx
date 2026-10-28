import { A, useNavigate } from "@solidjs/router"
import { For, Show, createSignal, onMount } from "solid-js"
import { useControl } from "../state/context"
import type { ProjectInfo } from "../api/types"

export default function Home() {
  const { control, snapshot } = useControl()
  const navigate = useNavigate()
  const [choosing, setChoosing] = createSignal<string>()

  onMount(() => {
    if (!snapshot().projectsLoaded) void control.loadProjects()
    if (snapshot().directory) control.connect()
  })

  async function choose(project: ProjectInfo) {
    setChoosing(project.id)
    await control.selectProject(project)
    setChoosing(undefined)
    navigate("/sessions")
  }

  return (
    <section class="screen">
      <p class="eyebrow">Step 1 of 3</p>
      <h1>Choose a workspace</h1>
      <p class="lede">
        The server is already running. Pick a project directory; every request after this point is scoped to it with{" "}
        <code>x-nocowboy-directory</code>.
      </p>

      <Show when={snapshot().directory}>
        <div class="notice">
          <span>Current directory</span>
          <code>{snapshot().directory}</code>
          <A class="button" href="/sessions">
            Open sessions
          </A>
        </div>
      </Show>

      <Show when={snapshot().error}>
        <p class="error" role="alert">{snapshot().error}</p>
      </Show>

      <Show when={!snapshot().projectsLoaded}>
        <p class="muted">Loading projects…</p>
      </Show>

      <Show when={snapshot().projectsLoaded && snapshot().projects.length === 0}>
        <p class="muted">No projects have been opened by the server yet.</p>
      </Show>

      <ul class="project-list">
        <For each={snapshot().projects}>
          {(project) => (
            <li>
              <button
                type="button"
                class="project-card"
                disabled={choosing() === project.id}
                onClick={() => void choose(project)}
              >
                <span class="project-name">{project.name ?? project.worktree.split("/").pop() ?? project.id}</span>
                <span class="project-path">{project.worktree}</span>
                <span class="project-action" aria-hidden="true">
                  {choosing() === project.id ? "Opening…" : "Open →"}
                </span>
              </button>
            </li>
          )}
        </For>
      </ul>
    </section>
  )
}
