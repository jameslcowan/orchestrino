let installPrompt, installButton, registration, foreground = false
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault()
  installPrompt = event
  if (installButton) installButton.hidden = false
})
window.addEventListener("appinstalled", () => {
  if (installButton) installButton.hidden = true
})

export function reviewReady(run) {
  if (foreground && Notification.permission === "granted") registration?.active?.postMessage({ run })
}

export async function startNotifications(element, api) {
  const dialog = document.createElement("dialog")
  dialog.setAttribute("aria-labelledby", "alert-title")
  dialog.innerHTML = `
    <div class="row"><h2 id="alert-title">Review alerts</h2><button class="square" aria-label="Close">×</button></div>
    <p>Get a notification when a result needs your review. Your browser’s push service delivers an encrypted run ID. Task text stays off the lock screen.</p>
    <p class="hint"></p>
    <p role="status">Checking notification support…</p>
    <div class="row footer"><button class="primary" hidden>Enable alerts</button></div>`
  document.body.append(dialog)
  const status = dialog.querySelector("[role=status]")
  const button = dialog.querySelector(".primary")
  dialog.querySelector(".square").onclick = () => dialog.close()
  const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone
  const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1
  dialog.querySelector(".hint").textContent = apple && !installed
    ? "On iOS or iPadOS 16.4+, use Share → Add to Home Screen. Open Orchestrino from that icon to enable alerts."
    : "The host needs to be online. Focus modes and browser settings can delay alerts."
  element.innerHTML = `
    <button class="square" title="Review alerts" aria-label="Review alerts"><svg viewBox="0 0 24 24"><path d="M18 9a6 6 0 0 0-12 0c0 5-3 6-3 8h18c0-2-3-3-3-8M10 21h4"/></svg></button>
    <button class="square" hidden title="Install Orchestrino" aria-label="Install Orchestrino"><svg viewBox="0 0 24 24"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg></button>`
  const bell = element.firstElementChild
  bell.onclick = () => dialog.showModal()
  installButton = element.lastElementChild
  installButton.hidden = !installPrompt || !!installed
  installButton.onclick = async () => {
    installButton.hidden = true
    const prompt = installPrompt
    installPrompt = null
    await prompt?.prompt().catch(() => {})
  }

  if (!("serviceWorker" in navigator) || !("Notification" in window) || apple && !installed) {
    status.textContent = "You can still see pending reviews on the board."
    return
  }
  navigator.serviceWorker.addEventListener("message", event => {
    const id = event.data?.review
    if (typeof id === "string" && /^[\w-]{1,96}$/.test(id)) location.hash = "run=" + id
  })
  let push, subscribed = false
  function update() {
    const active = subscribed || foreground
    bell.classList.toggle("on", active)
    bell.title = active ? "Review alerts enabled" : "Review alerts"
    button.hidden = false
    button.textContent = active ? "Disable alerts" : "Enable alerts"
    status.textContent = subscribed ? "Background alerts are enabled on this device."
      : foreground ? "Push unavailable. Alerts work while this board is open."
      : Notification.permission === "denied" ? "Allow notifications in browser settings, then try again."
      : "Alerts are off on this device."
  }
  try {
    await navigator.serviceWorker.register("/sw.js")
    registration = await navigator.serviceWorker.ready
    push = await api("/push")
    if (!push.publicKey) {
      status.textContent = "Background alerts are unavailable on this host. You can still see pending reviews here."
      return
    }
    subscribed = push.subscribed && Notification.permission === "granted" &&
      !!(await registration.pushManager?.getSubscription())
    update()
  } catch {
    status.textContent = "Could not check alerts. Reconnect and reload the board."
    return
  }
  button.onclick = async () => {
    button.disabled = true
    try {
      if (foreground || subscribed) {
        await api("/push", { subscription: null })
        foreground = subscribed = false
        await (await registration.pushManager?.getSubscription())?.unsubscribe().catch(() => {})
      } else if (await Notification.requestPermission() === "granted") {
        status.textContent = "Connecting to your browser’s push service…"
        try {
          const subscription = await registration.pushManager.subscribe({
            userVisibleOnly: true, applicationServerKey: push.publicKey,
          })
          await api("/push", { subscription: subscription.toJSON() })
          subscribed = true
        } catch {
          // In this tab only. Never claim background delivery without a server subscription.
          foreground = true
        }
      }
      update()
    } catch {
      status.textContent = "Could not change alerts. Check the connection and try again."
    } finally { button.disabled = false }
  }
}
