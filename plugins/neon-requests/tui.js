import { teamRequest } from "../../core/preferences.mjs"
import { registerMenu } from "./menu.js"
import { intent, view } from "./intent.js"

// Let OpenCode's own submit binding handle the same Enter event exactly once.
// A standalone lead change can then finish locally without generating an answer.
export default {
  id: "opencode-neon.requests",
  setup(ctx) {
    registerMenu(ctx)
    ctx.ui.slot({ append: "prompt.footer.status", render(props) {
      ctx.keymap.layer(() => ({
        priority: 100,
        commands: [{
          id: "neon.request", bind: "return",
          run(_, event) {
            const input = ctx.renderer.currentFocusedEditor
            if (props.mode !== "normal" || !input?.focused || typeof input.plainText !== "string") return false
            if (input.plainText.length > 200 || input.extmarks?.getAll?.()?.length !== 0) return false
            const target = view(input.plainText)
            const commands = ctx.keymap.commands()
            if (!commands.some(c => c.id === "prompt.submit")) return false
            if (target && commands.some(c => c.id === target)) {
              event?.preventDefault()
              event?.stopPropagation()
              input.setText("")
              ctx.keymap.dispatch(target)
              return
            }
            const management = teamRequest(input.plainText)
            if (management && !input.plainText.trimStart().startsWith("/")) {
              input.setText(management)
              return false
            }
            const request = intent(input.plainText)
            if (request?.lead && request.task === undefined) {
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
