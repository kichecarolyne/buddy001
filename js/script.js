document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll("[data-year]").forEach(element => {
    element.textContent = String(new Date().getFullYear());
  });

  document.querySelectorAll("[data-logout]").forEach(button => {
    if (button.dataset.logoutBound === "true") return;
    button.dataset.logoutBound = "true";
    button.addEventListener("click", async event => {
      event.preventDefault();
      if (button.dataset.loggingOut === "true") return;
      button.dataset.loggingOut = "true";
      button.setAttribute("aria-busy", "true");
      button.disabled = true;
      const label = button.querySelector("span");
      if (label) label.textContent = "Logging out…";
      else button.textContent = "Logging out…";
      try {
        await window.BuddyAuth.logout();
      } catch (error) {
        // Keep the public app accessible even if the auth client has no session.
        console.error("Could not complete Buddy logout:", error);
        window.location.replace("/index.html");
      }
    });
  });
});
