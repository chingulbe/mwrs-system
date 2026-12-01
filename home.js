const termsModal = document.getElementById("termsModal");
document.addEventListener("click", event => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.closest("[data-open-terms]")) {
    event.preventDefault();
    if (termsModal && !termsModal.open) termsModal.showModal();
  } else if (target.closest("[data-close-terms]") && termsModal && termsModal.open) {
    termsModal.close();
  }
});

const ratingApiBase = window.MWRS_API_BASE || `${window.location.origin}/api`;
const homeStationClosedDialog = document.getElementById("homeStationClosedDialog");
const homeOrderLinks = document.querySelectorAll("#orderWaterNowBtn, .product-btn, .container-purchase-bar");
let homeStationOpen = null;

async function readHomeStationOpen() {
  let response;
  try {
    response = await fetch(`${ratingApiBase}/station/status`, { credentials: "include", cache: "no-store" });
  } catch (error) {
    throw new Error("Unable to reach the station status service. Please try again.");
  }
  let result;
  try {
    result = await response.json();
  } catch (error) {
    throw new Error("The station status service returned an unreadable response.");
  }
  if (!response.ok || !result?.success || typeof result?.data?.stationOpen !== "boolean") {
    throw new Error(result?.message || "Unable to verify station status.");
  }
  return result.data.stationOpen;
}

function pollHomeStationStatus() {
  readHomeStationOpen()
    .then(open => { homeStationOpen = open; })
    .catch(error => console.warn("Unable to refresh station status.", error));
}

pollHomeStationStatus();
setInterval(pollHomeStationStatus, 15000);

fetch(`${ratingApiBase}/ratings/summary`)
  .then(response => response.ok ? response.json() : Promise.reject(new Error("Rating service unavailable")))
  .then(result => {
    if (!result.success) throw new Error(result.message || "Rating service unavailable");
    const summary = result.data;
    document.getElementById("homeRatingAverage").textContent = Number(summary.average || 0).toFixed(1);
    document.getElementById("homeRatingCount").textContent = `based on ${Number(summary.count || 0)} reviews`;
  })
  .catch(() => { document.getElementById("homeRatingCount").textContent = "Customer reviews"; });

homeOrderLinks.forEach(link => {
  const isCustomerLoggedIn = Boolean(localStorage.getItem("mwrs_token_customer") || localStorage.getItem("mwrs_user_customer"));
  link.href = isCustomerLoggedIn ? "user.html#order" : "auth.html#login";
  link.addEventListener("click", async event => {
    event.preventDefault();
    try {
      homeStationOpen = await readHomeStationOpen();
      if (!homeStationOpen) {
        if (!homeStationClosedDialog.open) homeStationClosedDialog.showModal();
        return;
      }
      if (!isCustomerLoggedIn) sessionStorage.setItem("mwrs_post_login_target", "customer-order");
      window.location.assign(link.href);
    } catch (error) {
      showToast(error.message || "Unable to verify station status. Please try again.", "⚠️");
    }
  });
});

function showToast(message, icon = "💧") {
  const container = document.getElementById("toastContainer");
  const toast = document.createElement("div");
  toast.className = "toast-alert";
  toast.innerHTML = `<span>${icon}</span> <span>${message}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(10px)";
    toast.style.transition = "opacity 0.3s ease, transform 0.3s ease";
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

const mobileMenuToggle = document.getElementById("mobileMenuToggle");
const mobileNavDrawer = document.getElementById("mobileNavDrawer");

function closeMobileMenu() {
  if (mobileNavDrawer) mobileNavDrawer.classList.remove("active");
}

if (mobileNavDrawer) {
  mobileNavDrawer.querySelectorAll("[data-close-mobile-menu]").forEach(link => {
    link.addEventListener("click", closeMobileMenu);
  });
}

if (mobileMenuToggle) {
  mobileMenuToggle.addEventListener("click", () => {
    if (mobileNavDrawer) mobileNavDrawer.classList.toggle("active");
  });
}

const logoRefreshBtn = document.getElementById("logoRefreshBtn");
const refreshOverlay = document.getElementById("refreshOverlay");

if (logoRefreshBtn) {
  logoRefreshBtn.addEventListener("click", event => {
    event.preventDefault();
    logoRefreshBtn.classList.add("refreshing");
    refreshOverlay.classList.add("active");

    setTimeout(() => {
      document.body.style.opacity = "0";
      document.body.style.transition = "opacity 0.3s ease";

      setTimeout(() => {
        window.location.reload();
      }, 300);
    }, 850);
  });
}

const faqItems = document.querySelectorAll(".faq-item");
faqItems.forEach(item => {
  const button = item.querySelector(".faq-question-btn");
  button.addEventListener("click", () => {
    const isActive = item.classList.contains("active");
    faqItems.forEach(faqItem => faqItem.classList.remove("active"));
    if (!isActive) item.classList.add("active");
  });
});

const stationCard = document.getElementById("stationCard");
if (stationCard) {
  stationCard.addEventListener("mousemove", event => {
    const rect = stationCard.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    const rotateX = ((y - centerY) / centerY) * -4.5;
    const rotateY = ((x - centerX) / centerX) * 4.5;
    stationCard.style.transform = `perspective(1000px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) translateY(-8px) scale(1.02)`;
  });

  stationCard.addEventListener("mouseleave", () => {
    stationCard.style.transform = "perspective(1000px) rotateX(0deg) rotateY(0deg) translateY(0) scale(1)";
  });

  stationCard.addEventListener("click", () => {
    showToast("Mangao's Water Station: 16-Stage filtration racks & hygienic bottling.", "💧");
  });
}
