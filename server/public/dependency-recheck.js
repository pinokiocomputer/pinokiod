(() => {
  const recheck = document.querySelector("[data-dependency-recheck]")
  const status = document.querySelector("[data-dependency-recheck-status]")
  const controls = Array.from(document.querySelectorAll('[data-dependency-action], [form="install-form"]'))
  const installForm = document.querySelector("#install-form")
  let busy = false

  const setBusy = (value) => {
    busy = value
    controls.forEach((control) => { control.disabled = value })
  }

  if (installForm) {
    installForm.addEventListener("submit", (event) => {
      if (busy) {
        event.preventDefault()
        return
      }
      setBusy(true)
    })
  }

  if (recheck) {
    recheck.addEventListener("click", async () => {
      if (busy) return
      setBusy(true)
      if (status) status.textContent = "Checking dependencies..."
      try {
        const response = await fetch("/dependencies/recheck", { method: "POST" })
        const result = await response.json()
        if (!response.ok || result.error) throw new Error(result.error || "Unable to recheck dependencies.")
        window.location.reload()
      } catch (error) {
        if (status) status.textContent = error.message || "Unable to recheck dependencies."
        setBusy(false)
      }
    })
  }
})()
