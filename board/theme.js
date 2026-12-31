// Run before the first paint, including when this device is still unpaired.
(() => {
  const root = document.documentElement
  const light = matchMedia("(prefers-color-scheme: light)")
  const key = "orchestrino.theme"
  function apply(value) {
    const mode = value === "light" || value === "dark" ? value : "system"
    root.dataset.mode = mode
    root.dataset.theme = mode === "system" ? (light.matches ? "light" : "dark") : mode
    document.querySelector('meta[name="theme-color"]').content = root.dataset.theme === "dark" ? "#111316" : "#faf9f5"
    const select = document.getElementById("theme")
    if (select) select.value = mode
  }
  let saved
  try { saved = localStorage.getItem(key) } catch {}
  apply(saved)
  light.addEventListener("change", () => apply(root.dataset.mode))
  window.addEventListener("storage", e => {
    if (e.key === key || e.key === null) apply(e.newValue)
  })
  document.addEventListener("DOMContentLoaded", () => {
    const select = document.getElementById("theme")
    select.value = root.dataset.mode
    select.onchange = () => {
      apply(select.value)
      try { localStorage.setItem(key, select.value) } catch {}
    }
  })
})()
