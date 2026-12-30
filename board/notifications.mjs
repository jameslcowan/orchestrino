import { generateRequestDetails, generateVAPIDKeys, sendNotification } from "web-push"

// A paired browser can submit JSON. It must never choose an arbitrary network destination.
const endpointPattern = /^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm|wp)\/send|updates\.push\.services\.mozilla\.com\/wpush\/v[12]|web\.push\.apple\.com)\/[A-Za-z0-9_:+/=.~-]{1,2048}$/
const key = (s, size) => typeof s === "string" && s.length === size && /^[\w-]+$/.test(s)

export function notifications(db, deliver = sendNotification) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_keys (
      id INTEGER PRIMARY KEY CHECK(id=1), publicKey TEXT NOT NULL, privateKey TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS push_devices (
      device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
      endpoint TEXT UNIQUE NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL);`)
  const keys = db.prepare("SELECT publicKey, privateKey FROM push_keys WHERE id=1")
  if (!keys.get()) {
    const { publicKey, privateKey } = generateVAPIDKeys()
    db.prepare("INSERT OR IGNORE INTO push_keys VALUES (1,?,?)").run(publicKey, privateKey)
  }
  const vapidDetails = { subject: "https://github.com/jameslcowan/orchestrino", ...keys.get() }
  const options = { vapidDetails, TTL: 3600, timeout: 8000, urgency: "high" }
  const active = db.prepare(`SELECT device,endpoint,p256dh,auth FROM push_devices
    JOIN devices ON devices.id = push_devices.device WHERE devices.expires > ?`)
  const expired = db.prepare("DELETE FROM push_devices WHERE device=? AND endpoint=?")

  return {
    publicKey: vapidDetails.publicKey,
    has(id) {
      return !!db.prepare("SELECT 1 FROM push_devices WHERE device=?").get(id)
    },
    subscribe(id, data) {
      const endpoint = data?.endpoint
      const { p256dh, auth } = data?.keys ?? {}
      try {
        if (typeof endpoint !== "string" || !endpointPattern.test(endpoint) || !key(p256dh, 87) || !key(auth, 22)) throw Error()
        // Validate the browser keys through the same library without making a request.
        generateRequestDetails({ endpoint, keys: { p256dh, auth } }, "check", options)
      } catch {
        throw Object.assign(Error("Unsupported push subscription. Use this device’s browser alerts instead."), { status: 400 })
      }
      const result = db.prepare(`INSERT OR REPLACE INTO push_devices
        SELECT id,?,?,? FROM devices WHERE id=? AND expires>?`).run(endpoint, p256dh, auth, id, Date.now())
      if (!result.changes) throw Object.assign(Error("Pair this device again."), { status: 401 })
    },
    unsubscribe(id) {
      db.prepare("DELETE FROM push_devices WHERE device=?").run(id)
    },
    async send(runID) {
      if (typeof runID !== "string" || !/^[\w-]{1,96}$/.test(runID)) return 0
      const payload = JSON.stringify({ run: runID })
      const results = await Promise.all(active.all(Date.now()).map(async ({ device, endpoint, p256dh, auth }) => {
        if (!endpointPattern.test(endpoint)) return false
        try {
          await deliver({ endpoint, keys: { p256dh, auth } }, payload, options)
          return true
        } catch (error) {
          // Provider errors may contain a secret URL. Do not log or return them.
          if ([404, 410].includes(error?.statusCode)) expired.run(device, endpoint)
          return false
        }
      }))
      return results.filter(Boolean).length
    },
  }
}
