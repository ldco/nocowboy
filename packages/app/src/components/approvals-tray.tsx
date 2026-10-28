import { For, Show, createSignal } from "solid-js"
import type { QuestionRequest } from "../api/types"
import { useControl } from "../state/context"

function QuestionApproval(props: { request: QuestionRequest; onAnswer: (answers: string[][]) => Promise<void>; onReject: () => void }) {
  const [selected, setSelected] = createSignal<string[][]>(props.request.questions.map(() => []))
  const [pending, setPending] = createSignal(false)
  // One question with one answer is the common approval: tapping an option
  // answers it immediately. Multi-select or multi-question asks need a confirm.
  const oneTap = () =>
    props.request.questions.length === 1 && !props.request.questions[0]?.multiple

  function choose(index: number, label: string) {
    const question = props.request.questions[index]
    if (!question) return
    const answers = selected().map((item) => [...item])
    answers[index] = question.multiple
      ? answers[index]?.includes(label)
        ? (answers[index] ?? []).filter((entry) => entry !== label)
        : [...(answers[index] ?? []), label]
      : [label]
    setSelected(answers)
    if (oneTap()) submit(answers)
  }

  function submit(answers = selected()) {
    setPending(true)
    props.onAnswer(answers).catch(() => setPending(false))
  }

  return (
    <li class="approval question-approval">
      <For each={props.request.questions}>
        {(question, index) => (
          <div class="question">
            <p class="approval-title">{question.question}</p>
            <div class="question-options">
              <For each={question.options}>
                {(option) => (
                  <button
                    type="button"
                    class="button button-secondary option"
                    disabled={pending()}
                    aria-pressed={selected()[index()]?.includes(option.label) ?? false}
                    onClick={() => choose(index(), option.label)}
                  >
                    <span>{option.label}</span>
                    <Show when={option.description}>
                      <small>{option.description}</small>
                    </Show>
                  </button>
                )}
              </For>
            </div>
          </div>
        )}
      </For>
      <div class="approval-actions">
        <Show when={!oneTap()}>
          <button type="button" class="button" disabled={pending()} onClick={() => submit()}>
            Answer
          </button>
        </Show>
        <button type="button" class="button button-secondary" disabled={pending()} onClick={props.onReject}>
          Dismiss
        </button>
      </div>
    </li>
  )
}

export default function ApprovalsTray() {
  const { control, snapshot } = useControl()
  const [open, setOpen] = createSignal(true)
  const total = () => snapshot().permissions.length + snapshot().questions.length
  const visible = () => total() > 0 || Boolean(snapshot().openSessionID)

  return (
    <Show when={visible()}>
      <aside class="tray" aria-label="Approvals tray" aria-live="polite">
        <div class="tray-head">
          <button type="button" class="tray-toggle" onClick={() => setOpen((value) => !value)} aria-expanded={open()}>
            <span class="tray-count">{total()}</span>
            <span>{total() === 0 ? "Session controls" : total() === 1 ? "Approval needed" : "Approvals needed"}</span>
            <span aria-hidden="true">{open() ? "▾" : "▸"}</span>
          </button>
          <Show when={snapshot().openSessionID}>
            <button
              type="button"
              class="button button-danger"
              onClick={() =>
                control.abortOpenSession().catch(() => {
                  // The control plane keeps the error in the snapshot.
                })
              }
            >
              Stop
            </button>
          </Show>
        </div>

        <Show when={open()}>
          <ul class="approval-list">
            <For each={snapshot().permissions}>
              {(request) => (
                <li class="approval">
                  <p class="approval-title">
                    <code>{request.permission}</code> on{" "}
                    <code>{request.patterns.join(", ") || "the workspace"}</code>
                  </p>
                  <p class="approval-meta">{request.sessionID}</p>
                  <div class="approval-actions">
                    <button
                      type="button"
                      class="button"
                      onClick={() =>
                        control.allowPermission(request.id).catch(() => {
                          // Error is surfaced in the snapshot.
                        })
                      }
                    >
                      Allow
                    </button>
                    <button
                      type="button"
                      class="button button-danger"
                      onClick={() =>
                        control.rejectPermission(request.id).catch(() => {
                          // Error is surfaced in the snapshot.
                        })
                      }
                    >
                      Reject
                    </button>
                  </div>
                </li>
              )}
            </For>

            <For each={snapshot().questions}>
              {(request) => (
                <QuestionApproval
                  request={request}
                  onAnswer={(answers) => control.answerQuestion(request.id, answers)}
                  onReject={() =>
                    control.rejectQuestion(request.id).catch(() => {
                      // Error is surfaced in the snapshot.
                    })
                  }
                />
              )}
            </For>
          </ul>
        </Show>
      </aside>
    </Show>
  )
}
