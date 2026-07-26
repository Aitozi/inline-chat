const toast = document.querySelector(".copy-toast");
let toastTimer;

document.querySelector("[data-copy]").addEventListener("click", async (event) => {
  try {
    await navigator.clipboard.writeText(event.currentTarget.dataset.copy);
    event.currentTarget.textContent = "Copied";
    toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      event.currentTarget.textContent = "Copy";
      toast.classList.remove("is-visible");
    }, 1600);
  } catch {
    event.currentTarget.textContent = "Select & copy";
  }
});
