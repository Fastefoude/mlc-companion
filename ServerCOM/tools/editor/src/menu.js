// src/menu.js

function closeAllMenus(exceptMenu = null) {
  document.querySelectorAll(".menu.open").forEach((menu) => {
    if (exceptMenu && menu === exceptMenu) return;
    menu.classList.remove("open");

    const trigger = menu.querySelector("[data-menu-trigger]");
    if (trigger) {
      trigger.setAttribute("aria-expanded", "false");
    }
  });
}

// Empêche les clics internes au menu de remonter au document
document.querySelectorAll(".menu-content").forEach((menuContent) => {
  menuContent.addEventListener("click", (e) => {
    e.stopPropagation();
  });
});

document.addEventListener("click", (e) => {
  const trigger = e.target.closest("[data-menu-trigger]");
  const menu = e.target.closest(".menu");

  // Clic sur un trigger de menu
  if (trigger && menu) {
    e.preventDefault();
    e.stopPropagation();

    const isOpen = menu.classList.contains("open");
    closeAllMenus(menu);
    menu.classList.toggle("open", !isOpen);
    trigger.setAttribute("aria-expanded", String(!isOpen));
    return;
  }

  // Clic sur un bouton d'action (mais pas un champ de formulaire)
  const actionButton = e.target.closest(".menu-content .menu-item");
  const isFormElement = e.target.closest(
    "input, select, textarea, label, details"
  );

  if (actionButton && !isFormElement) {
    closeAllMenus();
    return;
  }

  // Clic ailleurs
  closeAllMenus();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeAllMenus();
  }
});
