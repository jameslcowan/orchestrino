// Compatibility backend for the Rust listener. No second TCP port, no
// duplication of device credentials, runner decisions or SQLite migrations.
import { board, tailnet } from "../board/server.mjs"
import { invite, openStore } from "../board/store.mjs"

const [socket, port, ...flags] = process.argv.slice(2)
process.umask(0o077)
const remote = flags.includes("--tailscale") ? tailnet() : null
const db = openStore()
const server = board({ db, remote, enabled:flags.includes("--runner") })
// Preserve the exact Host, Origin and cookie checks of the TCP implementation.
server.on("connection", client => Object.defineProperty(client,"localPort",{ value:Number(port) }))
server.listen(socket, () => {
  const url = flags.includes("--invite") ? invite(db,"http://127.0.0.1:" + port).url : null
  console.log(JSON.stringify({ origin:remote?.origin, url }))
})
function stop() {
  if (!server.listening) return
  server.close()
  server.closeAllConnections()
  process.stdin.destroy()
}
process.stdin.on("end",stop).resume()
process.once("SIGTERM",stop)
process.once("SIGINT",stop)
