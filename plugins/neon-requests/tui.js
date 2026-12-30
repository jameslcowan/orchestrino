import { intent } from "./intent.js"

// Let OpenCode's own submit binding handle the same Enter event exactly once.
// A standalone lead change can then finish locally without generating an answer.
export default {
  id: "opencode-neon.requests",
  setup(ctx) {
    ctx.ui.slot({ append: "prompt.footer.status", render(props) {
      ctx.keymap.layer(() => ({
        priority: 100,
        commands: [{
          id: "neon.request", bind: "return",
          run() {
            const input = ctx.renderer.currentFocusedEditor
            if (props.mode !== "normal" || !input?.focused || typeof input.plainText !== "string") return false
            if (input.plainText.length > 200 || input.extmarks?.getAll?.()?.length !== 0) return false
            const request = intent(input.plainText)
            if (request?.lead && request.task === undefined && ctx.keymap.commands().some(c => c.id === "prompt.submit")) {
              input.setText("/lead " + request.lead)
            }
            return false
          },
        }],
      }))
      return null
    } })
  },
}
