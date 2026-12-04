(function () {
  const tabs = Array.from(document.querySelectorAll(".tab[data-view]"));
  const panels = Array.from(document.querySelectorAll(".panel-group[data-panel]"));
  const sidebar = document.getElementById("sidebar");
  const menuToggle = document.getElementById("menuToggle");
  const printBtn = document.getElementById("printBtn");

  function setView(view) {
    tabs.forEach((tab) => {
      const active = tab.dataset.view === view;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
    panels.forEach((panel) => {
      panel.hidden = view !== "all" && panel.dataset.panel !== view;
    });
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      setView(tab.dataset.view || "all");
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  // Sidebar navigation switches view back to "all" if target panel is hidden
  const navLinks = Array.from(document.querySelectorAll(".sidebar a[href^='#']"));
  navLinks.forEach((link) => {
    link.addEventListener("click", () => {
      const group = link.dataset.group;
      const activeTab = tabs.find((t) => t.classList.contains("is-active"));
      const currentView = activeTab ? activeTab.dataset.view : "all";
      if (currentView !== "all" && group && currentView !== group) {
        setView("all");
      }
      if (sidebar && sidebar.classList.contains("is-open")) {
        sidebar.classList.remove("is-open");
        if (menuToggle) menuToggle.setAttribute("aria-expanded", "false");
      }
    });
  });

  if (menuToggle && sidebar) {
    menuToggle.addEventListener("click", () => {
      const open = sidebar.classList.toggle("is-open");
      menuToggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  if (printBtn) {
    printBtn.addEventListener("click", () => window.print());
  }

  // Priority filter for problem tables
  const prioChips = Array.from(document.querySelectorAll("[data-prio-filter]"));
  const problemRows = Array.from(document.querySelectorAll("tr[data-prio]"));

  prioChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      const want = chip.dataset.prioFilter || "all";
      prioChips.forEach((c) => c.classList.toggle("is-active", c === chip));
      problemRows.forEach((row) => {
        row.hidden = want !== "all" && row.dataset.prio !== want;
      });
    });
  });

  // Lightbox
  const shotButtons = Array.from(document.querySelectorAll(".shot-btn"));
  const lightbox = document.getElementById("lightbox");
  const lbImg = document.getElementById("lbImg");
  const lbCaption = document.getElementById("lbCaption");
  const lbDevice = document.getElementById("lbDevice");
  const lbSection = document.getElementById("lbSection");
  const lbCounter = document.getElementById("lbCounter");
  const lbPrev = document.getElementById("lbPrev");
  const lbNext = document.getElementById("lbNext");
  const lbClose = document.getElementById("lbClose");

  let activeIndex = -1;
  let visibleShots = shotButtons;

  function showShot(idx) {
    if (!visibleShots.length) return;
    activeIndex = (idx + visibleShots.length) % visibleShots.length;
    const btn = visibleShots[activeIndex];
    lbImg.src = btn.dataset.src || "";
    lbImg.alt = btn.dataset.caption || "";
    lbCaption.textContent = btn.dataset.caption || "";
    lbDevice.textContent = btn.dataset.device || "";
    lbSection.textContent = btn.dataset.section || "";
    lbCounter.textContent = (activeIndex + 1) + " / " + visibleShots.length;
  }

  function openLightbox(clickedBtn) {
    visibleShots = shotButtons.filter((b) => {
      const panel = b.closest(".panel-group");
      return !panel || !panel.hidden;
    });
    const idx = visibleShots.indexOf(clickedBtn);
    if (idx < 0) return;
    lightbox.hidden = false;
    document.body.style.overflow = "hidden";
    showShot(idx);
    lbClose.focus();
  }

  function closeLightbox() {
    lightbox.hidden = true;
    document.body.style.overflow = "";
    lbImg.src = "";
  }

  shotButtons.forEach((btn) => {
    btn.addEventListener("click", () => openLightbox(btn));
  });

  lbPrev.addEventListener("click", () => showShot(activeIndex - 1));
  lbNext.addEventListener("click", () => showShot(activeIndex + 1));
  lbClose.addEventListener("click", closeLightbox);

  lightbox.addEventListener("click", (e) => {
    if (e.target && e.target.dataset && e.target.dataset.close) {
      closeLightbox();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (lightbox.hidden) return;
    if (e.key === "Escape") closeLightbox();
    else if (e.key === "ArrowLeft") showShot(activeIndex - 1);
    else if (e.key === "ArrowRight") showShot(activeIndex + 1);
  });

  // Scroll spy for sidebar active link
  const targets = Array.from(document.querySelectorAll("main [id]")).filter((el) =>
    navLinks.some((a) => a.getAttribute("href") === "#" + el.id)
  );
  if ("IntersectionObserver" in window && targets.length) {
    const linkById = new Map(navLinks.map((a) => [a.getAttribute("href").slice(1), a]));
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            navLinks.forEach((a) => a.classList.remove("is-active"));
            const link = linkById.get(entry.target.id);
            if (link) link.classList.add("is-active");
          }
        }
      },
      { rootMargin: "-15% 0px -75% 0px" }
    );
    targets.forEach((t) => observer.observe(t));
  }
})();
