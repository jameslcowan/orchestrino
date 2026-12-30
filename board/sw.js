self.addEventListener("install", event => event.waitUntil(self.skipWaiting()))
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()))

// An offline cold start only gets this message. Never cache board content or credentials.
self.addEventListener("fetch", event => {
  const request = event.request
  if (request.method !== "GET" || request.mode !== "navigate" || new URL(request.url).pathname !== "/") return
  event.respondWith(fetch(request).catch(() => new Response(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Orchestrino offline</title>' +
    '<h1>Orchestrino is offline</h1><p>Wake the host and check your private connection, then reload this page.</p><a href="">Try again</a>',
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'" } }
  )))
})

function runID(value) {
  return typeof value === "string" && /^[\w-]{1,96}$/.test(value) ? value : ""
}

function notify(value) {
  const run = runID(value)
  return self.registration.showNotification("Orchestrino", {
    body: "A result is ready for your review.",
    icon: "/icon-192.png", tag: "review-" + run, data: { run },
  })
}

self.addEventListener("push", event => {
  let run
  try { run = event.data?.json()?.run } catch {}
  event.waitUntil(notify(run))
})

self.addEventListener("message", event => {
  if (event.origin === self.location.origin && runID(event.data?.run)) event.waitUntil(notify(event.data.run))
})

self.addEventListener("notificationclick", event => {
  event.notification.close()
  const run = runID(event.notification.data?.run)
  event.waitUntil((async () => {
    const [client] = await self.clients.matchAll({ type: "window" })
    if (client) {
      client.postMessage({ review: run })
      return client.focus()
    }
    return self.clients.openWindow(run ? "/#run=" + run : "/")
  })())
})
