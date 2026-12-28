/* Share community contributions using the native share sheet or clipboard. */
(() => {
  document.addEventListener("click", async event => {
    const button = event.target.closest("[data-community-share], [data-community-share-current]");
    if (!button) return;
    const id = button.hasAttribute("data-community-share-current")
      ? new URLSearchParams(location.search).get("id")
      : decodeURIComponent(button.getAttribute("data-community-share") || "");
    if (!id) return;
    const url = `${location.origin}/communities/discussion-details.html?id=${encodeURIComponent(id)}`;
    try {
      if (navigator.share) await navigator.share({ title: "Buddy community contribution", url });
      else if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(url); button.setAttribute("aria-label", "Link copied"); button.title = "Link copied"; }
      else window.prompt("Copy this link", url);
    } catch (error) { if (error?.name !== "AbortError") console.warn("Could not share contribution", error); }
  });
})();
