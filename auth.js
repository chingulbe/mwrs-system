/* ==========================================================================
   Mangao's Water Refilling Station - one script for all pages

   auth.html   ->  #login  #signup  #forgot
                   (customers -> user.html, washers -> washer.html, admins -> admin.html, riders -> rider.html after login)
   user.html   ->  #dashboard  #order  #history  #settings  #profile
                   (needs a customer login, otherwise back to auth.html#login)
   washer.html ->  #dashboard  #walkin  #queue  #profile
                   (needs a washer login, otherwise back to auth.html#login)
   admin.html  ->  #overview  #pos  #orders  #inventory  #expenses  #users  #profile
                   (needs an admin login, otherwise back to auth.html#login)
   rider.html  ->  #dashboard  #assigned  #history  #profile
                   (needs a rider login, otherwise back to auth.html#login)

   Each part only runs on the page that has its elements.
   ========================================================================== */

const defaultMWRSOrigin = window.location.origin;
const MWRS_API_BASE = window.MWRS_API_BASE || `${defaultMWRSOrigin}/api`;
const STATION_CLOSED_ORDER_MESSAGE = "Mangao's Water Refilling Station is currently closed and not accepting orders right now.";
const LEGACY_USER_KEYS = { customer: "mwrs_user", admin: "mwrsA_user", washer: "mwrs_washer", rider: "mwrs_rider" };
const CUSTOMER_NAME_PATTERN = /^[A-Za-zÀ-ÿÑñ\s.'-]+$/;
const CUSTOMER_NAME_INVALID_CHARACTERS = /[^A-Za-zÀ-ÿÑñ\s.'-]/g;
const CUSTOMER_PHONE_PATTERN = /^09\d{9}$/;

function bindCustomerNameInput(input) {
  if (!input) return;
  input.minLength = 2;
  input.addEventListener("input", () => {
    input.value = input.value.replace(CUSTOMER_NAME_INVALID_CHARACTERS, "");
  });
}

function bindCustomerPhoneInput(input) {
  if (!input) return;
  input.type = "tel";
  input.inputMode = "numeric";
  input.maxLength = 11;
  input.pattern = "[0-9]{11}";
  input.addEventListener("input", () => {
    input.value = input.value.replace(/\D/g, "").slice(0, 11);
  });
}

function isValidCustomerName(value) {
  const name = String(value || "").trim();
  return name.length >= 2 && CUSTOMER_NAME_PATTERN.test(name);
}

function isValidCustomerPhone(value, required = false) {
  const phone = String(value || "").trim();
  return (!required && !phone) || CUSTOMER_PHONE_PATTERN.test(phone);
}

function normalizeSessionRole(role) {
  return role === "user" ? "customer" : role;
}

function getPortalRole() {
  const explicitRole = document.body?.dataset.mwrsRole;
  if (explicitRole) return normalizeSessionRole(explicitRole);
  if (document.getElementById("adminApp")) return "admin";
  if (document.getElementById("washerApp")) return "washer";
  if (document.getElementById("riderApp")) return "rider";
  if (document.getElementById("portalApp")) return "customer";
  return null;
}

function getPortalUser(role = getPortalRole()) {
  if (!role) return null;
  const key = `mwrs_user_${role}`;
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "null");
    if (stored) return stored;
    const legacy = JSON.parse(localStorage.getItem(LEGACY_USER_KEYS[role]) || "null");
    if (legacy) {
      localStorage.setItem(key, JSON.stringify(legacy));
      return legacy;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return null;
}

function getPortalToken(role = getPortalRole()) {
  if (!role) return null;
  const key = `mwrs_token_${role}`;
  let token = localStorage.getItem(key);
  if (token) return token;
  if (normalizeSessionRole(localStorage.getItem("mwrs_role")) !== role) return null;
  token = localStorage.getItem("mwrs_token");
  if (token) {
    localStorage.setItem(key, token);
    localStorage.removeItem("mwrs_token");
  }
  return token;
}

function clearInvalidSession(path, response, result) {
  if (path.startsWith("/auth/")) return;
  const message = String(result?.message || "");
  const invalidSession = response.status === 401 ||
    (response.status === 403 && /(?:session|token).*(?:invalid|expired)|(?:invalid|expired).*(?:session|token)/i.test(message));
  if (!invalidSession) return;

  const role = getPortalRole();
  if (!role) return;
  localStorage.removeItem(`mwrs_token_${role}`);
  localStorage.removeItem(`mwrs_user_${role}`);
  localStorage.removeItem(LEGACY_USER_KEYS[role]);
  if (normalizeSessionRole(localStorage.getItem("mwrs_role")) === role) {
    localStorage.removeItem("mwrs_token");
    localStorage.removeItem("mwrs_role");
  }
  if (["adminApp", "washerApp", "riderApp", "portalApp"].some(id => document.getElementById(id))) {
    window.location.replace("auth.html#login");
  }
}

async function mwrsRequest(path, options = {}) {
  let response;
  const token = getPortalToken();
  try {
    response = await fetch(`${MWRS_API_BASE}${path}`, {
      ...options,
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...options.headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    });
  } catch (error) {
    throw new Error("Can't reach the MWRS server. Check that the backend is running, then try again.");
  }

  const responseText = await response.text();
  let result = null;
  if (responseText) {
    try { result = JSON.parse(responseText); } catch (error) { result = null; }
  }
  clearInvalidSession(path, response, result);
  if (!response.ok) {
    const err = new Error(result?.message || `The server returned an error (${response.status}). Please try again.`);
    err.status = response.status;
    err.data = result?.data;
    err.errors = result?.errors;
    throw err;
  }
  if (!result || typeof result !== "object") {
    throw new Error("The server returned an unreadable response. Please try again.");
  }
  if (!result.success) {
    const err = new Error(result.message || "The request could not be completed.");
    err.status = response.status;
    err.data = result.data;
    err.errors = result.errors;
    throw err;
  }
  return result.data;
}

function staffAttendanceControlHtml(role) {
  return `<div class="staff-attendance-control" data-attendance-control="${role}">
    <button class="btn sm" type="button" data-attendance-action disabled>Loading</button>
    <small data-attendance-status aria-live="polite">Checking attendance</small>
  </div>`;
}

function attendanceTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

async function refreshStaffAttendance(role, showFailure = false) {
  const control = document.querySelector(`[data-attendance-control="${role}"]`);
  if (!control) return;
  const button = control.querySelector("[data-attendance-action]");
  const status = control.querySelector("[data-attendance-status]");
  button.disabled = true;
  try {
    const attendance = await mwrsRequest("/staff/attendance/today");
    if (attendance.current) {
      button.textContent = "Clock out";
      button.dataset.action = "clock-out";
      const currentDate = String(attendance.current.work_date || attendance.work_date).slice(0, 10);
      status.textContent = `Clocked in ${currentDate}: ${attendanceTime(attendance.current.clock_in_at)}`;
      button.disabled = false;
    } else if (attendance.clocked_out_today) {
      button.textContent = "Clocked out";
      button.dataset.action = "";
      status.textContent = "Attendance recorded today";
    } else {
      button.textContent = "Clock in";
      button.dataset.action = "clock-in";
      status.textContent = "Not clocked in today";
      button.disabled = false;
    }
  } catch (error) {
    button.textContent = "Attendance unavailable";
    button.dataset.action = "";
    status.textContent = "Unable to load attendance";
    if (showFailure) showToast(error.message, "⚠️");
  }
}

const staffAttendancePollers = new Set();
function bindStaffAttendance(role) {
  const control = document.querySelector(`[data-attendance-control="${role}"]`);
  if (!control) return;
  const button = control.querySelector("[data-attendance-action]");
  button.onclick = async () => {
    const action = button.dataset.action;
    if (!action) return;
    button.disabled = true;
    try {
      await mwrsRequest(`/staff/attendance/${action}`, { method: "POST", body: {} });
      showToast(action === "clock-in" ? "Time-in recorded" : "Time-out recorded", "✅");
      await refreshStaffAttendance(role, true);
    } catch (error) {
      showToast(error.message, "⚠️");
      await refreshStaffAttendance(role);
    }
  };
  refreshStaffAttendance(role, true);
  if (!staffAttendancePollers.has(role)) {
    staffAttendancePollers.add(role);
    setInterval(() => {
      if (document.visibilityState === "visible") refreshStaffAttendance(role);
    }, 30000);
  }
}

async function mwrsUpload(path, file) {
  const body = new FormData();
  body.append("photo", file);
  let response;
  const token = getPortalToken();
  try {
    response = await fetch(`${MWRS_API_BASE}${path}`, {
      method: "POST",
      credentials: "include",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body
    });
  } catch (error) {
    throw new Error("Can't reach the MWRS server. Check that the backend is running, then try again.");
  }
  const text = await response.text();
  let result = null;
  try { result = text ? JSON.parse(text) : null; } catch (error) { result = null; }
  clearInvalidSession(path, response, result);
  if (!response.ok) {
    const error = new Error(result?.message || `The server returned an error (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  if (!result || !result.success) throw new Error(result?.message || "The server returned an unreadable response.");
  return result.data;
}

function resolvePhotoUrl(url) {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("data:") || trimmed.startsWith("blob:") || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  const cleanPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${defaultMWRSOrigin}${cleanPath}`;
}

function renderAvatarHtml(name, photoUrl, extraClass = "") {
  const inits = String(name || "").split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join("").toUpperCase() || "U";
  const resolved = resolvePhotoUrl(photoUrl);
  if (resolved) {
    const escName = String(name || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const escInitials = inits.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const cls = extraClass ? ` class="${extraClass}"` : "";
    return `<img src="${resolved}" alt="${escName}"${cls} data-avatar-fallback="${escInitials}">`;
  }
  return inits;
}

document.addEventListener("error", event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.dataset.avatarFallback) return;
  const fallback = image.dataset.avatarFallback;
  delete image.dataset.avatarFallback;
  if (image.parentElement) image.parentElement.textContent = fallback;
}, true);

function getStoredRole() {
  const role = getPortalRole();
  if (!role) return null;
  const user = getPortalUser(role);
  if (user?.role && normalizeSessionRole(user.role) === role) return role;
  return getPortalToken(role) ? role : null;
}

function cacheAuthenticatedUser(user, token) {
  const role = normalizeSessionRole(user.role);
  if (!LEGACY_USER_KEYS[role]) throw new Error("This account has an unsupported role.");
  const existing = getPortalUser(role);
  const existingPhoto = existing?.photo_url || existing?.photo || "";
  const photo = user.photo_url || user.photo || existingPhoto || "";
  const fullName = user.full_name || user.name;
  const account = {
    id: user.id,
    full_name: fullName,
    name: fullName,
    email: user.email,
    phone: user.phone || "",
    address: user.address || "",
    role: user.role,
    photo_url: photo,
    photo: photo
  };
  if (token) localStorage.setItem(`mwrs_token_${role}`, token);
  localStorage.setItem(`mwrs_user_${role}`, JSON.stringify(account));
  if (role === "customer" && account.address) {
    let addresses = [];
    try { addresses = JSON.parse(localStorage.getItem("mwrs_addresses") || "[]"); } catch (error) { addresses = []; }
    const defaultAddress = addresses.find(address => address.def);
    if (defaultAddress) defaultAddress.line = account.address;
    else addresses.unshift({ label: "Home", line: account.address, phone: account.phone, def: true });
    addresses.forEach((address, index) => { address.def = index === addresses.indexOf(defaultAddress || addresses[0]); });
    localStorage.setItem("mwrs_addresses", JSON.stringify(addresses));
  }
}

function authDestination(role) {
  const requestedOrder = sessionStorage.getItem("mwrs_post_login_target") === "customer-order";
  sessionStorage.removeItem("mwrs_post_login_target");
  role = normalizeSessionRole(role);
  if (role === "customer" && requestedOrder) return "user.html#order";
  return { admin: "admin.html", rider: "rider.html", washer: "washer.html", customer: "user.html" }[role];
}

let pendingVerificationEmail = "";

function customerOrderFromApi(order) {
  const comment = String(order.review_comment || order.comment || "").trim();
  const rating = Number(order.review_rating ?? order.rating) || 0;
  // Strictly check for an existing valid review payload
  const hasReviewed = Boolean(order.has_reviewed ?? (rating > 0 && comment.length > 0));
  return {
    id: order.id,
    orderCode: order.order_code,
    item: order.product_name,
    qty: Number(order.quantity),
    container: order.container_option,
    containerMode: order.container_mode || order.containerMode ||
      (String(order.container_option || "").toLowerCase().includes("borrow") ? "borrow" : "own"),
    address: order.delivery_address || "Store pickup",
    total: Number(order.total_amount),
    status: order.status,
    date: order.created_at,
    containerType: order.container_type || order.product_name || order.container_option || "Gallon",
    damageReport: order.damageReport || order.damage_report || null,
    reportable: true,
    rating: hasReviewed ? rating : 0,
    comment: hasReviewed ? comment : "",
    hasReviewed: hasReviewed,
    payment_method: order.payment_method || "Cash on Delivery",
    payment_status: Boolean(order.payment_status),
    payment_ref: order.payment_ref || null
  };
}

function containerModeBadge(o) {
  const option = [
    o.containerMode,
    o.container_mode,
    o.containerOption,
    o.container_option,
    o.gallonOption,
    o.container
  ].find(value => value != null && String(value).trim() !== "");
  const normalizedOption = String(option ?? "").trim().toLowerCase();
  const borrowValue = o.isBorrow ?? o.borrow;
  const isBorrow = normalizedOption
    ? normalizedOption === "borrow" || normalizedOption === "borrow container"
    : typeof borrowValue === "string"
      ? /^(true|1|yes|borrow|borrow container)$/i.test(borrowValue.trim())
      : borrowValue === true || borrowValue === 1;

  return isBorrow
    ? '<span class="pill amber">Borrow Container</span>'
    : '<span class="pill blue">Own Container</span>';
}

function escapeNotificationHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[character]));
}

const NOTIFICATION_BRAND = "Mangao's Water Refilling Station";

function brandedNotificationTitle(title) {
  const cleanTitle = String(title || "Notification").trim();
  if (!cleanTitle.toLowerCase().startsWith(NOTIFICATION_BRAND.toLowerCase())) {
    return `${NOTIFICATION_BRAND} • ${cleanTitle}`;
  }
  const suffix = cleanTitle.slice(NOTIFICATION_BRAND.length).replace(/^[\s•·:–—-]+/, "").trim();
  return suffix ? `${NOTIFICATION_BRAND} • ${suffix}` : NOTIFICATION_BRAND;
}

function notificationDestination(role, notification) {
  const type = String(notification.type || notification.notification_type || "").toLowerCase();
  const text = `${notification.title || ""} ${notification.message || ""}`.toLowerCase();
  const isContainerReturn = type.includes("container_return") || text.includes("container return");
  const isReview = type.includes("rating") || type.includes("review") || text.includes("customer review") || text.includes("rated order");
  const isInventoryAlert = /stock|inventory|tank/.test(type) || /low stock|inventory alert|tank alert|tank is low/.test(text);
  const isOrderUpdate = /order|delivery|refill_queue/.test(type) || /\border\b|\bdelivery\b|\bdelivered\b/.test(text);
  const isDamageReport = type === "damage_report";

  if (role === "admin" && isDamageReport) return "orders";
  if (isContainerReturn) {
    if (role === "admin") return "walkin";
    if (role === "rider") return "assigned";
    if (role === "washer") return "queue";
  }
  if (role === "admin" && isReview) return "overview";
  if (role === "admin" && isInventoryAlert) return "inventory";
  if (isOrderUpdate) {
    if (role === "admin") return "orders";
    if (role === "washer") return "queue";
    if (role === "rider") return "assigned";
    if (role === "customer") return "history";
  }
  if (role === "customer" && type === "container_return_completed") return "history";
  return null;
}

function containerReturnCards(requests, escapeHtml) {
  if (!Array.isArray(requests) || !requests.length) return "";
  return `<section class="card container-return-section">
    <div class="card-head"><div><h3>Active container return requests</h3><p class="hint">Confirm the gallons received to update the customer balance and station inventory.</p></div><span class="pill amber">${requests.length} pending</span></div>
    <div class="container-return-list">${requests.map(request => `<article class="container-return-card">
      <div class="container-return-details">
        <div class="container-return-heading"><b>${escapeHtml(request.customer_name || "Customer")}</b><span class="pill amber">Pending return</span></div>
        <p><b>${Number(request.quantity)} gallon${Number(request.quantity) === 1 ? "" : "s"}</b> · ${escapeHtml(request.method)}</p>
        ${request.delivery_address ? `<p>Pickup: ${escapeHtml(request.delivery_address)}</p>` : ""}
        ${request.customer_phone ? `<p>Phone: ${escapeHtml(request.customer_phone)}</p>` : ""}
        ${request.note ? `<p>Note: ${escapeHtml(request.note)}</p>` : ""}
        <small>${request.created_at ? new Date(request.created_at).toLocaleString() : ""}</small>
      </div>
      <button class="btn primary" type="button" data-mark-container-return="${escapeHtml(request.id)}">Mark Returned</button>
    </article>`).join("")}</div>
  </section>`;
}

function borrowedContainerReturnCards(records, requests, escapeHtml) {
  const activeRecords = Array.isArray(records)
    ? records.filter(record => !record.is_returned && Number(record.quantity) > Number(record.returned_quantity || 0))
    : [];
  if (!activeRecords.length) return "";
  return `<section class="card container-return-section">
    <div class="card-head"><div><h3>Borrowed gallons to return</h3><p class="hint">Confirm containers collected from customers.</p></div><span class="pill blue">${activeRecords.length} active</span></div>
    <div class="container-return-list">${activeRecords.map(record => {
      const pendingRequest = (Array.isArray(requests) ? requests : []).find(request =>
        Number(request.customer_id) === Number(record.customer_id) && request.status === "Pending"
      );
      const quantity = Number(record.quantity) - Number(record.returned_quantity || 0);
      return `<article class="container-return-card">
        <div class="container-return-details">
          <div class="container-return-heading"><b>${escapeHtml(record.customer_name || "Customer")}</b>${pendingRequest ? '<span class="pill amber">Container Return Requested</span>' : ""}</div>
          <p><b>${quantity} × ${escapeHtml(record.container_size)}</b> · ${escapeHtml(record.source || (record.order_id == null ? "Walk-in" : "Online Order"))}</p>
          ${record.customer_phone ? `<p>Phone: ${escapeHtml(record.customer_phone)}</p>` : ""}
          <small>${record.date_borrowed ? new Date(record.date_borrowed).toLocaleString() : ""}</small>
        </div>
        <button class="btn primary" type="button" data-mark-borrowed-return="${escapeHtml(record.id)}">Mark Returned</button>
      </article>`;
    }).join("")}</div>
  </section>`;
}

async function logoutMWRS() {
  try { await mwrsRequest("/auth/logout", { method: "POST" }); } catch (error) { /* Continue local logout if the API is unavailable. */ }
  const role = getPortalRole();
  if (role) {
    localStorage.removeItem(`mwrs_token_${role}`);
    localStorage.removeItem(`mwrs_user_${role}`);
    localStorage.removeItem(LEGACY_USER_KEYS[role]);
    if (normalizeSessionRole(localStorage.getItem("mwrs_role")) === role) {
      localStorage.removeItem("mwrs_token");
      localStorage.removeItem("mwrs_role");
    }
  }
  window.location.href = "auth.html#login";
}

/* ---------- Shared Currency & Formatting Helpers ---------- */
function peso(n) {
  return "₱" + Math.round(Number(n) || 0).toLocaleString("en-US");
}

/* ---------- Date Filtering Helpers (Shared across Admin, Rider, Washer) ---------- */
function getLocalDateString(d) {
  if (!d) return "";
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return "";
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const day = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function isOrderToday(d) {
  if (!d) return false;
  return getLocalDateString(d) === getLocalDateString(new Date());
}

function isOrderYesterday(d) {
  if (!d) return false;
  const yest = new Date();
  yest.setDate(yest.getDate() - 1);
  return getLocalDateString(d) === getLocalDateString(yest);
}

function isOrderThisWeek(d) {
  if (!d) return false;
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return false;
  const now = new Date();
  const dayOfWeek = (now.getDay() + 6) % 7;
  const monday = new Date(now);
  monday.setDate(now.getDate() - dayOfWeek);
  monday.setHours(0, 0, 0, 0);
  return dt.getTime() >= monday.getTime();
}

function matchesHistoryDate(orderDate, preset, customDate) {
  if (customDate) return getLocalDateString(orderDate) === customDate;
  if (preset === "today") return isOrderToday(orderDate);
  if (preset === "yesterday") return isOrderYesterday(orderDate);
  if (preset === "week") return isOrderThisWeek(orderDate);
  return true;
}

/* ---------- Toast (shared) ---------- */
function showToast(message, icon = '💧', duration = 3500) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  while (container.querySelectorAll('.toast-alert').length >= 2) {
    container.querySelector('.toast-alert').remove();
  }
  const toast = document.createElement('div');
  toast.className = 'toast-alert';
  toast.innerHTML = `<span>${icon}</span> <span>${message}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
    toast.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

/* ---------- Warn when style.css is an old copy (the page would look unstyled) ---------- */
function warnIfOldCss(appId) {
  return;
  const app = document.getElementById(appId);
  if (!app || getComputedStyle(app).display === "flex") return;
  const bar = document.createElement("div");
  bar.setAttribute("role", "alert");
  bar.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:99999;padding:12px 16px;background:#b42318;color:#fff;font:600 13px/1.4 sans-serif;text-align:center";
  bar.textContent = "Luma ang style.css na ginagamit ng page na ito. Palitan ng pinakabagong style.css (dapat nasa iisang folder kasama ng auth.js) at pindutin ang Ctrl+F5.";
  document.body.prepend(bar);
}

/* ---------- Universal Multi-Role Notification System ---------- */
const NotificationSystem = {
  pollingRoles: new Set(),
  roleStates: new Map(),
  registrationPromise: null,
  stateFor(role) {
    if (this.roleStates.has(role)) return this.roleStates.get(role);
    const key = `mwrs_notif_seen_${role}`;
    let seen = [];
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "[]");
      if (Array.isArray(saved)) seen = saved.map(String);
    } catch (error) {
      console.warn("Saved notification history could not be read.", error);
    }
    const state = {
      hasLoaded: localStorage.getItem(`mwrs_notif_initialized_${role}`) === "true",
      seenIds: new Set(seen)
    };
    this.roleStates.set(role, state);
    return state;
  },
  registerServiceWorker() {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return Promise.resolve(null);
    if (!this.registrationPromise) {
      this.registrationPromise = navigator.serviceWorker.register("/sw.js").catch(error => {
        console.error("Service worker registration failed.", error);
        this.registrationPromise = null;
        return null;
      });
    }
    return this.registrationPromise;
  },
  async showDeviceNotification(notification, role) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const title = brandedNotificationTitle(notification.title);
    const type = notification.type || notification.notification_type || "";
    const defaultRoute = role === "admin" ? "overview" : role === "washer" ? "queue" : role === "rider" ? "assigned" : "dashboard";
    const returnRoute = role === "admin" ? "walkin" : role === "washer" ? "queue" : "assigned";
    const orderRoute = role === "admin" ? "orders" : defaultRoute;
    const route = notificationDestination(role, notification) || (type === "container_return_request" ? returnRoute : type === "new_order" ? orderRoute : defaultRoute);
    const options = {
      body: String(notification.message || ""),
      icon: "/logo.png",
      badge: "/logo.png",
      tag: `mwrs-${role}-${notification.id}`,
      data: { url: `/${role === "customer" ? "user" : role}.html#${route}` }
    };
    try {
      const registration = await this.registerServiceWorker();
      const activeWorker = registration && registration.active;
      if (activeWorker && typeof MessageChannel === "function") {
        const shownByWorker = await new Promise(resolve => {
          const channel = new MessageChannel();
          let settled = false;
          const finish = shown => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            channel.port1.close();
            resolve(shown);
          };
          const timeout = setTimeout(() => finish(false), 2500);
          channel.port1.onmessage = event => finish(Boolean(event.data && event.data.shown));
          channel.port1.onmessageerror = () => finish(false);
          try {
            activeWorker.postMessage({ type: "MWRS_SHOW_NOTIFICATION", title, options }, [channel.port2]);
          } catch (error) {
            channel.port2.close();
            finish(false);
          }
        });
        if (shownByWorker) return;
      }
      if (registration && typeof registration.showNotification === "function") {
        await registration.showNotification(title, options);
      } else {
        new Notification(title, options);
      }
    } catch (error) {
      console.error("Device notification could not be displayed.", error);
    }
  },
  getBellHtml(role) {
    const canEnable = "Notification" in window && Notification.permission === "default";
    return `
      <div class="bell-wrapper" id="notifWrapper_${role}">
        <button class="bell-btn" type="button" aria-label="Notifications" id="notifBellBtn_${role}" title="Notifications">
          <svg viewBox="0 0 24 24"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 0 0 4 0"></path></svg>
          <span class="notif-badge" id="notifBadge_${role}">0</span>
        </button>
        <div class="notif-dropdown" id="notifDropdown_${role}">
          <div class="notif-header">
            <b>Notifications</b>
            <button type="button" class="mark-all-read-btn" id="notifMarkAll_${role}">Mark all as read</button>
          </div>
          <div class="notif-device-alerts" id="notifDeviceAlerts_${role}" style="display:${canEnable ? "block" : "none"}">
            <button type="button" class="btn sm" data-enable-device-alerts>Enable device alerts</button>
          </div>
          <div class="notif-list" id="notifList_${role}">
            <div class="notif-empty">No notifications</div>
          </div>
        </div>
      </div>
    `;
  },

  getMockDefaults(role) {
    const time = "Just now";
    switch (role) {
      case "customer":
        return [
          { id: "m1", title: "Order Ready", message: "Your water refill order has been prepared and sanitized.", time, read: false },
          { id: "m2", title: "Free Delivery Active", message: "Orders above 3 gallons qualify for prioritized rider dispatch.", time: "1h ago", read: true }
        ];
      case "washer":
        return [
          { id: "m3", title: "Refill Batch Queued", message: "4 Big Slim Gallons queued for washing & refill.", time, read: false },
          { id: "m4", title: "Tank Capacity", message: "60-gallon station tank is currently at optimal level.", time: "2h ago", read: true }
        ];
      case "rider":
        return [
          { id: "m5", title: "Delivery Ready", message: "Order #AZ-1054 is ready for delivery to 12 Rizal St.", time, read: false },
          { id: "m6", title: "Commission Logged", message: "₱40 delivery commission credited to your daily log.", time: "2h ago", read: true }
        ];
      case "admin":
        return [
          { id: "m7", title: "Station Health", message: "Daily production tracking is online and active.", time, read: false },
          { id: "m8", title: "Monthly Water Test", message: "Bacteriological laboratory test due in 3 days.", time: "1d ago", read: true }
        ];
      default:
        return [];
    }
  },

  bind(role) {
    let bellBtn = document.getElementById(`notifBellBtn_${role}`);
    let dropdown = document.getElementById(`notifDropdown_${role}`);
    let badge = document.getElementById(`notifBadge_${role}`);
    let listEl = document.getElementById(`notifList_${role}`);
    let markAllBtn = document.getElementById(`notifMarkAll_${role}`);
    let enableAlertsBtn;
    let alertsWrap;
    const state = this.stateFor(role);

    if (!bellBtn || !dropdown) return;
    this.registerServiceWorker();

    bellBtn.onclick = (e) => {
      e.stopPropagation();
      dropdown.classList.toggle("show");
    };

    if (!dropdown._hasOutsideListener) {
      document.addEventListener("click", (e) => {
        if (!dropdown.contains(e.target) && e.target !== bellBtn) {
          dropdown.classList.remove("show");
        }
      });
      dropdown._hasOutsideListener = true;
    }

    const renderList = (notifs) => {
      if (!listEl) return;
      const unreadCount = notifs.filter(n => !n.read && !n.is_read && !n.isRead).length;
      if (badge) {
        if (unreadCount > 0) {
          badge.textContent = unreadCount;
          badge.style.display = "inline-block";
        } else {
          badge.style.display = "none";
        }
      }

      if (!notifs.length) {
        listEl.innerHTML = '<div class="notif-empty">No notifications</div>';
        return;
      }

      listEl.innerHTML = notifs.map(n => {
        const isRead = n.read || n.is_read || n.isRead;
        const timeStr = n.time || (n.created_at ? new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : "Just now");
        return `
          <div class="notif-item ${isRead ? "" : "unread"}" data-notif-id="${escapeNotificationHtml(n.id)}">
            <b class="notif-item-title">${escapeNotificationHtml(n.title || "Notification")}</b>
            <p class="notif-item-msg">${escapeNotificationHtml(n.message || "")}</p>
            <small class="notif-item-time">${escapeNotificationHtml(timeStr)}</small>
          </div>
        `;
      }).join("");

      listEl.querySelectorAll(".notif-item").forEach(item => {
        item.setAttribute("role", "button");
        item.setAttribute("tabindex", "0");
        const activateNotification = async () => {
          const id = item.dataset.notifId;
          const found = notifs.find(x => String(x.id) === String(id));
          if (found) {
            found.read = true;
            found.is_read = true;
            found.isRead = true;
          }
          item.classList.remove("unread");
          try {
            await mwrsRequest(`/notifications/${id}/read`, { method: "PATCH" });
            localStorage.setItem(`mwrs_notifs_${role}`, JSON.stringify(notifs));
          } catch (error) {
            showToast(error.message || "Could not mark notification as read.", "⚠️");
          }
          const newUnread = notifs.filter(n => !n.read && !n.is_read && !n.isRead).length;
          if (badge) {
            badge.textContent = newUnread;
            badge.style.display = newUnread > 0 ? "inline-block" : "none";
          }
          const destination = found && notificationDestination(role, found);
          if (destination) {
            dropdown.classList.remove("show");
            if (location.hash !== `#${destination}`) location.hash = destination;
          }
        };
        item.onclick = activateNotification;
        item.onkeydown = event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            activateNotification();
          }
        };
      });
    };

    const fetchNotifications = async () => {
      bellBtn = document.getElementById(`notifBellBtn_${role}`);
      dropdown = document.getElementById(`notifDropdown_${role}`);
      badge = document.getElementById(`notifBadge_${role}`);
      listEl = document.getElementById(`notifList_${role}`);
      markAllBtn = document.getElementById(`notifMarkAll_${role}`);
      enableAlertsBtn = dropdown && dropdown.querySelector("[data-enable-device-alerts]");
      alertsWrap = document.getElementById(`notifDeviceAlerts_${role}`);
      if (enableAlertsBtn) {
        const shouldShowEnable = "Notification" in window && Notification.permission === "default";
        enableAlertsBtn.style.display = shouldShowEnable ? "inline-flex" : "none";
        if (alertsWrap) alertsWrap.style.display = shouldShowEnable ? "block" : "none";
        enableAlertsBtn.onclick = async () => {
          if (!("Notification" in window)) {
            showToast("This browser does not support device notifications.", "⚠️");
            return;
          }
          try {
            const permission = await Notification.requestPermission();
            if (permission !== "granted") {
              showToast("Device alerts were not enabled. You can change this in browser settings.", "⚠️");
              return;
            }
            await this.registerServiceWorker();
            enableAlertsBtn.style.display = "none";
            if (alertsWrap) alertsWrap.style.display = "none";
            showToast("Device alerts enabled.", "✅");
          } catch (error) {
            showToast(error.message || "Unable to enable device alerts.", "⚠️");
          }
        };
      }
      let notifs = [];
      try {
        const data = await mwrsRequest("/notifications");
        if (data && Array.isArray(data.list)) notifs = data.list;
        else if (Array.isArray(data)) notifs = data;
        notifs
            .filter(n => !(n.read || n.is_read || n.isRead) && !state.seenIds.has(String(n.id)))
            .filter(() => state.hasLoaded)
            .forEach(n => {
              if (document.visibilityState === "visible" &&
                  !(role === "washer" && ((n.type || n.notification_type) === "refill_queue" || n.title === "New refill batch"))) {
                showToast(n.title || n.message || "New notification", "🔔");
              }
              this.showDeviceNotification(n, role);
            });
        notifs.forEach(n => state.seenIds.add(String(n.id)));
        state.hasLoaded = true;
        try {
          localStorage.setItem(`mwrs_notif_seen_${role}`, JSON.stringify([...state.seenIds].slice(-150)));
          localStorage.setItem(`mwrs_notif_initialized_${role}`, "true");
        } catch (error) {
          console.warn("Notification history could not be saved.", error);
        }
        try { localStorage.setItem(`mwrs_notifs_${role}`, JSON.stringify(notifs)); } catch (error) {}
      } catch (err) {
        try {
          notifs = JSON.parse(localStorage.getItem(`mwrs_notifs_${role}`));
        } catch (e) {}
        if (!Array.isArray(notifs)) notifs = [];
      }
      renderList(notifs);
    };

    if (markAllBtn) {
      markAllBtn.onclick = async () => {
        try { await mwrsRequest("/notifications/read-all", { method: "PATCH" }); } catch (e) {}
        listEl.querySelectorAll(".notif-item").forEach(it => it.classList.remove("unread"));
        if (badge) badge.style.display = "none";
        showToast("All notifications marked as read", "✅");
      };
    }

    fetchNotifications();
    if (!this.pollingRoles.has(role)) {
      this.pollingRoles.add(role);
      setInterval(fetchNotifications, 15000);
    }
  }
};

/* ---------- Global Authentication & Helpers Export ---------- */
const MWRS_AUTH = {
  apiBase: MWRS_API_BASE,
  request: mwrsRequest,
  upload: mwrsUpload,
  cacheUser: cacheAuthenticatedUser,
  authDestination,
  logout: logoutMWRS,
  showToast,
  peso,
  getRole() {
    return getStoredRole();
  },
  getUser(role) {
    return getPortalUser(normalizeSessionRole(role || getPortalRole() || "rider"));
  },
  isAuthenticated(role) {
    const current = getStoredRole();
    if (!current || !getPortalToken(current)) return false;
    return role ? current === normalizeSessionRole(role) : true;
  },
  notifications: NotificationSystem,
  resolvePhotoUrl,
  renderAvatarHtml,
  helpers: {
    getLocalDateString,
    isOrderToday,
    isOrderYesterday,
    isOrderThisWeek,
    matchesHistoryDate
  }
};

window.MWRS_AUTH = MWRS_AUTH;
window.Auth = MWRS_AUTH;
window.peso = peso;
window.resolvePhotoUrl = resolvePhotoUrl;
window.renderAvatarHtml = renderAvatarHtml;

function escapeDamageHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[character]));
}

function damageReportActions(order) {
  if (!order.reportable) return "";
  const orderId = order.databaseId || order.dbId || order.order_id || order.id;
  if (orderId === undefined || orderId === null || orderId === "") return "";
  const customer = order.customer || order.customerName || order.customer_name || "Customer";
  const container = order.containerType || order.container_type || order.product_name || order.item || "Gallon";
  const quantity = Number(order.qty ?? order.quantity) || 1;
  const orderLabel = order.orderCode || order.code || order.order_code || order.id;
  const report = order.damageReport || order.damage_report || null;
  const orderAttrs = `data-report-damage="${escapeDamageHtml(orderId)}" data-damage-order-label="${escapeDamageHtml(orderLabel)}" data-damage-customer="${escapeDamageHtml(customer)}" data-damage-container="${escapeDamageHtml(container)}" data-damage-quantity="${quantity}"`;
  const reportBadge = report
    ? `<button type="button" class="damage-report-badge" data-view-damage="${escapeDamageHtml(orderId)}" data-damage-report="${escapeDamageHtml(JSON.stringify(report))}">Damaged Gallon</button>`
    : "";
  return `<span class="damage-report-actions">${reportBadge}<button type="button" class="btn sm" ${orderAttrs}>Report Damage</button></span>`;
}

function openDamageReportModal({ orderId, orderLabel, customer, container, quantity, report = null, viewOnly = false }) {
  const modal = document.getElementById("reportDamageModal");
  const form = document.getElementById("damageReportForm");
  if (!(modal instanceof HTMLDialogElement) || !form) return;

  const orderInput = document.getElementById("damageReportOrderId");
  const customerInput = document.getElementById("damageReportCustomerName");
  const containerInput = document.getElementById("damageReportContainerType");
  const reasonInput = document.getElementById("damageReportReason");
  const quantityInput = document.getElementById("damageReportQuantity");
  const notesInput = document.getElementById("damageReportNotes");
  const details = document.getElementById("damageReportExistingDetails");
  const submitButton = document.getElementById("damageReportSubmit");
  const closeButton = document.getElementById("damageReportClose");
  const title = document.getElementById("damageReportTitle");
  const description = document.getElementById("damageReportDescription");
  const limit = Math.max(1, Number(quantity) || 1);

  form.dataset.orderId = String(orderId);
  orderInput.value = String(report?.orderCode || orderLabel || orderId);
  customerInput.value = String(report?.customerName || customer || "");
  containerInput.value = String(report?.containerType || container || "");
  reasonInput.value = report?.reason || "Cracked / Leaking Gallon";
  quantityInput.min = "1";
  quantityInput.max = String(limit);
  quantityInput.value = String(Math.min(limit, Math.max(1, Number(report?.quantity) || 1)));
  notesInput.value = report?.notes || "";
  [customerInput, containerInput, orderInput].forEach(input => { input.readOnly = true; });
  reasonInput.disabled = Boolean(viewOnly);
  quantityInput.disabled = Boolean(viewOnly);
  notesInput.disabled = Boolean(viewOnly);
  submitButton.hidden = Boolean(viewOnly);
  closeButton.textContent = viewOnly ? "Close" : "Cancel";
  title.textContent = viewOnly ? "Damaged Gallon Report" : "Report Damaged Gallon";
  description.textContent = viewOnly
    ? "Review the damage details attached to this order."
    : "Submit a damage report linked to this order.";
  details.hidden = !viewOnly || !report;
  details.textContent = viewOnly && report
    ? `Reported by ${report.reportedBy || "Unknown"} (${report.reporterRole || "Unknown"}) · ${report.status || "Reported"} · ${report.reportedAt ? new Date(report.reportedAt).toLocaleString() : "Time unavailable"}`
    : "";

  if (modal.open) modal.close();
  modal.showModal();
}

document.addEventListener("click", event => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const reportButton = target.closest("[data-report-damage]");
  const viewButton = target.closest("[data-view-damage]");
  if (reportButton) {
    openDamageReportModal({
      orderId: reportButton.dataset.reportDamage,
      orderLabel: reportButton.dataset.damageOrderLabel,
      customer: reportButton.dataset.damageCustomer,
      container: reportButton.dataset.damageContainer,
      quantity: reportButton.dataset.damageQuantity
    });
  } else if (viewButton) {
    let report;
    try {
      report = JSON.parse(viewButton.dataset.damageReport || "null");
    } catch (error) {
      showToast("This damage report could not be displayed.", "⚠️");
      return;
    }
    if (report) openDamageReportModal({
      orderId: viewButton.dataset.viewDamage,
      customer: report.customerName,
      container: report.containerType,
      quantity: report.quantity,
      report,
      viewOnly: true
    });
  }
  if (target.closest("[data-close-damage-report]")) {
    const modal = document.getElementById("reportDamageModal");
    if (modal instanceof HTMLDialogElement && modal.open) modal.close();
  }
});

document.addEventListener("submit", async event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || form.id !== "damageReportForm") return;
  event.preventDefault();
  const quantityInput = document.getElementById("damageReportQuantity");
  const quantity = Number(quantityInput.value);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > Number(quantityInput.max)) {
    showToast(`Affected quantity must be from 1 to ${quantityInput.max}.`, "⚠️");
    quantityInput.focus();
    return;
  }

  const submitButton = document.getElementById("damageReportSubmit");
  const originalLabel = submitButton.textContent;
  submitButton.disabled = true;
  submitButton.textContent = "Submitting…";
  try {
    await mwrsRequest(`/orders/${encodeURIComponent(form.dataset.orderId)}/report-damage`, {
      method: "POST",
      body: {
        reason: document.getElementById("damageReportReason").value,
        quantity,
        notes: document.getElementById("damageReportNotes").value.trim()
      }
    });
    const modal = document.getElementById("reportDamageModal");
    if (modal instanceof HTMLDialogElement && modal.open) modal.close();
    showToast("Damaged gallon report submitted.", "✅");
    document.dispatchEvent(new CustomEvent("mwrs:damage-report-saved", {
      detail: { orderId: form.dataset.orderId }
    }));
  } catch (error) {
    showToast(error.message || "Unable to submit the damage report.", "⚠️");
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = originalLabel;
  }
});

document.addEventListener("click", function (event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  const openButton = target.closest("[data-open-terms]");
  const modal = document.getElementById("termsModal");
  if (openButton && modal instanceof HTMLDialogElement) {
    event.preventDefault();
    const acceptButton = modal.querySelector("[data-accept-terms]");
    const signupTerms = document.getElementById("terms");
    if (acceptButton) acceptButton.hidden = !signupTerms;
    if (!modal.open) modal.showModal();
    return;
  }

  if (target.closest("[data-close-terms]") && modal instanceof HTMLDialogElement) {
    modal.close();
    return;
  }

  if (target.closest("[data-accept-terms]") && modal instanceof HTMLDialogElement) {
    const signupTerms = document.getElementById("terms");
    if (signupTerms) {
      signupTerms.checked = true;
      signupTerms.dispatchEvent(new Event("change", { bubbles: true }));
    }
    modal.close();
  }
});

/* ##########################################################################
   AUTH PAGE (auth.html)
   ########################################################################## */
if (document.getElementById("view-login")) (function () {

/* ======================================================================
   BACKEND HOOKS (forgot password)
   Replace with real calls to your server. Resolve on success, reject on failure.
   ====================================================================== */
function apiSendCode(email) {
  return mwrsRequest("/auth/forgot-password/send-code", { method: "POST", body: { email } });
}
function apiVerifyCode(email, code) {
  return mwrsRequest("/auth/forgot-password/verify-code", { method: "POST", body: { email, code } });
}
function apiResetPassword(email, code, password) {
  return mwrsRequest("/auth/forgot-password/reset", { method: "POST", body: { email, code, password } });
}

/* ---------- Router ---------- */
const VIEWS = {
  login:  { el: document.getElementById("view-login"),  title: "Welcome Back | Mangao's Water Refilling Station" },
  signup: { el: document.getElementById("view-signup"), title: "Create Your Account | Mangao's Water Refilling Station" },
  verify: { el: document.getElementById("view-verify"), title: "Verify Your Gmail | Mangao's Water Refilling Station" },
  forgot: { el: document.getElementById("view-forgot"), title: "Reset Your Password | Mangao's Water Refilling Station" }
};

function showView(name) {
  if (!VIEWS[name]) name = "login";
  Object.values(VIEWS).forEach(v => v.el.classList.remove("active"));
  VIEWS[name].el.classList.add("active");
  document.title = VIEWS[name].title;
  window.scrollTo(0, 0);

  if (name === "forgot") showForgotStep("email");
}

function routeFromHash() {
  showView(location.hash.replace("#", "") || "login");
}

window.addEventListener("hashchange", routeFromHash);

/* ---------- Shared: password show / hide ---------- */
const EYE_OPEN = `
  <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"></path>
  <circle cx="12" cy="12" r="3"></circle>`;
const EYE_OFF = `
  <path d="M3 3l18 18"></path>
  <path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a18.2 18.2 0 0 1-4.1 4.7"></path>
  <path d="M6.2 6.2C3.6 8.2 2 12 2 12s3.5 7 10 7c1.7 0 3.2-.4 4.5-1"></path>`;

document.querySelectorAll(".password-toggle").forEach(btn => {
  btn.addEventListener("click", () => {
    const input = document.getElementById(btn.dataset.target);
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    btn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
    btn.querySelector("svg").innerHTML = showing ? EYE_OPEN : EYE_OFF;
  });
});

/* ---------- Shared: clear error while typing ---------- */
bindCustomerNameInput(document.getElementById("signupName"));
bindCustomerPhoneInput(document.getElementById("signupContact"));
document.querySelectorAll(".form-group input").forEach(input => {
  input.addEventListener("input", function () {
    if (this.id === "codeInput") return; // handled separately
    const ok = this.id === "signupContact"
      ? isValidPHMobile(this.value)
      : this.id === "signupName"
        ? isValidCustomerName(this.value)
      : this.checkValidity() && this.value.trim() !== "";
    if (ok) this.closest(".form-group").classList.remove("error");
  });
});

/* ==========================================================================
   LOGIN
   ========================================================================== */
const loginForm     = document.getElementById("loginForm");
const loginUsername = document.getElementById("loginUsername");
const loginPassword = document.getElementById("loginPassword");

loginForm.addEventListener("submit", async function (event) {
  event.preventDefault();

  let valid = true;

  [loginUsername, loginPassword].forEach(field => {
    const group = field.closest(".form-group");
    if (field.value.trim() === "") {
      group.classList.add("error");
      valid = false;
    } else {
      group.classList.remove("error");
    }
  });

  if (!valid) return;

  const usernameVal = loginUsername.value.trim();
  const passwordVal = loginPassword.value;

  try {
    const data = await mwrsRequest("/auth/login", { method: "POST", body: { identifier: usernameVal, password: passwordVal } });
    const user = data.user;
    cacheAuthenticatedUser(user, data.token);
    const page = authDestination(user.role);
    showToast("Welcome back, " + user.full_name.split(" ")[0] + "! Redirecting...", "✅");
    setTimeout(() => { window.location.href = page; }, 700);
  } catch (error) {
    const isUnverified = error.status === 403 || error.data?.unverified || error.message.includes("not verified") || error.message.includes("Verify your Gmail");
    if (isUnverified) {
      const emailToVerify = error.data?.email || (usernameVal.includes("@") ? usernameVal : "");
      pendingVerificationEmail = emailToVerify;
      const msg = `Your email is not verified yet. <a href="#verify" class="toast-act" id="toastEnterCode">[Enter Code]</a> or <a href="#verify" class="toast-act" id="toastResendOtp">[Resend OTP]</a>`;
      showToast(msg, "✉️", 12000);
      return;
    }
    showToast(error.message, "⚠️");
  }
});

document.addEventListener("click", async event => {
  if (event.target.id === "toastEnterCode") {
    event.preventDefault();
    if (!pendingVerificationEmail) {
      pendingVerificationEmail = document.getElementById("loginUsername")?.value.trim() || "";
    }
    const desc = document.getElementById("registrationVerifyDescription");
    if (desc) desc.textContent = "Enter the six-digit code sent to " + (pendingVerificationEmail || "your email") + ".";
    showView("verify");
    const codeInp = document.getElementById("registrationCode");
    if (codeInp) { codeInp.value = ""; codeInp.focus(); }
  } else if (event.target.id === "toastResendOtp") {
    event.preventDefault();
    if (!pendingVerificationEmail) {
      pendingVerificationEmail = document.getElementById("loginUsername")?.value.trim() || "";
    }
    const desc = document.getElementById("registrationVerifyDescription");
    if (desc) desc.textContent = "Enter the six-digit code sent to " + (pendingVerificationEmail || "your email") + ".";
    showView("verify");
    const codeInp = document.getElementById("registrationCode");
    if (codeInp) { codeInp.value = ""; codeInp.focus(); }
    if (pendingVerificationEmail) {
      try {
        await mwrsRequest("/auth/resend-otp", { method: "POST", body: { email: pendingVerificationEmail } });
        showToast("A fresh verification code was sent to " + pendingVerificationEmail + ".", "📩");
      } catch (err) {
        showToast(err.message, "⚠️");
      }
    }
  }
});

/* ==========================================================================
   SIGNUP
   ========================================================================== */
const signupForm = document.getElementById("signupForm");
const termsInput = document.getElementById("terms");
const termsGroup = document.getElementById("termsGroup");

function isValidPHMobile(value) {
  return isValidCustomerPhone(value, true);
}

function signupFieldIsValid(field) {
  if (field.id === "signupName") return isValidCustomerName(field.value);
  if (field.id === "signupContact") return isValidPHMobile(field.value);
  if (field.id === "signupPassword") return field.value.length >= 8;
  return field.checkValidity();
}

signupForm.addEventListener("submit", async function (event) {
  event.preventDefault();

  const signupName = document.getElementById("signupName");
  const signupContact = document.getElementById("signupContact");
  if (!isValidCustomerName(signupName.value)) {
    signupName.closest(".form-group").classList.add("error");
    showToast("Customer name must contain letters only and no special characters.", "⚠️");
    return;
  }
  if (!isValidCustomerPhone(signupContact.value, true)) {
    signupContact.closest(".form-group").classList.add("error");
    showToast("Mobile number must be exactly 11 digits (e.g., 09XXXXXXXXX).", "⚠️");
    return;
  }

  let valid = true;

  ["signupName", "signupContact", "signupEmail", "signupAddress", "signupPassword"]
    .map(id => document.getElementById(id))
    .forEach(field => {
      const group = field.closest(".form-group");
      if (!signupFieldIsValid(field)) {
        group.classList.add("error");
        valid = false;
      } else {
        group.classList.remove("error");
      }
    });

  if (!termsInput.checked) {
    termsGroup.classList.add("error");
    showToast("Please agree to the Terms and Conditions before creating your account.", "📋");
    valid = false;
  }

  if (!valid) return;

  const name    = document.getElementById("signupName").value.trim();
  const phone   = document.getElementById("signupContact").value.trim();
  const email   = document.getElementById("signupEmail").value.trim();
  const address = document.getElementById("signupAddress").value.trim();
  const password = document.getElementById("signupPassword").value;
  try {
    const data = await mwrsRequest("/auth/register", {
      method: "POST", body: { full_name: name, phone, email, address, password }
    });
    if (data.verification_required) {
      pendingVerificationEmail = data.email || email;
      document.getElementById("registrationVerifyDescription").textContent =
        "Enter the six-digit code sent to " + pendingVerificationEmail + ".";
      signupForm.reset();
      showView("verify");
      showToast("Check your Gmail for the verification code.", "📩");
      return;
    }
    cacheAuthenticatedUser(data.user, data.token);
    localStorage.setItem("mwrs_addresses", JSON.stringify([{ label: "Home", line: address, phone, def: true }]));
    showToast("Account created successfully! Welcome to Mangao's.", "✅");
    signupForm.reset();
    setTimeout(() => { window.location.href = authDestination(data.user.role); }, 700);
  } catch (error) {
    showToast(error.message, "⚠️");
  }
});

const registrationVerifyForm = document.getElementById("registrationVerifyForm");
const registrationCode = document.getElementById("registrationCode");
const resendRegistrationCode = document.getElementById("resendRegistrationCode");

registrationCode.addEventListener("input", () => {
  registrationCode.value = registrationCode.value.replace(/\D/g, "").slice(0, 6);
  document.getElementById("registrationCodeGroup").classList.remove("error");
});

registrationVerifyForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!pendingVerificationEmail || registrationCode.value.length !== 6) {
    document.getElementById("registrationCodeError").textContent = "Enter the six-digit code sent to your Gmail.";
    document.getElementById("registrationCodeGroup").classList.add("error");
    return;
  }
  try {
    const data = await mwrsRequest("/auth/register/verify-code", {
      method: "POST", body: { email: pendingVerificationEmail, code: registrationCode.value }
    });
    cacheAuthenticatedUser(data.user, data.token);
    localStorage.setItem("mwrs_addresses", JSON.stringify([{
      label: "Home", line: data.user.address || "", phone: data.user.phone || "", def: true
    }]));
    showToast("Email verified. Your account is ready.", "✅");
    setTimeout(() => { window.location.href = authDestination(data.user.role); }, 700);
  } catch (error) {
    document.getElementById("registrationCodeError").textContent = error.message;
    document.getElementById("registrationCodeGroup").classList.add("error");
  }
});

resendRegistrationCode.addEventListener("click", async () => {
  if (!pendingVerificationEmail) return showToast("Restart signup to request a verification code.", "⚠️");
  resendRegistrationCode.disabled = true;
  try {
    await mwrsRequest("/auth/resend-otp", {
      method: "POST", body: { email: pendingVerificationEmail }
    });
    showToast("A new verification code was sent.", "📩");
  } catch (error) { showToast(error.message, "⚠️"); }
  finally { resendRegistrationCode.disabled = false; }
});

termsInput.addEventListener("change", function () {
  if (this.checked) termsGroup.classList.remove("error");
});

/* ==========================================================================
   FORGOT PASSWORD (email -> code -> new password -> done)
   ========================================================================== */
const steps = {
  email:    document.getElementById("emailForm"),
  code:     document.getElementById("codeForm"),
  password: document.getElementById("passwordForm"),
  done:     document.getElementById("doneStep")
};

function showForgotStep(name) {
  Object.values(steps).forEach(s => s.classList.remove("active"));
  steps[name].classList.add("active");
}

let currentEmail = "";
let verifiedCode = "";

/* ---------- Step 1: email ---------- */
const resetEmailInput = document.getElementById("resetEmail");
const sendBtn = document.getElementById("sendCodeBtn");
const codeInput = document.getElementById("codeInput");

steps.email.addEventListener("submit", async function (event) {
  event.preventDefault();

  const group = resetEmailInput.closest(".form-group");
  if (!resetEmailInput.value.trim() || !resetEmailInput.checkValidity()) {
    group.classList.add("error");
    resetEmailInput.focus();
    return;
  }
  group.classList.remove("error");

  sendBtn.disabled = true;
  sendBtn.textContent = "Sending...";

  try {
    await apiSendCode(resetEmailInput.value.trim());
    currentEmail = resetEmailInput.value.trim();
    document.getElementById("codeDesc").textContent =
      "Enter the six-digit verification code sent to " + currentEmail + ".";
    codeInput.value = "";
    showForgotStep("code");
    startResendTimer();
    codeInput.focus();
  } catch (err) {
    showToast("We couldn't send the code. Check the email and try again.", "⚠️");
  } finally {
    sendBtn.disabled = false;
    sendBtn.textContent = "Send a verification code";
  }
});

/* ---------- Step 2: code ---------- */
const codeGroup = document.getElementById("codeGroup");
const codeError = document.getElementById("codeError");

codeInput.addEventListener("input", () => {
  codeInput.value = codeInput.value.replace(/\D/g, "").slice(0, 6);
  codeGroup.classList.remove("error");
});

steps.code.addEventListener("submit", async function (event) {
  event.preventDefault();

  const code = codeInput.value.trim();
  if (code.length < 6) {
    codeError.textContent = "Enter all 6 digits of the code.";
    codeGroup.classList.add("error");
    return;
  }

  try {
    await apiVerifyCode(currentEmail, code);
    verifiedCode = code;
    showForgotStep("password");
    document.getElementById("newPassword").focus();
  } catch (err) {
    codeError.textContent = "That code is incorrect or expired. Try again or resend it.";
    codeGroup.classList.add("error");
  }
});

document.getElementById("changeEmailBtn").addEventListener("click", () => {
  showForgotStep("email");
  resetEmailInput.focus();
});

/* Resend with 30-second cooldown */
const resendBtn = document.getElementById("resendBtn");
let resendInterval;

function startResendTimer() {
  let seconds = 30;
  resendBtn.disabled = true;
  resendBtn.textContent = "Resend in " + seconds + "s";
  clearInterval(resendInterval);
  resendInterval = setInterval(() => {
    seconds--;
    if (seconds <= 0) {
      clearInterval(resendInterval);
      resendBtn.disabled = false;
      resendBtn.textContent = "Resend code";
    } else {
      resendBtn.textContent = "Resend in " + seconds + "s";
    }
  }, 1000);
}

resendBtn.addEventListener("click", async () => {
  try {
    await apiSendCode(currentEmail);
    showToast("A new code was sent to your email.", "📩");
    startResendTimer();
  } catch (err) {
    showToast("Couldn't resend the code. Try again.", "⚠️");
  }
});

/* ---------- Step 3: new password ---------- */
const newPassword     = document.getElementById("newPassword");
const confirmPassword = document.getElementById("confirmPassword");
const saveBtn         = document.getElementById("saveBtn");

steps.password.addEventListener("submit", async function (event) {
  event.preventDefault();

  let valid = true;

  if (newPassword.value.length < 8) {
    newPassword.closest(".form-group").classList.add("error");
    valid = false;
  }
  if (!confirmPassword.value || confirmPassword.value !== newPassword.value) {
    confirmPassword.closest(".form-group").classList.add("error");
    valid = false;
  }
  if (!valid) return;

  saveBtn.disabled = true;
  saveBtn.textContent = "Saving...";

  try {
    await apiResetPassword(currentEmail, verifiedCode, newPassword.value);
    showToast("Password updated successfully!", "✅");
    newPassword.value = "";
    confirmPassword.value = "";
    showForgotStep("done");
  } catch (err) {
    showToast("We couldn't update your password. Try again.", "⚠️");
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = "Save new password";
  }
});

/* ---------- Init ---------- */
routeFromHash();

})();

/* ##########################################################################
   CUSTOMER PAGES (user.html)
   ########################################################################## */
if (document.getElementById("portalApp")) (function () {

/* ---------- Login guard ---------- */
const isCustomer = getStoredRole() === "customer";
if (!isCustomer) window.location.replace("auth.html#login");
warnIfOldCss("portalApp");

/* ==========================================================================
   CUSTOMER PAGES
   The backend owns customer orders and container records; localStorage keeps UI and profile state.
   ========================================================================== */
const MWPortal = (function () {
  const $ = id => document.getElementById(id);

  const MW = {
    get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (e) { return d; } },
    set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
    user() { return getPortalUser("customer") || this.get("mwrs_user_customer", { name: "Henry Santos", email: "henry.santos@example.com", phone: "09178943201", photo: "" }); },
    addresses() { return this.get("mwrs_addresses", [{ id: 1, label: "Home", line: "Blk 7 Lot 16, Langka St. Quezon City", phone: "09178943201", def: true }]); },
    orders() { return this.get("mwrs_orders", []); },
    esc(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); },
    initials(n) { return String(n || "").split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join("").toUpperCase(); },
    peso(n) { return "₱" + Number(n).toLocaleString(); }
  };

  const ICONS = {
    dashboard: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    order: '<path d="M12 2.7l5.7 5.7a8 8 0 1 1-11.4 0z"/>',
    history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="9"/>',
    profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 0 0 4 0"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>'
  };
  const ico = n => `<svg class="ico" viewBox="0 0 24 24">${ICONS[n]}</svg>`;

  const PAGES = {
    dashboard: { title: "Dashboard",     render: renderDashboard },
    order:     { title: "Order Water",   render: renderOrder },
    history:   { title: "Order History", render: renderHistory },
    settings:  { title: "Addresses",     render: renderSettings },
    profile:   { title: "My Profile",    render: renderProfile }
  };
  const NAV = [["dashboard", "Dashboard"], ["order", "Order Water"], ["history", "Order History"], ["settings", "Settings"], ["profile", "My Profile"]];

  let current = "dashboard";
  let customerBorrowBalance = { borrowed_containers: 0, available_to_return: 0 };
  let customerBorrowHistory = { borrowed: [], return_requests: [] };
  let customerBorrowHistoryLoaded = false;
  let customerBorrowHistoryError = "";
  let customerStationOpen = null;

  /* ---------- Shell (sidebar + topbar) ---------- */
  function renderShell(page) {
    const u = MW.user();
    const avatar = renderAvatarHtml(u.name, u.photo || u.photo_url);

    $("sidebar").innerHTML = `
      <a class="logo" href="#dashboard"><img src="logo.png" alt="Mangao's Water Refilling Station"></a>
      <nav class="nav">${NAV.map(n => `<a href="#${n[0]}" class="${n[0] === page ? "active" : ""}">${ico(n[0])}<span>${n[1]}</span></a>`).join("")}</nav>
      <div class="side-user"><div class="av">${avatar}</div><div><b>${MW.esc(u.name)}</b>Customer Account</div>
      <a href="auth.html#login" data-logout title="Log out" aria-label="Log out">${ico("logout")}</a></div>`;

    $("topbar").innerHTML = `
      <div><h1 id="topbarTitle">${PAGES[page].title}</h1><p id="topbarSub">Fresh water, right when you need it.</p></div>
      <div class="top-right"><span class="pill ${customerStationOpen === null ? "blue" : customerStationOpen ? "green" : "red"}" id="customerStationStatus" aria-live="polite">${customerStationOpen === null ? "Checking station" : customerStationOpen ? "Station Open" : "Station Closed"}</span>${NotificationSystem.getBellHtml('customer')}<div class="av" id="topbarAvatar">${avatar}</div></div>`;
    NotificationSystem.bind('customer');
  }

  /* Log out: invalidate the server session before leaving the portal. */
  $("sidebar").addEventListener("click", e => {
    if (e.target.closest("[data-logout]")) { e.preventDefault(); logoutMWRS(); }
  });

  /* ---------- Dashboard ---------- */
  function renderDashboard() {
    const u = MW.user(), orders = MW.orders();
    const active = orders.filter(o => o.status !== "Delivered");
    const done = orders.filter(o => o.status === "Delivered");

    $("dHello").textContent = "Hello, " + u.name.split(" ")[0];
    $("dActive").textContent = active.length;
    $("dDone").textContent = done.length;
    $("dDoneTotal").textContent = MW.peso(done.reduce((s, o) => s + o.total, 0)) + " total";
    const balance = customerBorrowBalance;
    $("dBorrow").textContent = Number(balance.borrowed_containers) || 0;
    const requestReturnButton = $("requestContainerReturn");
    if (requestReturnButton) {
      requestReturnButton.hidden = Number(balance.borrowed_containers) <= 0;
      requestReturnButton.disabled = Number(balance.available_to_return) <= 0;
      requestReturnButton.title = requestReturnButton.disabled ? "A return request is already active for your remaining borrowed containers." : "";
    }

    const def = MW.addresses().find(a => a.def) || MW.addresses()[0];
    $("dDefAddr").textContent = def ? def.line : "No address yet";

    $("dTracker").innerHTML = active.length
      ? active.map(o => `<div class="order-row"><div><b>${MW.esc(o.item)} × ${o.qty}</b><small>${MW.esc(o.address)}</small>${damageReportActions(o)}</div><div><span class="pill blue">${MW.esc(o.status)}</span> <b>${MW.peso(o.total)}</b></div></div>`).join("")
      : '<div class="empty"><h4>No active orders</h4><p>Your next refill is just a few taps away.</p><br><a class="btn primary" href="#order">Order now →</a></div>';
  }

  function renderContainerHistory() {
    const historyList = $("containerHistoryList");
    if (!historyList) return;
    if (customerBorrowHistoryError) {
      historyList.innerHTML = `<div class="empty">${MW.esc(customerBorrowHistoryError)}</div>`;
      return;
    }
    if (!customerBorrowHistoryLoaded) {
      historyList.innerHTML = '<div class="empty">Loading your container history…</div>';
      return;
    }

    const borrowed = customerBorrowHistory.borrowed;
    const requests = customerBorrowHistory.return_requests;
    if (!borrowed.length && !requests.length) {
      historyList.innerHTML = '<div class="empty">No borrowed containers or return requests yet.</div>';
      return;
    }

    const dateLabel = value => value && !Number.isNaN(new Date(value).getTime())
      ? new Date(value).toLocaleDateString()
      : "—";
    const statusClass = status => status === "Returned" ? "green" : status === "Return Requested" ? "amber" : "blue";
    const borrowedHtml = borrowed.length
      ? borrowed.map(record => {
        const order = record.order_code
          ? `Order #${record.order_code}`
          : record.order_id ? `Order #${record.order_id}` : "Walk-in log";
        const quantity = Number(record.quantity) || 0;
        const remaining = Number(record.remaining_quantity ?? Math.max(0, quantity - Number(record.returned_quantity || 0)));
        const linkedOrder = MW.orders().find(item => String(item.id) === String(record.order_id));
        const damageActions = record.order_id && remaining > 0
          ? damageReportActions({
            id: record.order_id,
            orderCode: record.order_code || linkedOrder?.orderCode,
            customer: MW.user().name,
            containerType: record.container_size || "Gallon",
            quantity,
            damageReport: linkedOrder?.damageReport,
            reportable: true
          })
          : "";
          return `<article class="order-history-card">
            <div class="order-history-header">
              <div>
                <b class="order-title">${MW.esc(order)} · ${MW.esc(record.container_size || "Container")}</b>
                <span class="order-meta">Quantity: ${quantity}${remaining < quantity ? ` · Remaining: ${remaining}` : ""} · Borrowed: ${MW.esc(dateLabel(record.date_borrowed))}</span>
              </div>
              <span class="pill ${statusClass(record.status)}">${MW.esc(record.status)}</span>
            </div>
            ${damageActions}
          </article>`;
        }).join("")
      : '<div class="empty">No borrowed containers recorded.</div>';
    const requestHtml = requests.length
      ? `<div class="container-history-requests"><h4>Return requests</h4>${requests.map(request => {
          const status = request.status === "Completed" ? "Returned" : request.status === "Pending" ? "Return Requested" : request.status;
          return `<article class="order-history-card">
            <div class="order-history-header">
              <div>
                <b class="order-title">${Number(request.quantity)} gallon${Number(request.quantity) === 1 ? "" : "s"} · ${MW.esc(request.method)}</b>
                <span class="order-meta">Requested: ${MW.esc(dateLabel(request.created_at))}${request.returned_at ? ` · Completed: ${MW.esc(dateLabel(request.returned_at))}` : ""}</span>
              </div>
              <span class="pill ${statusClass(status)}">${MW.esc(status)}</span>
            </div>
          </article>`;
        }).join("")}</div>`
      : "";
    historyList.innerHTML = `<div class="container-history-borrows">${borrowedHtml}</div>${requestHtml}`;
  }

  /* ---------- Order water ---------- */
  const PRODUCTS = [
    { name: "Big Slim Gallon", pick: 30, del: 35, image: "product_slim.png" },
    { name: "Round Gallon", pick: 30, del: 35, image: "product_round.png" },
    { name: "Mini Slim Gallon", pick: 15, del: 18, image: "product_mini.png" },
    { name: "7 Liters Bottle", pick: 12, del: 15, image: "product_7l.png" },
    { name: "8-10 Liters Bottle", pick: 14, del: 17, image: "product_8_10l.png" }
  ];
  const CONTAINERS = [["borrow", "Borrow Container", "Borrow a station-owned container for this order."], ["own", "Own Container", "Refill your clean personal gallon."]];
  let qty = 1, orderAddrs = [];

  const orderVal = n => {
    const el = document.querySelector("#page-order input[name=" + n + "]:checked");
    return el ? +el.value : -1;
  };

  function renderOrder() {
    qty = 1;
    orderAddrs = MW.addresses();

    $("oProducts").innerHTML = PRODUCTS.map((p, i) => `
      <label class="opt product-opt">
        <input type="radio" name="prod" value="${i}" ${i === 0 ? "checked" : ""}>
        <span class="thumb">
          <img src="${p.image}" alt="${MW.esc(p.name)}" class="product-thumb-img" loading="lazy">
        </span>
        <span class="opt-info">
          <b>${MW.esc(p.name)}</b>
          <small>₱${p.del} delivered</small>
        </span>
        <i class="dot" aria-hidden="true"></i>
      </label>
    `).join("");
    $("oContainers").innerHTML = CONTAINERS.map((c, i) => `<label class="opt"><input type="radio" name="cont" value="${i}" ${i === 0 ? "checked" : ""}><span><b>${c[1]}</b><small>${c[2]}</small></span><i class="dot"></i></label>`).join("");
    $("oAddresses").innerHTML = orderAddrs.map((a, i) => `<label class="opt"><input type="radio" name="addr" value="${i}" ${a.def || (i === 0 && !orderAddrs.some(x => x.def)) ? "checked" : ""}><span><b>${MW.esc(a.label)}${a.def ? '<span class="pill">Default</span>' : ""}${a.map_url || (a.latitude && a.longitude) ? ' <span class="pill green" style="background:#e8f7ee;color:#0e7039;border:1px solid #b4e5c5;font-size:10px;font-weight:600">📍 Pinned</span>' : ""}</b><small>${MW.esc(a.line)}</small></span><i class="dot"></i></label>`).join("");

    document.querySelectorAll("#page-order input[name=prod], #page-order input[name=cont], #page-order input[name=addr]").forEach(r => r.addEventListener("change", updateOrder));
    updateOrder();
  }

  function updateOrder() {
    const pIdx = orderVal("prod");
    const p = PRODUCTS[pIdx >= 0 ? pIdx : 0] || PRODUCTS[0];
    const cIdx = orderVal("cont");
    const c = (CONTAINERS[cIdx >= 0 ? cIdx : 0] || CONTAINERS[0])[0];
    const refillSub = p.pick * qty;
    const delivFee = (p.del - p.pick) * qty;
    const total = p.del * qty;
    $("oQty").textContent = qty;
    $("oItem").textContent = p.name;
    $("oQtyLine").textContent = "Quantity: " + qty + " · " + (c === "borrow" ? "Borrow Container" : "Own Container");
    $("oPrice").textContent = MW.peso(refillSub);
    $("oSub").textContent = MW.peso(refillSub);
    if ($("oRefillLabel")) $("oRefillLabel").textContent = "Refill subtotal (₱" + p.pick + "/gal)";
    if ($("oDeliv")) $("oDeliv").textContent = MW.peso(delivFee);
    $("oTotal").textContent = MW.peso(total);

    if ($("oPayMethod")) $("oPayMethod").textContent = "Cash on Delivery (COD)";
    const placeBtn = $("oPlace");
    if (placeBtn) placeBtn.textContent = "Place COD order →";
    const hint = $("oPayHint");
    if (hint) hint.textContent = "Pay in cash upon receiving your water.";

    return { p, c, sub: refillSub, delivFee, total, prodIndex: pIdx >= 0 ? pIdx : 0 };
  }

  $("oMinus").onclick = () => { qty = Math.max(1, qty - 1); updateOrder(); };
  $("oPlus").onclick  = () => { qty = Math.min(50, qty + 1); updateOrder(); };

  $("oPlace").onclick = async () => {
    const stationOpen = await refreshCustomerStationStatus();
    if (stationOpen === false) {
      MWPortal.showStationClosed();
      return;
    }
    if (stationOpen === null) {
      showToast("Unable to verify station status. Please try again.", "⚠️");
      return;
    }

    const idx = orderVal("addr");
    const a = idx >= 0 ? orderAddrs[idx] : null;
    if (!a) { showToast("Please add a delivery address first.", "📍"); return; }

    const o = updateOrder();
    const button = $("oPlace");
    button.disabled = true;

    try {
      const created = await mwrsRequest("/orders", {
        method: "POST",
        body: {
          product_id: o.prodIndex + 1,
          quantity: qty,
          containerMode: o.c,
          fulfillment_type: "Home delivery",
          delivery_address: a.line,
          latitude: a.latitude || null,
          longitude: a.longitude || null,
          map_url: a.map_url || (a.latitude && a.longitude ? `https://www.google.com/maps?q=${a.latitude},${a.longitude}` : null),
          payment_method: "Cash on Delivery",
          payment_status: false,
          payment_ref: null
        }
      });
      const orders = MW.orders();
      orders.unshift(customerOrderFromApi({
        ...created,
        product_name: o.p.name,
        payment_method: "Cash on Delivery",
        payment_status: false,
        payment_ref: null
      }));
      MW.set("mwrs_orders", orders);
      showToast("Order placed! It is now in the station refill queue.", "✅");
      if (o.c === "borrow") await Promise.all([refreshCustomerBorrowBalance(true), refreshCustomerBorrowHistory(true)]);
      setTimeout(() => { location.hash = "dashboard"; }, 800);
    } catch (error) {
      if (error.message === STATION_CLOSED_ORDER_MESSAGE) MWPortal.showStationClosed();
      else showToast(error.message, "⚠️");
    } finally {
      button.disabled = false;
    }
  };

  /* ---------- Order history ---------- */
  function renderHistory() {
    const done = MW.orders().filter(o => o.status === "Delivered");
    $("hList").innerHTML = done.length
      ? done.map(o => {
          // Strictly check for an existing valid review payload (rating > 0 and comment submitted)
          const hasRated = Boolean(o.hasReviewed || (Number(o.rating) > 0 && o.comment && String(o.comment).trim().length > 0));
          const currentRating = hasRated ? Number(o.rating) : 0;
          const starsHtml = [1, 2, 3, 4, 5].map(n => `
            <button type="button" data-star-value="${n}" class="${n <= currentRating ? "on" : ""}" ${hasRated ? "disabled" : ""} aria-label="${n} star${n > 1 ? "s" : ""}">★</button>
          `).join("");

          return `
            <article class="order-history-card">
              <div class="order-history-header">
                <div>
                  <b class="order-title">${MW.esc(o.item)} × ${o.qty}</b>
                  <span class="order-meta">
                    ${new Date(o.date).toLocaleDateString()} · ${MW.peso(o.total)} · #${MW.esc(o.orderCode || o.id)} · Cash on Delivery (COD)
                  </span>
                </div>
                <span class="pill green">• Delivered</span>
              </div>
              ${damageReportActions(o)}

              <div class="review-box" data-order-id="${o.id}" data-rating="${currentRating || ""}">
                <div class="review-box-top">
                  <div style="display:flex;align-items:center;gap:10px">
                    <span class="review-label">Your Rating:</span>
                    <div class="stars ${hasRated ? "locked" : ""}" role="group" aria-label="Rate this order">
                      ${starsHtml}
                    </div>
                    <span class="review-prompt-text" style="font-size:12px;color:var(--muted);font-weight:600">
                      ${hasRated ? (["Poor", "Fair", "Good", "Very Good", "Excellent"][currentRating - 1] || `${currentRating} Stars`) : "Tap a star to rate"}
                    </span>
                  </div>
                  ${hasRated ? '<span class="badge badge-success">Review Submitted</span>' : ""}
                </div>

                <textarea class="review-comment" rows="3" maxlength="1000"
                  placeholder="Write your feedback or experience here..."
                  ${hasRated ? "readonly disabled" : ""}
                  aria-label="Order feedback review">${MW.esc(o.comment || "")}</textarea>

                ${!hasRated ? `
                  <div class="review-actions">
                    <button class="btn primary btn-submit-review" type="button" data-submit-review>Submit review</button>
                  </div>
                ` : ""}
              </div>
            </article>
          `;
        }).join("")
      : '<div class="empty">🕑<br><br>No delivered orders are ready to rate yet.</div>';
    renderContainerHistory();
  }

  $("hList").addEventListener("click", async e => {
    const box = e.target.closest(".review-box");
    if (!box) return;

    const star = e.target.closest("button[data-star-value]");
    if (star && !box.querySelector(".stars.locked")) {
      const val = Number(star.dataset.starValue);
      box.dataset.rating = val;
      box.querySelectorAll("button[data-star-value]").forEach(button => {
        button.classList.toggle("on", Number(button.dataset.starValue) <= val);
      });
      const prompt = box.querySelector(".review-prompt-text");
      if (prompt) {
        prompt.textContent = ["Poor", "Fair", "Good", "Very Good", "Excellent"][val - 1] || `${val} Stars`;
      }
      return;
    }

    if (!e.target.closest("[data-submit-review]")) return;
    const orders = MW.orders();
    const o = orders.find(x => String(x.id) === box.dataset.orderId);
    if (!o) return;

    const rating = Number(box.dataset.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      showToast("Please tap a star to rate from 1 to 5 stars before submitting.", "⭐");
      return;
    }

    const comment = box.querySelector(".review-comment").value.trim();
    if (!comment) {
      showToast("Please write a quick comment before submitting your review.", "⚠️");
      box.querySelector(".review-comment").focus();
      return;
    }

    const submitBtn = box.querySelector("[data-submit-review]");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Submitting...";
    }

    try {
      await mwrsRequest(`/customer/orders/${o.id}/rate`, {
        method: "POST",
        body: { rating, comment }
      });
      o.rating = rating;
      o.comment = comment;
      o.hasReviewed = true;
      MW.set("mwrs_orders", orders);
      showToast("Thank you! Your review has been submitted.", "⭐");
      renderHistory();
    } catch (error) {
      showToast(error.message, "⚠️");
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Submit review";
      }
    }
  });

  /* ---------- Settings (delivery addresses) ---------- */
  let addrs = [], editing = null;
  const DEFAULT_LAT = 14.6991;
  const DEFAULT_LNG = 121.0846;
  const DEFAULT_ZOOM = 15;
  let addressMap = null;
  let addressMarker = null;

  function renderSettingsList() {
    addrs = MW.addresses();
    $("sList").innerHTML = addrs.map(a => {
      const hasPin = Boolean(a.map_url || (a.latitude && a.longitude));
      const mapLink = a.map_url || (hasPin ? `https://www.google.com/maps?q=${a.latitude},${a.longitude}` : "");
      return `
        <div class="addr-card">
          <span class="pin">${ico("pin")}</span>
          <div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <b>${MW.esc(a.label)}</b>
              ${a.def ? '<span class="pill">Default</span>' : ""}
              ${hasPin ? '<span class="pill green" style="background:#e8f7ee;color:#0e7039;border:1px solid #b4e5c5;font-weight:600;font-size:10.5px">📍 Pinned</span>' : ""}
            </div>
            <p>${MW.esc(a.line)}</p>
            <p style="color:var(--muted);font-size:11.5px;">${MW.esc(a.phone)}</p>
            ${mapLink ? `<div style="margin-top:4px;"><a href="${MW.esc(mapLink)}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:#14739e;font-weight:600;text-decoration:none;">🗺️ View on Google Maps ↗</a></div>` : ""}
          </div>
          <button class="btn sm" type="button" data-id="${a.id}">Edit</button>
        </div>
      `;
    }).join("") || '<p class="empty">No addresses yet.</p>';
  }

  async function syncCustomerAddresses() {
    try {
      const serverAddrs = await mwrsRequest("/customer/addresses");
      if (Array.isArray(serverAddrs)) {
        addrs = serverAddrs.map(a => ({
          id: a.id,
          label: a.label,
          line: a.line_address || a.line,
          phone: a.phone_number || a.phone,
          def: Boolean(a.is_default ?? a.def),
          latitude: a.latitude ?? null,
          longitude: a.longitude ?? null,
          map_url: a.map_url || (a.latitude && a.longitude ? `https://www.google.com/maps?q=${a.latitude},${a.longitude}` : null)
        }));
        MW.set("mwrs_addresses", addrs);
        renderSettingsList();
      }
    } catch (e) {
      // Offline fallback: keep current localStorage addrs
    }
  }

  function renderSettings() {
    renderSettingsList();
    syncCustomerAddresses();
  }

  function onLocationSelected(lat, lng, doGeocode = true) {
    const numLat = Number(lat);
    const numLng = Number(lng);
    $("adLat").value = numLat;
    $("adLng").value = numLng;
    if ($("adCoordsText")) $("adCoordsText").textContent = `${numLat.toFixed(5)}, ${numLng.toFixed(5)}`;
    if (doGeocode) reverseGeocode(numLat, numLng);
  }

  function initAddressMap(initialLat, initialLng) {
    if (typeof L === "undefined") {
      console.warn("Leaflet library not loaded.");
      return;
    }
    const lat = initialLat ? Number(initialLat) : DEFAULT_LAT;
    const lng = initialLng ? Number(initialLng) : DEFAULT_LNG;
    const zoom = initialLat ? 16 : DEFAULT_ZOOM;

    const mapEl = $("adMap");
    if (!mapEl) return;

    if (!addressMap) {
      addressMap = L.map(mapEl, {
        center: [lat, lng],
        zoom: zoom,
        zoomControl: true,
        attributionControl: false
      });

      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
        attribution: "Tiles &copy; Esri &mdash; Source: Esri, DeLorme, NAVTEQ, USGS, Intermap, iPC, NRCAN, Esri Japan, METI, Esri China (Hong Kong), Esri (Thailand), TomTom, 2012",
        maxZoom: 19
      }).addTo(addressMap);

      addressMarker = L.marker([lat, lng], { draggable: true }).addTo(addressMap);

      addressMarker.on("dragend", function (e) {
        const pos = e.target.getLatLng();
        onLocationSelected(pos.lat, pos.lng, true);
      });

      addressMap.on("click", function (e) {
        addressMarker.setLatLng(e.latlng);
        onLocationSelected(e.latlng.lat, e.latlng.lng, true);
      });
    } else {
      addressMap.setView([lat, lng], zoom);
      addressMarker.setLatLng([lat, lng]);
    }

    setTimeout(() => {
      if (addressMap) addressMap.invalidateSize();
    }, 150);
  }

  async function reverseGeocode(lat, lng) {
    const statusEl = $("adMapStatusText");
    try {
      if (statusEl) statusEl.textContent = "Fetching street address...";
      const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`;
      const res = await fetch(url, { headers: { "Accept-Language": "en,fil" } });
      if (!res.ok) throw new Error("Reverse geocode failed");
      const data = await res.json();
      if (data && data.display_name) {
        const addr = data.address || {};
        const parts = [
          addr.house_number ? `${addr.house_number} ` : "",
          addr.road || addr.pedestrian || addr.street || "",
          addr.suburb || addr.neighbourhood || addr.village || addr.quarter || "",
          addr.city || addr.town || addr.municipality || ""
        ].filter(Boolean);

        const readable = parts.length > 1 ? parts.join(", ") : data.display_name.split(",").slice(0, 4).join(",").trim();
        if (readable) {
          $("adLine").value = readable;
        }
        if (statusEl) statusEl.textContent = "📍 Address updated from pin";
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = "Pin set (" + lat.toFixed(4) + ", " + lng.toFixed(4) + ")";
    }
  }

  function openAddressDialog(a) {
    editing = a;
    $("adTitle").textContent = a ? "Edit address" : "Add address";
    $("adLabel").value = a ? a.label : "";
    $("adLine").value  = a ? a.line : "";
    $("adPhone").value = a ? a.phone : MW.user().phone;
    $("adDef").checked = a ? a.def : !addrs.length;

    const hasCoords = Boolean(a && a.latitude && a.longitude);
    const lat = hasCoords ? Number(a.latitude) : DEFAULT_LAT;
    const lng = hasCoords ? Number(a.longitude) : DEFAULT_LNG;

    $("adLat").value = hasCoords ? a.latitude : "";
    $("adLng").value = hasCoords ? a.longitude : "";
    if ($("adCoordsText")) $("adCoordsText").textContent = hasCoords ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : "";
    if ($("adMapStatusText")) $("adMapStatusText").textContent = hasCoords ? "📍 Pinned location loaded" : "Drag the pin or click on map to pinpoint address";

    const mapBox = $("adMapContainer");
    const toggleBtn = $("adToggleMap");
    if (hasCoords) {
      mapBox.style.display = "block";
      toggleBtn.innerHTML = "<span>📍 Hide map</span>";
      setTimeout(() => initAddressMap(lat, lng), 120);
    } else {
      mapBox.style.display = "none";
      toggleBtn.innerHTML = "<span>📍 Pin location on map</span>";
    }

    $("adDlg").showModal();
    setTimeout(() => { if (addressMap && mapBox.style.display !== "none") addressMap.invalidateSize(); }, 200);
  }

  $("sAdd").onclick = () => openAddressDialog(null);
  $("adCancel").onclick = () => $("adDlg").close();
  $("sList").addEventListener("click", e => {
    const b = e.target.closest("button[data-id]");
    if (b) openAddressDialog(addrs.find(a => String(a.id) === String(b.dataset.id)));
  });

  $("adToggleMap").onclick = () => {
    const c = $("adMapContainer");
    const isHidden = c.style.display === "none";
    if (isHidden) {
      c.style.display = "block";
      $("adToggleMap").innerHTML = "<span>📍 Hide map</span>";
      const existingLat = parseFloat($("adLat").value) || DEFAULT_LAT;
      const existingLng = parseFloat($("adLng").value) || DEFAULT_LNG;
      initAddressMap(existingLat, existingLng);
      setTimeout(() => { if (addressMap) addressMap.invalidateSize(); }, 150);
    } else {
      c.style.display = "none";
      $("adToggleMap").innerHTML = "<span>📍 Pin location on map</span>";
    }
  };

  $("adGpsBtn").onclick = () => {
    if (!navigator.geolocation) {
      showToast("Geolocation is not supported by your browser.", "⚠️");
      return;
    }
    const gpsBtn = $("adGpsBtn");
    gpsBtn.disabled = true;
    const oldHtml = gpsBtn.innerHTML;
    gpsBtn.innerHTML = "<span>📡 Locating...</span>";

    if ($("adMapContainer").style.display === "none") {
      $("adMapContainer").style.display = "block";
      $("adToggleMap").innerHTML = "<span>📍 Hide map</span>";
    }

    navigator.geolocation.getCurrentPosition(
      pos => {
        gpsBtn.disabled = false;
        gpsBtn.innerHTML = oldHtml;
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        initAddressMap(lat, lng);
        onLocationSelected(lat, lng, true);
        showToast("Current location detected!", "🎯");
      },
      err => {
        gpsBtn.disabled = false;
        gpsBtn.innerHTML = oldHtml;
        showToast("Could not get current location: " + (err.message || "Permission denied"), "⚠️");
        initAddressMap(DEFAULT_LAT, DEFAULT_LNG);
      },
      { timeout: 10000, enableHighAccuracy: true }
    );
  };

  $("adForm").addEventListener("submit", async e => {
    e.preventDefault();
    const lat = parseFloat($("adLat").value) || null;
    const lng = parseFloat($("adLng").value) || null;
    const mapUrl = lat && lng ? `https://www.google.com/maps?q=${lat},${lng}` : null;
    const data = {
      label: $("adLabel").value.trim(),
      line: $("adLine").value.trim(),
      phone: $("adPhone").value.trim(),
      def: $("adDef").checked,
      latitude: lat,
      longitude: lng,
      map_url: mapUrl
    };

    try {
      if (editing && editing.id) {
        const res = await mwrsRequest(`/customer/addresses/${editing.id}`, {
          method: "PUT",
          body: {
            label: data.label,
            line_address: data.line,
            phone_number: data.phone,
            is_default: data.def,
            latitude: data.latitude,
            longitude: data.longitude,
            map_url: data.map_url
          }
        });
        if (res && res.id) data.id = res.id;
      } else {
        const created = await mwrsRequest("/customer/addresses", {
          method: "POST",
          body: {
            label: data.label,
            line_address: data.line,
            phone_number: data.phone,
            is_default: data.def,
            latitude: data.latitude,
            longitude: data.longitude,
            map_url: data.map_url
          }
        });
        if (created && created.id) data.id = created.id;
      }
    } catch (err) {
      console.warn("Backend address sync:", err.message);
    }

    if (data.def) addrs.forEach(a => a.def = false);
    if (editing) Object.assign(editing, data); else addrs.push({ id: data.id || Date.now(), ...data });
    if (!addrs.some(a => a.def)) addrs[0].def = true;
    MW.set("mwrs_addresses", addrs);
    renderSettingsList();
    $("adDlg").close();
    showToast(lat && lng ? "Address and pinned location saved." : "Address saved.", "📍");
  });

  /* ---------- Profile ---------- */
  let pUser = null, pPhoto = "", pPhotoFile = null;

  function paintProfile() {
    const html = renderAvatarHtml(pUser.name, pPhoto || pUser.photo || pUser.photo_url);
    $("pAvatar").innerHTML = html;
    $("pBigAv").innerHTML = html;
    $("pName").textContent = pUser.name;
    $("pSideEmail").textContent = pUser.email;
    $("pSidePhone").textContent = pUser.phone;
  }

  function renderProfile() {
    pUser = MW.user();
    pPhoto = pUser.photo || pUser.photo_url || "";
    pPhotoFile = null;
    const list = MW.addresses(), def = list.find(a => a.def) || list[0];
    $("pFName").value = pUser.name;
    $("pEmail").value = pUser.email;
    $("pPhone").value = pUser.phone;
    $("pAddr").value  = def ? def.line : "";
    paintProfile();
  }

  $("pPhoto").onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { showToast("Choose a JPEG, PNG, or WebP image.", "⚠️"); return; }
    if (f.size > 5 * 1024 * 1024) { showToast("Choose a photo under 5 MB.", "⚠️"); return; }
    pPhotoFile = f;
    pPhoto = URL.createObjectURL(f);
    paintProfile();
  };

  const returnDialog = $("containerReturnDlg");
  const returnForm = $("containerReturnForm");
  const returnMethod = $("crMethod");
  const returnAddressWrap = $("crAddressWrap");
  const savedAddressSelect = $("crSavedAddress");
  const returnAddress = $("crAddress");
  const returnButton = $("requestContainerReturn");

  function populateReturnAddresses() {
    const addresses = MW.addresses();
    savedAddressSelect.innerHTML = '<option value="">Enter a different address</option>' + addresses.map((address, index) =>
      `<option value="${index}" ${address.def ? "selected" : ""}>${MW.esc(address.label)} — ${MW.esc(address.line)}</option>`
    ).join("");
    const selected = addresses.find(address => address.def) || addresses[0];
    returnAddress.value = selected ? selected.line : (MW.user().address || "");
    savedAddressSelect.onchange = () => {
      const address = addresses[Number(savedAddressSelect.value)];
      if (address) returnAddress.value = address.line;
    };
  }

  function updateReturnMethodFields() {
    returnAddressWrap.hidden = returnMethod.value !== "Rider Pickup";
    returnAddress.required = returnMethod.value === "Rider Pickup";
  }

  returnButton.addEventListener("click", async () => {
    await MWPortal.syncAddresses();
    populateReturnAddresses();
    const balance = MWPortal.borrowBalance();
    $("crQuantity").max = String(balance.available_to_return);
    $("crQuantity").value = String(Math.max(1, Number(balance.available_to_return) || 1));
    returnMethod.value = "Rider Pickup";
    $("crNote").value = "";
    updateReturnMethodFields();
    returnDialog.showModal();
  });
  returnMethod.addEventListener("change", updateReturnMethodFields);
  $("crCancel").addEventListener("click", () => returnDialog.close());
  returnForm.addEventListener("submit", async event => {
    event.preventDefault();
    const submit = $("crSubmit");
    const method = returnMethod.value;
    const quantity = Number($("crQuantity").value);
    const balance = MWPortal.borrowBalance();
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > Number(balance.available_to_return)) {
      showToast("Choose a quantity within your available borrowed-container balance.", "⚠️");
      return;
    }
    if (method === "Rider Pickup" && !returnAddress.value.trim()) {
      showToast("Enter the address where the rider should pick up the containers.", "⚠️");
      return;
    }
    submit.disabled = true;
    try {
      await mwrsRequest("/customer/container-return-requests", {
        method: "POST",
        body: {
          quantity,
          method,
          delivery_address: method === "Rider Pickup" ? returnAddress.value.trim() : "",
          note: $("crNote").value.trim()
        }
      });
      returnDialog.close();
      showToast("Container return request sent to station staff.", "✅");
      await Promise.all([refreshCustomerBorrowBalance(true), refreshCustomerBorrowHistory(true)]);
    } catch (error) {
      showToast(error.message, "⚠️");
    } finally {
      submit.disabled = false;
    }
  });

  $("pForm").addEventListener("submit", async e => {
    e.preventDefault();
    const address = $("pAddr").value.trim();
    try {
      let user = await mwrsRequest("/profile", {
        method: "PUT",
        body: { full_name: $("pFName").value.trim(), email: $("pEmail").value.trim(), phone: $("pPhone").value.trim(), address }
      });

      if (pPhotoFile) {
        user = await mwrsUpload("/profile/photo", pPhotoFile);
        pPhoto = user.photo_url || user.photo || "";
        pPhotoFile = null;
      }
      cacheAuthenticatedUser(user);
      const savedPhoto = user.photo_url || user.photo || pPhoto || "";
      const u = { id: user.id, full_name: user.full_name, name: user.full_name, email: user.email, phone: user.phone || "", address, role: user.role, photo_url: savedPhoto, photo: savedPhoto };
      MW.set("mwrs_user_customer", { ...MW.user(), id: user.id, full_name: user.full_name, ...u });
      const list = MW.addresses(), def = list.find(a => a.def) || list[0];
      if (def) def.line = address;
      else if (address) list.push({ label: "Home", line: address, phone: u.phone, def: true });
      MW.set("mwrs_addresses", list);
      pUser = u;
      pPhoto = savedPhoto;
      paintProfile();
      renderShell("profile");
      showToast("Profile updated.", "✅");
    } catch (error) { showToast(error.message, "⚠️"); }
  });

  /* ---------- Public API ---------- */
  return {
    setOrders(orders) { MW.set("mwrs_orders", orders); },
    setBorrowBalance(balance) {
      customerBorrowBalance = {
        borrowed_containers: Number(balance.borrowed_containers) || 0,
        available_to_return: Number(balance.available_to_return) || 0
      };
    },
    borrowBalance() {
      return customerBorrowBalance;
    },
    setBorrowHistory(history) {
      customerBorrowHistory = history;
      customerBorrowHistoryLoaded = true;
      customerBorrowHistoryError = "";
      if (current === "history") MWPortal.show("history");
    },
    setBorrowHistoryError(message) {
      customerBorrowHistoryError = message;
      if (current === "history") MWPortal.show("history");
    },
    setStationOpen(open) {
      customerStationOpen = open;
      const status = $("customerStationStatus");
      if (status) {
        status.className = `pill ${open ? "green" : "red"}`;
        status.textContent = open ? "Station Open" : "Station Closed";
      }
    },
    showStationClosed() {
      const dialog = $("stationClosedDialog");
      if (dialog && !dialog.open) dialog.showModal();
    },
    addresses() { return MW.addresses(); },
    syncAddresses() { return syncCustomerAddresses(); },
    currentPage() { return current; },
    show(name) {
      current = name;
      document.querySelectorAll("#portalApp .page").forEach(p => p.classList.toggle("active", p.id === "page-" + name));
      renderShell(name);
      PAGES[name].render();
      document.title = PAGES[name].title + " | Mangao's Water Refilling Station";
      window.scrollTo(0, 0);
    }
  };
})();

/* ---------- Router ---------- */
const PORTAL_PAGES = ["dashboard", "order", "history", "settings", "profile"];

function routeFromHash() {
  let name = location.hash.replace("#", "") || "dashboard";
  if (!PORTAL_PAGES.includes(name)) name = "dashboard";
  MWPortal.show(name);
}

window.addEventListener("hashchange", routeFromHash);

/* ---------- Init ---------- */
async function refreshCustomerOrders(showFailure = false) {
  try {
    const orders = await mwrsRequest("/customer/orders");
    MWPortal.setOrders(orders.map(customerOrderFromApi));
    const page = MWPortal.currentPage();
    if (page === "dashboard" || page === "history") MWPortal.show(page);
  } catch (error) {
    if (showFailure) showToast(error.message, "⚠️");
  }
}

async function refreshCustomerStationStatus(showFailure = false) {
  try {
    const status = await mwrsRequest("/station/status");
    if (typeof status?.stationOpen !== "boolean") throw new Error("The server returned an invalid station status.");
    MWPortal.setStationOpen(status.stationOpen);
    return status.stationOpen;
  } catch (error) {
    if (showFailure) showToast(error.message, "⚠️");
    return null;
  }
}

async function refreshCustomerBorrowBalance(showFailure = false) {
  try {
    const balance = await mwrsRequest("/customer/container-balance");
    if (!balance || !Number.isFinite(Number(balance.borrowed_containers)) || !Number.isFinite(Number(balance.available_to_return))) {
      throw new Error("The server returned an invalid borrowed-container balance.");
    }
    MWPortal.setBorrowBalance({
      borrowed_containers: Number(balance.borrowed_containers),
      available_to_return: Number(balance.available_to_return)
    });
    if (MWPortal.currentPage() === "dashboard") MWPortal.show("dashboard");
  } catch (error) {
    if (showFailure) showToast(error.message, "⚠️");
  }
}

async function refreshCustomerBorrowHistory(showFailure = false) {
  try {
    const history = await mwrsRequest("/customer/container-history");
    if (!history || !Array.isArray(history.borrowed) || !Array.isArray(history.return_requests)) {
      throw new Error("The server returned an invalid container history.");
    }
    MWPortal.setBorrowHistory(history);
  } catch (error) {
    if (showFailure) {
      MWPortal.setBorrowHistoryError(error.message);
      showToast(error.message, "⚠️");
    }
  }
}

async function syncCustomerProfile() {
  try {
    const profile = await mwrsRequest("/profile");
    if (profile) {
      cacheAuthenticatedUser(profile);
      const photo = profile.photo_url || profile.photo || "";
      const u = {
        id: profile.id,
        full_name: profile.full_name || profile.name,
        name: profile.full_name || profile.name,
        email: profile.email,
        phone: profile.phone || "",
        address: profile.address || "",
        role: profile.role,
        photo_url: photo,
        photo: photo
      };
      MW.set("mwrs_user_customer", { ...MW.user(), id: profile.id, full_name: profile.full_name || profile.name, ...u });
      const page = MWPortal.currentPage();
      if (page) MWPortal.show(page);
    }
  } catch (e) {}
}

if (isCustomer) {
  document.addEventListener("mwrs:damage-report-saved", () => refreshCustomerOrders(false));
  routeFromHash();
  syncCustomerProfile();
  MWPortal.syncAddresses();
  refreshCustomerOrders(true);
  refreshCustomerStationStatus(true);
  refreshCustomerBorrowBalance(true);
  refreshCustomerBorrowHistory(true);
  setInterval(() => {
    if (document.visibilityState === "visible") {
      refreshCustomerOrders(false);
      refreshCustomerStationStatus(false);
      refreshCustomerBorrowBalance(false);
      refreshCustomerBorrowHistory(false);
    }
  }, 12000);
}

})();

/* ##########################################################################
   WASHER PAGES (washer.html)
   Routes (location.hash): #dashboard  #walkin  #queue  #profile
   Needs a washer login from auth.html, otherwise goes back to the login page.
   ########################################################################## */
if (document.getElementById("washerApp")) (function () {

  /* ---------- Login guard ---------- */
  if (getStoredRole() !== "washer") {
    window.location.replace("auth.html#login");
    return;
  }

  warnIfOldCss("washerApp");

  const $ = id => document.getElementById(id);
  const toast = (msg, icon) => showToast(msg, icon || "💧");

  /* Data lives in localStorage until a backend is connected. */
  const CAPACITY = 60;
  const ITEMS = [
    { id: "big",   name: "Big Slim Gallon",      emo: "🫙", gal: 5,    pick: 30, del: 35 },
    { id: "round", name: "Round Gallon",         emo: "🪣", gal: 5,    pick: 30, del: 35 },
    { id: "mini",  name: "Mini Slim Gallon",     emo: "🧴", gal: 3,    pick: 15, del: 18 },
    { id: "7l",    name: "7 Liters Bottle",      emo: "🍶", gal: 1.85, pick: 12, del: 15 },
    { id: "810l",  name: "8-10 Liters Bottle",   emo: "🍾", gal: 2.38, pick: 14, del: 17 }
  ];

  const W = {
    get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (e) { return d; } },
    set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
    user() { return getPortalUser("washer") || this.get("mwrs_user_washer", { name: "Ben Flores", email: "washer@mwrs.ph", phone: "09181234567", address: "Mangao Station", photo: "" }); },
    state() { return this.get("mwrs_tank", { produced: 38, tankUsed: 22, lastRefilled: null }); },
    queue() {
      return this.get("mwrs_washer_queue", [
        { id: 1054, code: "AZ-1054", customer: "Liza Mendoza", item: "big",   qty: 4, status: "Pending Refill", total: 125, type: "Delivery", date: new Date(Date.now() - 3600000).toISOString() },
        { id: 1055, code: "AZ-1055", customer: "Mark Torres",  item: "round", qty: 2, status: "For Refilling",  total: 65,  type: "Delivery", date: new Date(Date.now() - 7200000).toISOString() },
        { id: 1056, code: "AZ-1056", customer: "Nina Cruz",    item: "mini",  qty: 3, status: "Ready",          total: 90,  type: "Pickup",   date: new Date(Date.now() - 10800000).toISOString() },
        { id: 1057, code: "AZ-1057", customer: "Walk-in",      item: "7l",    qty: 2, status: "Delivered",      total: 60,  type: "Walk-in",  date: new Date(Date.now() - 86400000).toISOString() },
        { id: 1058, code: "AZ-1058", customer: "Walk-in",      item: "810l",  qty: 2, status: "Delivered",      total: 60,  type: "Walk-in",  date: new Date(Date.now() - 90000000).toISOString() }
      ]);
    },
    esc(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); },
    initials(n) { return String(n || "").split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join("").toUpperCase(); },
    num(n) { return +(+n).toFixed(2); },
    item(id) { return ITEMS.find(i => i.id === id); }
  };

  const productIds = Object.fromEntries(ITEMS.map((item, index) => [item.name, index + 1]));
  const notifiedOrderIdsKey = "mwrs_washer_notified_orders";
  let notifiedOrderIds = new Set();
  try {
    const storedOrderIds = JSON.parse(localStorage.getItem(notifiedOrderIdsKey) || "[]");
    if (Array.isArray(storedOrderIds)) notifiedOrderIds = new Set(storedOrderIds.map(String));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  let washerQueueInitialized = false;
  let currentWasherPage = "dashboard";
  let washerActiveFilter = "all";
  let washerHistoryPreset = "all";
  let washerHistoryCustomDate = "";

  function trackWasherOrders(orders) {
    const activeOrders = orders.filter(order =>
      ["Pending", "Preparing", "Pending Refill", "For Refilling"].includes(order.rawStatus || order.status)
    );
    const isInitialQueue = !washerQueueInitialized;
    washerQueueInitialized = true;

    activeOrders.forEach(order => {
      const id = String(order.id);
      if (notifiedOrderIds.has(id)) return;
      notifiedOrderIds.add(id);
      if (!isInitialQueue) toast("New customer order", "🛍️");
    });

    localStorage.setItem(notifiedOrderIdsKey, JSON.stringify([...notifiedOrderIds]));
  }

  async function refreshWasherData(showFailure = false) {
    try {
      const [queue, tank, returnRequests] = await Promise.all([
        mwrsRequest("/washer/queue"),
        mwrsRequest("/washer/tank"),
        mwrsRequest("/staff/container-return-requests").catch(error => {
          if (showFailure) toast(error.message, "⚠️");
          return W.get("mwrs_container_returns", []);
        })
      ]);
      const washerQueue = queue.map(order => ({
        id: order.id,
        code: order.order_code,
        customer: order.customer_name,
        item: ITEMS.find(item => item.name === order.product_name)?.id || "big",
        product_name: order.product_name,
        qty: Number(order.quantity),
        status: order.status === "Preparing" ? "For Refilling" : order.status === "Pending" ? "Pending Refill" : order.status,
        rawStatus: order.status,
        total: Number(order.total_amount),
        date: order.created_at,
        containerType: order.container_type || order.product_name || "Gallon",
        damageReport: order.damageReport || order.damage_report || null,
        reportable: true,
        containerMode: order.container_mode || order.containerMode ||
          (String(order.container_option || "").toLowerCase().includes("borrow") ? "borrow" : "own"),
        containerOption: order.container_option ?? order.containerOption ?? order.gallonOption,
        isBorrow: order.isBorrow ?? order.borrow,
        type: order.order_type === "Walk-in" ? "Walk-in" : order.fulfillment_type === "Home delivery" ? "Delivery" : "Pickup"
      }));
      trackWasherOrders(washerQueue);
      W.set("mwrs_washer_queue", washerQueue);
      W.set("mwrs_container_returns", Array.isArray(returnRequests) ? returnRequests : []);
      W.set("mwrs_tank", {
        produced: Number(tank.total_produced_today),
        tankUsed: Number(tank.tank_capacity) - Number(tank.current_level),
        lastRefilled: tank.last_refilled_at
      });
      if (currentWasherPage === "dashboard" || currentWasherPage === "queue") routeFromHash();
    } catch (error) {
      if (showFailure) toast(error.message, "⚠️");
    }
  }

  const ICONS = {
    dashboard: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    walkin: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20c0-3.5 3-6 7-6s7 2.5 7 6M17 4.5a3.5 3.5 0 0 1 0 7M22 20c0-2.6-1.6-4.6-4-5.5"/>',
    queue: '<path d="M12 2.7l5.7 5.7a8 8 0 1 1-11.4 0z"/>',
    profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    check: '<path d="M5 12l5 5 9-10"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 0 0 4 0"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>'
  };
  const ico = n => `<svg class="ico" viewBox="0 0 24 24">${ICONS[n]}</svg>`;

  /* ---------- Shell (sidebar + topbar) ---------- */
  const NAV = [["dashboard", "Dashboard"], ["walkin", "Walk-in Order"], ["queue", "Refill Queue"], ["profile", "My Profile"]];

  function shell(page) {
    const u = W.user();
    const av = renderAvatarHtml(u.name, u.photo || u.photo_url);

    $("wSidebar").innerHTML = `
      <a class="logo" href="#dashboard"><img src="logo.png" alt="Mangao's Water Refilling Station"></a>
      <nav class="nav">${NAV.map(n => `<a href="#${n[0]}" class="${n[0] === page ? "active" : ""}">${ico(n[0])}<span>${n[1]}</span></a>`).join("")}</nav>
      <div class="side-user"><div class="av">${av}</div><div><b>${W.esc(u.name)}</b>Washer</div>
      <a href="auth.html#login" data-logout title="Log out" aria-label="Log out">${ico("logout")}</a></div>`;

    $("wTopbar").innerHTML = `
      <div><h1 id="wTopbarTitle">${PAGES[page].title}</h1><p id="wTopbarSub">Track and complete the refill queue.</p></div>
      <div class="top-right">${NotificationSystem.getBellHtml('washer')}<div class="av" id="wTopbarAvatar" style="border-radius:50%;background:var(--blue)">${av}</div></div>`;
    NotificationSystem.bind('washer');
  }

  /* Log out: invalidate the server session before leaving the portal. */
  $("wSidebar").addEventListener("click", e => {
    if (e.target.closest("[data-logout]")) { e.preventDefault(); logoutMWRS(); }
  });
  $("wView").addEventListener("click", async event => {
    const button = event.target.closest("[data-mark-container-return]");
    if (!button) return;
    button.disabled = true;
    try {
      await mwrsRequest(`/staff/container-return-requests/${button.dataset.markContainerReturn}/returned`, { method: "PATCH" });
      await refreshWasherData();
      toast("Container return confirmed and inventory updated.", "✅");
    } catch (error) {
      button.disabled = false;
      toast(error.message, "⚠️");
    }
  });

  /* Filter helper for Washer queue: Today Only for active operational tabs */
  function filterWasherQueue(all, filter) {
    if (filter === "processing") return all.filter(o => isOrderToday(o.date) && ["Pending Refill", "For Refilling", "Pending", "Preparing"].includes(o.status));
    if (filter === "ready") return all.filter(o => isOrderToday(o.date) && o.status === "Ready");
    if (filter === "completed") return all.filter(o => ["Delivered", "Completed"].includes(o.status) && matchesHistoryDate(o.date, washerHistoryPreset, washerHistoryCustomDate));
    return all.filter(o => isOrderToday(o.date) && !["Delivered", "Completed"].includes(o.status));
  }

  function renderWasherHistoryHeader(filteredList) {
    const batches = filteredList.length;
    const gallons = filteredList.reduce((s, o) => {
      const it = W.item(o.item) || { gal: 5 };
      return s + (Number(o.qty) || 1) * (it.gal || 5);
    }, 0);
    return `
      <div class="history-filter-bar" id="washerHistoryFilterBar">
        <div class="history-presets">
          <span style="font-size:12px;font-weight:600;color:#64748b;margin-right:4px">Date Filter:</span>
          <button type="button" class="history-preset-btn ${washerHistoryPreset === 'all' && !washerHistoryCustomDate ? 'active' : ''}" data-wpreset="all">All</button>
          <button type="button" class="history-preset-btn ${washerHistoryPreset === 'today' && !washerHistoryCustomDate ? 'active' : ''}" data-wpreset="today">Today</button>
          <button type="button" class="history-preset-btn ${washerHistoryPreset === 'yesterday' && !washerHistoryCustomDate ? 'active' : ''}" data-wpreset="yesterday">Yesterday</button>
          <button type="button" class="history-preset-btn ${washerHistoryPreset === 'week' && !washerHistoryCustomDate ? 'active' : ''}" data-wpreset="week">This Week</button>
        </div>
        <div class="history-custom-date">
          <label for="washerHistoryDateInput">Specific date:</label>
          <input type="date" id="washerHistoryDateInput" value="${washerHistoryCustomDate || ''}">
        </div>
      </div>
      <div class="history-summary-bar">
        <div class="history-summary-card">
          <small>Completed Batches</small>
          <b>${batches} batch${batches === 1 ? '' : 'es'}</b>
        </div>
        <div class="history-summary-card">
          <small>Gallons Washed &amp; Refilled</small>
          <b style="color:#0f766e">${W.num(gallons)} gal</b>
        </div>
      </div>
    `;
  }

  function renderWasherCards(orders, filter) {
    if (!orders.length) {
      const msgs = {
        all: { title: "No active refill orders today", desc: "Active orders for today will appear here." },
        processing: { title: "No orders in processing today", desc: "No gallons are currently queued for washing or refilling today." },
        ready: { title: "No ready orders today", desc: "No completed refills are currently waiting for pickup or delivery dispatch." },
        completed: { title: "No completed batches for this date", desc: "No completed refill batches match the selected date filter." }
      };
      const m = msgs[filter] || msgs.all;
      return `<div class="filter-empty-state">
        <div class="empty-icon">${ico("check")}</div>
        <h4>${m.title}</h4>
        <p>${m.desc}</p>
      </div>`;
    }
    return orders.map(o => {
      const it = W.item(o.item) || { name: o.product_name || "Gallon", gal: 5 };
      const g = W.num((it.gal || 5) * o.qty);
      const refillSub = o.qty * 30;
      const isDel = o.type === "Delivery";
      const total = o.total || (refillSub + (isDel ? 5 : 0));
      const isDone = o.status === "Ready" || o.status === "Delivered" || o.status === "Completed";
      const statusClass = (o.status === "For Refilling" || o.status === "Pending Refill") ? "amber" : (o.status === "Ready" ? "blue" : "green");
      const timeStr = o.date ? new Date(o.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      return `<div class="q-row" style="flex-wrap:wrap;align-items:flex-start;padding:14px 0;border-bottom:1px solid var(--line,#e2e8f0)">
        <div class="ic" style="margin-top:2px">${ico("queue")}</div>
        <div class="t" style="flex:1;min-width:220px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <b>#${W.esc(o.code || o.id)} · ${W.esc(o.customer)}</b>
            <span class="pill ${statusClass}">${W.esc(o.status)}</span>
            <span class="pill nodot ${o.type === 'Walk-in' ? 'green' : 'blue'}">${W.esc(o.type)}</span>
            ${containerModeBadge(o)}
          </div>
          <div style="font-size:12px;color:var(--muted);margin-top:4px">
            ${o.qty} × ${it.name} (${g} tank gal)${timeStr ? ` · ${timeStr}` : ''}
          </div>
          <div class="pricing-tag">
            Refill: ₱30 × ${o.qty} = ₱${refillSub}${isDel ? ' · Delivery: ₱5.00' : ''} · Total: <b>₱${total}</b>
          </div>
          ${damageReportActions(o)}
        </div>
        ${!isDone ? `
          <button class="btn primary" type="button" data-done="${W.esc(o.id)}" style="margin-top:4px">
            ${ico("check")} Mark as refilled
          </button>
        ` : `<span class="pill ${o.status === 'Ready' ? 'amber' : 'green'}" style="margin-top:6px">${o.status === 'Ready' ? 'Cleaned &amp; Ready' : 'Delivered'}</span>`}
      </div>`;
    }).join("");
  }

  function bindWasherDoneButtons() {
    document.querySelectorAll("#wView [data-done]").forEach(b => b.onclick = async () => {
      b.disabled = true;
      try {
        await mwrsRequest(`/washer/queue/${b.dataset.done}/complete`, { method: "POST", body: {} });
        await refreshWasherData();
        toast(`#${b.dataset.done} refilled; station stock and water deducted.`, "✅");
      } catch (error) {
        b.disabled = false;
        toast(error.message, "⚠️");
      }
    });
  }

  function bindWasherHistoryControls() {
    const bar = $("washerHistoryFilterBar");
    if (!bar) return;
    bar.querySelectorAll("[data-wpreset]").forEach(btn => {
      btn.onclick = () => {
        washerHistoryPreset = btn.dataset.wpreset;
        washerHistoryCustomDate = "";
        updateWasherQueueView();
      };
    });
    const dateInp = $("washerHistoryDateInput");
    if (dateInp) {
      dateInp.onchange = () => {
        washerHistoryCustomDate = dateInp.value;
        washerHistoryPreset = "";
        updateWasherQueueView();
      };
    }
  }

  function updateWasherQueueView() {
    const list = filterWasherQueue(W.queue(), washerActiveFilter);
    const header = washerActiveFilter === "completed" ? renderWasherHistoryHeader(list) : "";
    $("washerQueueRows").innerHTML = header + renderWasherCards(list, washerActiveFilter);
    bindWasherDoneButtons();
    bindWasherHistoryControls();
  }

  /* ---------- Dashboard + Refill Queue ---------- */
  function renderQueuePage() {
    const s = W.state(), allQ = W.queue();
    const left = Math.min(CAPACITY, Math.max(0, CAPACITY - s.tankUsed));
    const pct = Math.min(100, Math.max(0, Math.round(left / CAPACITY * 100)));
    const waterHeight = 110 * pct / 100;
    const waterY = 132 - waterHeight;
    const prodPct = Math.min(100, Math.round(s.produced / CAPACITY * 100));

    const todayActive = allQ.filter(o => isOrderToday(o.date) && !["Delivered", "Completed"].includes(o.status)).length;
    const procCount = allQ.filter(o => isOrderToday(o.date) && ["Pending Refill", "For Refilling", "Pending", "Preparing"].includes(o.status)).length;
    const readyCount = allQ.filter(o => isOrderToday(o.date) && o.status === "Ready").length;
    const compCount = allQ.filter(o => ["Delivered", "Completed"].includes(o.status)).length;

    const filtered = filterWasherQueue(allQ, washerActiveFilter);
    const headerHtml = washerActiveFilter === "completed" ? renderWasherHistoryHeader(filtered) : "";
    const rowsHtml = renderWasherCards(filtered, washerActiveFilter);

    $("wView").innerHTML = `
      <section class="card hero"><div><small>Today's production</small><b>${W.num(s.produced)}<i>/ ${CAPACITY} gallons</i></b><p>${Math.max(0, W.num(CAPACITY - s.produced))} gallons remaining to reach the daily tank capacity.</p></div>
        <div class="ring" style="--p:${prodPct}%"><span>${prodPct}%</span></div></section>
      <section class="card"><div class="card-head"><div style="display:flex;gap:12px"><div class="alert-ic">${ico("bell")}</div><div><h3>60-gallon tank refill alert</h3><p class="hint" style="margin:2px 0 0">The level decreases automatically when a refill order is completed.</p></div></div>
        <span class="pill amber">${W.num(left)} gallons remaining</span></div>
        <div class="tank-wrap"><div class="tank"><svg class="tank-jug" viewBox="0 0 120 145" width="112" height="136" role="img" aria-label="Water tank ${pct}% full">
          <defs>
            <linearGradient id="washerTankWaterGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#7dd3fc"/><stop offset="20%" stop-color="#67e8f9"/><stop offset="100%" stop-color="#0284c7"/></linearGradient>
            <clipPath id="washerTankBottleClip"><rect x="14" y="18" width="92" height="116" rx="18"/></clipPath>
          </defs>
          <rect x="14" y="18" width="92" height="116" rx="18" fill="#f4f9fc" style="filter: drop-shadow(0 4px 10px rgba(15, 23, 42, 0.08))"/>
          <rect class="tank-water-fill" x="14" y="${waterY}" width="92" height="${waterHeight}" fill="url(#washerTankWaterGradient)" clip-path="url(#washerTankBottleClip)"/>
          ${pct > 0 ? `<path d="M24 ${waterY + 1.5} Q60 ${waterY + 4} 96 ${waterY + 1.5}" fill="none" stroke="#e0f7ff" stroke-width="2.5" stroke-linecap="round" opacity=".8" clip-path="url(#washerTankBottleClip)"/>` : ""}
          <g fill="none" stroke="#9db8c9" stroke-width="2.5" stroke-linecap="round"><line x1="88" y1="49.5" x2="98" y2="49.5"/><line x1="88" y1="77" x2="98" y2="77"/><line x1="88" y1="104.5" x2="98" y2="104.5"/></g>
          <rect x="14" y="18" width="92" height="116" rx="18" fill="none" stroke="#9db8c9" stroke-width="4.5"/>
          <rect x="42" y="6" width="36" height="12" rx="4" fill="#e2edf4" stroke="#9db8c9" stroke-width="3.5"/>
        </svg>60-gallon tank</div>
        <div class="tank-info"><small>Current water level</small><div class="pct">${pct}%<em>${W.num(left)} / ${CAPACITY} gallons</em></div><div class="bar"><i style="width:${pct}%"></i></div>
        <div class="last"><span>Last refilled</span><b>${s.lastRefilled ? new Date(s.lastRefilled).toLocaleString() : "Not recorded yet"}</b></div>
        <button class="btn primary" type="button" id="tankBtn">${ico("check")} Mark tank refilled</button></div></div></section>
      <section class="stats">
        <div class="card stat"><div class="ic">${ico("queue")}</div><div><small>Refilled today</small><b>${W.num(s.produced)}</b><span>Gallons completed</span></div></div>
        <div class="card stat"><div class="ic amber">${ico("clock")}</div><div><small>In queue today</small><b>${procCount}</b><span>Processing</span></div></div>
        <div class="card stat"><div class="ic green">${ico("check")}</div><div><small>Ready today</small><b>${readyCount}</b><span>Ready for dispatch</span></div></div></section>
      ${containerReturnCards(W.get("mwrs_container_returns", []), W.esc)}
      <section class="card">
        <div class="card-head">
          <div>
            <h3>Refill Queue &amp; Production</h3>
            <p class="hint">Filter today's washing queue, ready containers, or view completed history.</p>
          </div>
          <a class="btn primary" href="#walkin">${ico("walkin")} Walk-in order</a>
        </div>
        <div class="filter-tabs" id="washerFilterTabs">
          <button class="filter-tab ${washerActiveFilter === 'all' ? 'active' : ''}" type="button" data-wfilter="all">All Active (Today) <span class="tab-badge">${todayActive}</span></button>
          <button class="filter-tab ${washerActiveFilter === 'processing' ? 'active' : ''}" type="button" data-wfilter="processing">Processing <span class="tab-badge count-amber">${procCount}</span></button>
          <button class="filter-tab ${washerActiveFilter === 'ready' ? 'active' : ''}" type="button" data-wfilter="ready">Ready <span class="tab-badge count-blue">${readyCount}</span></button>
          <button class="filter-tab ${washerActiveFilter === 'completed' ? 'active' : ''}" type="button" data-wfilter="completed">Completed History <span class="tab-badge count-green">${compCount}</span></button>
        </div>
        <div id="washerQueueRows">${headerHtml}${rowsHtml}</div>
      </section>
      <section class="card note">${ico("shield")}<div><b>Production access</b>You can view pending refill orders, track washing status, and mark completed gallons as ready for delivery.</div></section>`;

    $("tankBtn").onclick = async () => {
      try {
        await mwrsRequest("/washer/tank/refill", { method: "POST", body: {} });
        await refreshWasherData();
        toast("Tank marked as refilled", "✅");
      } catch (error) { toast(error.message, "⚠️"); }
    };

    document.querySelectorAll("#washerFilterTabs .filter-tab").forEach(tab => {
      tab.onclick = () => {
        washerActiveFilter = tab.dataset.wfilter;
        document.querySelectorAll("#washerFilterTabs .filter-tab").forEach(t => t.classList.toggle("active", t === tab));
        updateWasherQueueView();
      };
    });

    bindWasherDoneButtons();
    bindWasherHistoryControls();
  }

  /* ---------- Walk-in order ---------- */
  function renderWalkin() {
    const custs = () => W.get("mwrs_walkin_customers", []);
    let customerDirectory = [];
    let directoryLoaded = false;

    $("wView").innerHTML = `
      <section class="card"><div class="card-head"><div><h3>Search existing customer</h3><p class="hint">Search by name, phone, email, or address to auto-fill saved details.</p></div><span class="pill">Walk-in</span></div>
        <div class="field"><label for="search">Search customer</label><input id="search" placeholder="Enter name, phone, email, or address" autocomplete="off"></div><div id="results" aria-live="polite"></div></section>
      <div class="w-grid"><div style="display:grid;gap:16px">
        <section class="card"><div class="card-head"><div><h3>Customer details</h3><p class="hint">Quick-add first-time customers using only essential information.</p></div><button class="btn" type="button" id="regBtn">${ico("plus")} Quick register customer</button></div>
          <div class="form-grid"><div class="field"><label for="cname">Customer name</label><input id="cname" minlength="2" placeholder="Full name"></div>
          <div class="field"><label for="cphone">Mobile number</label><input id="cphone" type="tel" inputmode="numeric" maxlength="11" pattern="[0-9]{11}" placeholder="09XX XXX XXXX"></div>
          <div class="field"><label for="caddr">Delivery address</label><input id="caddr" placeholder="House no., street, barangay"></div>
          <div class="field"><label for="clm">Landmark</label><input id="clm" placeholder="Nearest landmark"></div></div></section>
        <section class="card"><div class="step-h"><span class="step-n">1</span><div><h3>Water and quantity</h3><p class="hint" style="margin:0">Select the dropped-off container and number of refills.</p></div></div>
          <div class="opts">${ITEMS.map((i, n) => `<label class="opt"><input type="radio" name="item" value="${i.id}" ${n ? "" : "checked"}><span class="emo">${i.emo}</span><span><b>${i.name}</b><small>₱${i.pick} pickup · ₱${i.del} delivery</small></span><span class="dot"></span></label>`).join("")}</div>
          <div class="qty-row"><span>Quantity</span><div class="qty"><button type="button" id="minus" aria-label="Decrease">−</button><span id="qty">1</span><button type="button" id="plus" aria-label="Increase">+</button></div></div></section>
        <section class="card"><div class="step-h"><span class="step-n">2</span><div><h3>Container option</h3><p class="hint" style="margin:0">Choose which container will be used for the refill.</p></div></div>
          <div class="opts" style="grid-template-columns:1fr">
          <label class="opt"><input type="radio" name="containerMode" value="own" checked><span><b>Own Container</b><small>Customer brought their own clean gallon for refilling.</small></span><span class="dot"></span></label>
          <label class="opt"><input type="radio" name="containerMode" value="borrow"><span><b>Borrow Container</b><small>Customer borrows a station-owned container (tracked under Suki Borrow Logs).</small></span><span class="dot"></span></label></div></section>
        <section class="card"><div class="step-h"><span class="step-n">3</span><div><h3>Fulfillment and payment</h3><p class="hint" style="margin:0">Choose whether the customer waits at the station or requests delivery.</p></div></div>
          <div class="opts" style="grid-template-columns:1fr">
          <label class="opt"><input type="radio" name="ful" value="pickup" checked><span><b>Wait for station pickup (Free)</b><small>Customer pays the pickup rate and waits for the completed refill.</small></span><span class="dot"></span></label>
          <label class="opt"><input type="radio" name="ful" value="delivery"><span><b>Station drop-off → Home delivery</b><small>Customer leaves the empty gallon and pays delivery rate upon arrival.</small></span><span class="dot"></span></label></div></section>
      </div>
      <aside class="card sum"><h3>Order summary</h3>
        <div class="ln" style="margin-top:16px"><span id="sItem"></span><b id="sPrice"></b></div>
        <div class="ln"><span>Delivery fee</span><b id="sDelFee">Free</b></div>
        <div class="ln"><span>Tank usage</span><b id="sGal"></b></div>
        <div class="ln"><span>Container</span><b id="sContainer"></b></div>
        <div class="ln"><span>Fulfillment</span><b id="sFul"></b></div>
        <div class="ln"><span>Payment</span><b id="sPay"></b></div>
        <div class="ln tot"><span>Total</span><b id="sTot"></b></div>
        <button class="btn primary block" type="button" id="saveBtn">Save &amp; queue order</button>
      </aside></div>`;

    bindCustomerNameInput($("cname"));
    bindCustomerPhoneInput($("cphone"));

    let qty = 1;
    const val = n => document.querySelector(`#wView [name=${n}]:checked`).value;

    const calc = () => {
      const it = W.item(val("item")), d = val("ful") === "delivery", containerMode = val("containerMode");
      const unitPrice = d ? it.del : it.pick;
      const refillFee = it.pick * qty;
      const deliveryFee = d ? (it.del - it.pick) * qty : 0;
      const total = unitPrice * qty;
      $("qty").textContent = qty;
      $("sItem").textContent = `${it.name} × ${qty}`;
      $("sPrice").textContent = `₱${it.pick} × ${qty} = ₱${refillFee}`;
      $("sDelFee").textContent = d ? `₱${deliveryFee}.00 (₱${it.del - it.pick}/gal)` : "Free";
      $("sGal").textContent = W.num(it.gal * qty).toFixed(2) + " gal";
      $("sContainer").textContent = containerMode === "borrow" ? "Borrow Container" : "Own Container";
      $("sFul").textContent = d ? "Home delivery" : "Wait for pickup";
      $("sPay").textContent = d ? "Cash on delivery (₱" + total + ")" : "Paid to washer (₱" + total + ")";
      $("sTot").textContent = "₱" + total;
      return { it, d, total, containerMode };
    };

    document.querySelectorAll("#wView input[type=radio]").forEach(r => r.onchange = calc);
    $("minus").onclick = () => { qty = Math.max(1, qty - 1); calc(); };
    $("plus").onclick  = () => { qty = Math.min(50, qty + 1); calc(); };
    calc();

    const savedCustomers = () => {
      const merged = new Map();
      [...customerDirectory, ...custs()].forEach(customer => {
        const name = customer.name || customer.full_name || "";
        const phone = customer.phone || "";
        const digits = phone.replace(/\D/g, "");
        const phoneKey = digits.startsWith("63") ? `0${digits.slice(2)}` : digits;
        const key = phoneKey || `${name.toLowerCase()}-${customer.id || ""}`;
        const current = merged.get(key) || {};
        const addresses = [
          ...(Array.isArray(current.addresses) ? current.addresses : []),
          ...(Array.isArray(customer.addresses) ? customer.addresses : [])
        ];
        merged.set(key, {
          ...current,
          ...customer,
          name,
          phone,
          addr: customer.address || customer.addr || current.addr || "",
          lm: customer.lm || current.lm || "",
          addresses,
          borrowedContainers: customer.borrowedContainers || current.borrowedContainers || []
        });
      });
      return [...merged.values()];
    };

    const renderCustomerResults = query => {
      const term = query.trim().toLowerCase();
      const customers = savedCustomers();
      const matches = term ? customers.filter(customer => {
        const searchFields = [
          customer.name, customer.full_name, customer.phone, customer.email,
          customer.address, customer.addr,
          ...(customer.addresses || []).map(address => address.line_address || address.address)
        ];
        const phoneDigits = term.replace(/\D/g, "");
        const normalizedPhoneDigits = phoneDigits.startsWith("63") ? `0${phoneDigits.slice(2)}` : phoneDigits;
        return searchFields.some(value => String(value || "").toLowerCase().includes(term)) ||
          (normalizedPhoneDigits.length > 0 && String(customer.phone || "").replace(/\D/g, "")
            .replace(/^63/, "0").includes(normalizedPhoneDigits));
      }) : [];
      $("results").innerHTML = matches.length
        ? `<div class="results">${matches.map((customer, index) => {
          const address = customer.address || customer.addr ||
            customer.addresses?.find(saved => saved.is_default)?.line_address ||
            customer.addresses?.[0]?.line_address || "";
          const borrowed = (customer.borrowedContainers || [])
            .filter(container => Number(container.quantity ?? container.remaining_quantity) > 0)
            .map(container => `${container.container_size || "Container"} ×${Number(container.quantity ?? container.remaining_quantity)}`)
            .join(", ") || "None";
          return `<button type="button" data-customer-index="${index}">
            <b>${W.esc(customer.name || customer.full_name || "Customer")}</b>
            <small style="display:block">${W.esc(customer.phone || "No phone")} · ${W.esc(address || "No saved address")}</small>
            <small style="display:block">Active borrowed containers: ${W.esc(borrowed)}</small>
          </button>`;
        }).join("")}</div>`
        : (term
          ? `<p class="hint" style="margin-top:8px">${directoryLoaded ? "No saved customer found. Use Quick register to add one." : "Searching customer directory…"}</p>`
          : "");
      document.querySelectorAll("#results [data-customer-index]").forEach(button => button.onclick = () => {
        const customer = matches[button.dataset.customerIndex];
        const address = customer.address || customer.addr ||
          customer.addresses?.find(saved => saved.is_default)?.line_address ||
          customer.addresses?.[0]?.line_address || "";
        $("cname").value = customer.name || customer.full_name || "";
        $("cphone").value = customer.phone || "";
        $("caddr").value = address;
        $("clm").value = customer.lm || "";
        $("results").innerHTML = "";
      });
    };

    const searchInput = $("search");
    searchInput.oninput = event => renderCustomerResults(event.target.value);
    mwrsRequest("/customers").then(customers => {
      if (!searchInput.isConnected) return;
      if (!Array.isArray(customers)) throw new Error("The server returned an invalid customer directory.");
      customerDirectory = customers;
      directoryLoaded = true;
      renderCustomerResults(searchInput.value);
    }).catch(error => {
      if (!searchInput.isConnected) return;
      directoryLoaded = true;
      const query = searchInput.value.trim();
      renderCustomerResults(query);
      if (query) {
        $("results").insertAdjacentHTML("beforeend", `<p class="hint" style="margin-top:8px">Customer directory unavailable: ${W.esc(error.message)} Local results may be incomplete.</p>`);
      } else {
        toast(error.message, "⚠️");
      }
    });

    const cust = () => ({ name: $("cname").value.trim(), phone: $("cphone").value.trim(), addr: $("caddr").value.trim(), lm: $("clm").value.trim() });

    $("regBtn").onclick = () => {
      const c = cust();
      if (!isValidCustomerName(c.name)) return toast("Customer name must contain letters only and no special characters.", "⚠️");
      if (!isValidCustomerPhone(c.phone, true)) return toast("Mobile number must be exactly 11 digits (e.g., 09XXXXXXXXX).", "⚠️");
      const l = custs().filter(x => x.phone !== c.phone);
      l.push(c);
      W.set("mwrs_walkin_customers", l);
      toast("Customer saved", "✅");
    };

    $("saveBtn").onclick = async () => {
      const c = cust(), { it, d, containerMode } = calc();
      if (!isValidCustomerName(c.name)) return toast("Customer name must contain letters only and no special characters.", "⚠️");
      if (!isValidCustomerPhone(c.phone)) return toast("Mobile number must be exactly 11 digits (e.g., 09XXXXXXXXX).", "⚠️");
      if (d && !c.addr) return toast("Add a delivery address for home delivery", "📍");
      const button = $("saveBtn");
      button.disabled = true;
      try {
        const created = await mwrsRequest("/washer/walkin-order", {
          method: "POST",
          body: {
            customer_name: c.name,
            customer_phone: c.phone,
            product_id: productIds[it.name],
            quantity: qty,
            containerMode,
            fulfillment_type: d ? "Home delivery" : "Store pickup",
            delivery_address: c.addr || undefined
          }
        });
        await refreshWasherData();
        toast(`#${created.id} added to the refill queue`, "✅");
        setTimeout(() => { location.hash = "queue"; }, 700);
      } catch (error) { toast(error.message, "⚠️"); }
      finally { button.disabled = false; }
    };
  }

  /* ---------- Profile ---------- */
  function renderProfile() {
    const u = W.user();
    const av = renderAvatarHtml(u.name, u.photo || u.photo_url);

    $("wView").innerHTML = `<div class="w-grid"><section class="card"><div class="card-head"><div><h3>My profile</h3><p class="hint">Set up and update your photo and personal account information.</p></div><span class="pill green" style="background:#e6f2fa;color:#2a6f96">washer</span></div>
      <div class="photo-box"><div class="big-av" id="pv">${av}</div><div><b style="font-size:12px;color:var(--head)">Profile picture</b><p class="hint" style="margin:2px 0 8px">Upload a clear square photo so station staff can identify you.</p>
      <label class="btn" for="photo" style="height:30px">Choose photo</label><input type="file" id="photo" accept="image/*" hidden></div></div>
      <div class="form-grid"><div class="field"><label for="n">Full name</label><input id="n" value="${W.esc(u.name)}"></div><div class="field"><label for="e">Email address</label><input id="e" type="email" value="${W.esc(u.email)}"></div>
      <div class="field"><label for="p">Contact number</label><input id="p" inputmode="tel" value="${W.esc(u.phone)}"></div><div class="field"><label for="a">Home address</label><input id="a" value="${W.esc(u.address)}"></div></div>
      <button class="btn primary" type="button" id="save" style="margin-top:18px">Save profile changes</button></section>
      <aside class="card profile-card"><div class="big-av">${av}</div><h3>${W.esc(u.name)}</h3><p class="hint">Washer account</p><span class="pill green">Active</span>
      <dl><dt>Member email</dt><dd>${W.esc(u.email)}</dd><dt>Contact number</dt><dd>${W.esc(u.phone)}</dd></dl></aside></div>`;

    let photo = u.photo || u.photo_url || "";
    let photoFile = null;

    $("photo").onchange = e => {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 5 * 1024 * 1024) return toast("Choose a photo under 5 MB", "⚠️");
      photoFile = f;
      photo = URL.createObjectURL(f);
      $("pv").innerHTML = `<img src="${photo}" alt="">`;
    };

    $("save").onclick = async () => {
      const name = $("n").value.trim();
      if (!name) return toast("Name is required", "⚠️");
      const saveBtn = $("save");
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving...";
      try {
        let user = await mwrsRequest("/profile", {
          method: "PUT",
          body: { full_name: name, email: $("e").value.trim(), phone: $("p").value.trim(), address: $("a").value.trim() }
        });
        if (photoFile) {
          user = await mwrsUpload("/profile/photo", photoFile);
          photo = user.photo_url || user.photo || photo;
          photoFile = null;
        }
        cacheAuthenticatedUser(user);
        const savedPhoto = user.photo_url || user.photo || photo || "";
        W.set("mwrs_user_washer", { ...W.user(), id: user.id, full_name: user.full_name, name: user.full_name, email: user.email, phone: user.phone || "", address: user.address || "", photo_url: savedPhoto, photo: savedPhoto, role: user.role });
        toast("Profile saved", "✅");
        shell("profile");
        renderProfile();
      } catch (err) {
        toast(err.message || "Error saving profile", "⚠️");
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = "Save profile changes";
      }
    };
  }

  /* ---------- Router ---------- */
  const PAGES = {
    dashboard: { title: "Dashboard",     render: renderQueuePage },
    walkin:    { title: "Walk-in Order", render: renderWalkin },
    queue:     { title: "Refill Queue",  render: renderQueuePage },
    profile:   { title: "My Profile",    render: renderProfile }
  };

  function routeFromHash() {
    let name = location.hash.replace("#", "") || "dashboard";
    if (!PAGES[name]) name = "dashboard";
    currentWasherPage = name;
    shell(name);
    PAGES[name].render();
    document.title = PAGES[name].title + " | Mangao's Water Refilling Station";
    window.scrollTo(0, 0);
  }

  async function syncWasherProfile() {
    try {
      const profile = await mwrsRequest("/profile");
      if (profile) {
        cacheAuthenticatedUser(profile);
        const photo = profile.photo_url || profile.photo || "";
        W.set("mwrs_user_washer", {
          ...W.user(),
          id: profile.id,
          full_name: profile.full_name || profile.name,
          name: profile.full_name || profile.name,
          email: profile.email,
          phone: profile.phone || "",
          address: profile.address || "",
          photo_url: photo,
          photo: photo,
          role: profile.role
        });
        shell(currentWasherPage);
        if (currentWasherPage === "profile") renderProfile();
      }
    } catch (e) {}
  }

  window.addEventListener("hashchange", routeFromHash);
  document.addEventListener("mwrs:damage-report-saved", () => refreshWasherData(false));
  routeFromHash();
  syncWasherProfile();
  refreshWasherData(true);
  setInterval(() => {
    if (document.visibilityState === "visible") refreshWasherData();
  }, 10000);

})();


/* ##########################################################################
   ADMIN PAGES  (admin.html)
   Routes (location.hash): #overview  #pos  #orders  #inventory  #expenses  #users  #profile
   Needs an admin login from auth.html, otherwise goes back to the login page.
   ########################################################################## */
if (document.getElementById("adminApp")) (function () {

  /* ---------- Login guard ---------- */
  if (getStoredRole() !== "admin") {
    window.location.replace("auth.html#login");
    return;
  }

  warnIfOldCss("adminApp");

/* Admin portal — shared data + layout. */
const CAP=60;
const ITEMS=[
 {id:'big',name:'Big Slim Gallon',short:'Big slim',emo:'🫙',pick:30,del:35,cont:'Slim'},
 {id:'round',name:'Round Gallon',short:'Round',emo:'🪣',pick:30,del:35,cont:'Round'},
 {id:'mini',name:'Mini Slim Gallon',short:'Mini slim',emo:'🧴',pick:15,del:18,cont:'Mini'},
 {id:'7l',name:'7 Liters Bottle',short:'7L bottle',emo:'🍶',pick:12,del:15,cont:null},
 {id:'810l',name:'8-10 Liters Bottle',short:'8-10L bottle',emo:'🍾',pick:14,del:17,cont:null}];

const PIC={
 big:'<img class="pic" src="product_slim.png" alt="" loading="lazy">',
 round:'<img class="pic" src="product_round.png" alt="" loading="lazy">',
 mini:'<img class="pic" src="product_mini.png" alt="" loading="lazy">',
 '7l':'<img class="pic" src="product_7l.png" alt="" loading="lazy">',
 '810l':'<img class="pic" src="product_8_10l.png" alt="" loading="lazy">'
};
const CONTAINER_SIZE_BY_ITEM={big:'Slim',round:'Round',mini:'Mini','7l':'Bottle','810l':'Bottle'};
const IC_SEARCH='<svg class="fi" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
 IC_USER='<svg class="fi" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>',
 IC_PHONE='<svg class="fi" viewBox="0 0 24 24"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/></svg>',
 IC_INFO='<svg class="fi" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>';
const PAGES=[['Overview','Sales and station summary'],['Walk-in POS','Record walk-in sales'],['Orders & Delivery','View and update orders'],['Refill Queue','Gallons waiting to be refilled'],['Inventory','Stock of gallons and supplies'],['Expenses & Payroll','Costs and staff pay'],['User Management','Staff accounts and roles'],['My Profile','Own account details']];
const CATS=['Maintenance','Filters','Utilities','Lab tests','Supplies','Other'];
const $=id=>document.getElementById(id);
const E=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const peso=n=>'₱'+Math.round(n).toLocaleString('en-US');
const ago=n=>new Date(Date.now()-n*864e5).toISOString();
const day=i=>new Date(i).toLocaleDateString('en-US',{month:'short',day:'numeric'});
const daytime=i=>new Date(i).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const ini=n=>n.split(/\s+/).map(w=>w[0]).slice(0,2).join('').toUpperCase();
const item=id=>ITEMS.find(i=>i.id===id);
const itemsTxt=o=>o.qty+' '+item(o.item).short;
let adminOrdersLoaded=false;
const DEF={
 user:()=>({name:'Andrea Cruz',email:'admin@mwrs.ph',phone:'09995184557',address:'Mangao Station',photo:''}),
 orders:()=>[],
 overview:()=>null,
 inv:()=>[{id:'caps',name:'Bottle caps',qty:200,min:10,max:500},{id:'seals',name:'Safety seals',qty:200,min:10,max:500},{id:'covers',name:'Gallon covers',qty:150,min:5,max:250},{id:'Slim',name:'Slim gallons',qty:50,min:20,max:100},{id:'Round',name:'Round gallons',qty:50,min:20,max:100},{id:'Mini',name:'Mini gallons',qty:30,min:5,max:100},{id:'Bottle',name:'Refill bottles',qty:40,min:5,max:100}],
 borrow:()=>[{id:1,customer:'Irena',phone:'',size:'Round',qty:1,date:ago(1),returned:false},{id:2,customer:'Maria Santos',phone:'0917 123 4567',size:'Slim',qty:2,date:ago(1),returned:false},{id:3,customer:'Jose Ramirez',phone:'0928 412 9081',size:'Round',qty:3,date:ago(3),returned:false},{id:4,customer:'Carmela Reyes',phone:'0917 888 2210',size:'Slim',qty:2,date:ago(9),returned:false},{id:5,customer:'Tindahan ni Berto',phone:'0919 330 4471',size:'Slim',qty:5,date:ago(13),returned:false},{id:6,customer:'Maria Santos',phone:'0917 123 4567',size:'Slim',qty:1,date:ago(24),returned:true}],
 exp:()=>[{id:1,cat:'Filters',desc:'Water filter replacement',amount:2800,date:ago(7)},{id:2,cat:'Utilities',desc:'Electricity and utilities',amount:8550,date:ago(4)},{id:3,cat:'Lab tests',desc:'Monthly bacteriological water test',amount:2300,date:ago(2)},{id:4,cat:'Supplies',desc:'Caps, seals and shrink covers',amount:2660,date:ago(1)}],
 staff:()=>[{name:'Andrea Cruz',email:'admin@mwrs.ph',password:'admin',role:'Admin',active:true,phone:'09995184557',address:'Mangao Station'},{name:'Carlo Reyes',email:'rider@mwrs.ph',password:'rider',role:'Rider',active:true,phone:'09171234567',address:'Quezon City'},{name:'Ben Flores',email:'washer@mwrs.ph',password:'washer',role:'Washer',active:true,phone:'09181234567',address:'Mangao Station'}],
 perms:()=>({Rider:[0,0,1,0,0,0,0,1],Washer:[0,0,1,1,0,0,0,1]}),
 pay:()=>({days:6,rate:10,washerRate:2,range:'7',rows:{'rider@mwrs.ph':{wage:400,deliv:0,gallons:0},'washer@mwrs.ph':{wage:400,deliv:0,gallons:0}}}),
 lab:()=>({last:null,due:null,result:null,lab_reference:null,notes:null}),
 containerReturns:()=>[],
 customers:()=>[]};
const ALLOWED_STAFF_ROLES=['rider','washer','admin','staff'];
function isStaffRole(role){
 if(!role)return false;
 const r=String(role).trim().toLowerCase();
 return ALLOWED_STAFF_ROLES.includes(r)&&r!=='customer';
}
function roleBadge(role){
 const r=String(role||'').trim().toLowerCase();
 let cls='nodot';
 let label='Staff';
 if(r==='rider'){cls+=' blue';label='Rider';}
 else if(r==='washer'){cls+=' amber';label='Washer';}
 else if(r==='admin'){cls+=' green';label='Admin';}
 else{label=role?role[0].toUpperCase()+role.slice(1).toLowerCase():'Staff';}
 return `<span class="pill ${cls}" style="font-weight:600;letter-spacing:.3px">${label}</span>`;
}
const A={
 get(k){
  try{
   if(k==='orders'&&!adminOrdersLoaded)return[];
   const v=k==='user'?getPortalUser('admin'):JSON.parse(localStorage.getItem('mwrsA_'+k));
   if(v!=null){
    if(k==='staff')return Array.isArray(v)?v.filter(s=>isStaffRole(s&&s.role)):DEF.staff();
    return v;
   }
  }catch(e){}
  return DEF[k]();
 },
 set(k,v){
  if(k==='staff'&&Array.isArray(v)){
   v=v.filter(s=>isStaffRole(s&&s.role));
  }
  if(k==='user')v={...this.get('user'),...v};
  localStorage.setItem(k==='user'?'mwrs_user_admin':'mwrsA_'+k,JSON.stringify(v));
 }
};
const tank=()=>{try{return JSON.parse(localStorage.getItem('mwrs_tank'))||{produced:38}}catch(e){return{produced:38}}};
const toast=m=>showToast(m);
let refreshingAdminOrders=false;
let refreshingAdminOperations=false;
let refreshAdminOperationsQueued=false;
let refreshAdminOperationsQueuedFailure=false;
let adminDamageReports=[];
function adminOrderFulfillment(order){
 const values=[order.fulfillment,order.deliveryMethod,order.fulfillment_type].filter(Boolean);
 return values.some(value=>String(value).toLowerCase().includes('deliver'))?'Home delivery':'Store pickup';
}
async function refreshAdminOrders(showFailure=false){
 if(refreshingAdminOrders)return;
 refreshingAdminOrders=true;
 try{
  const[ordersResult,usersResult]=await Promise.allSettled([mwrsRequest('/admin/orders'),mwrsRequest('/admin/users')]);
  if(ordersResult.status==='rejected')throw ordersResult.reason;
  const orders=ordersResult.value;
  if(!Array.isArray(orders))throw new Error('The server returned an invalid orders list.');
  const productIds={'Big Slim Gallon':'big','Round Gallon':'round','Mini Slim Gallon':'mini','7 Liters Bottle':'7l','8-10 Liters Bottle':'810l'};
  adminOrdersLoaded=true;
  A.set('orders',orders.map(order=>({
   id:order.order_code,dbId:order.id,customer:order.customer_name,type:order.order_type==='Online'?'Online':'Walk-in',
   item:productIds[order.product_name]||'big',qty:Number(order.quantity),amount:Number(order.total_amount),
   ful:adminOrderFulfillment(order),address:order.delivery_address||'',rider:order.rider_name||'',riderId:order.rider_id,
   containerType:order.container_type||order.product_name||'Gallon',damageReport:order.damageReport||order.damage_report||null,
   reportable:true,
   containerMode:order.container_mode||order.containerMode||(String(order.container_option||'').toLowerCase().includes('borrow')?'borrow':'own'),
   containerOption:order.container_option??order.containerOption??order.gallonOption,isBorrow:order.isBorrow??order.borrow,
   status:order.status,paid:order.payment_status,date:order.created_at
  })));
  if(usersResult.status==='fulfilled'){
   const users=usersResult.value;
   if(!Array.isArray(users))throw new Error('The server returned an invalid users list.');
   // STRICT STAFF ROLE FILTERING: Only include internal staff roles, strictly exclude customers
   const staffUsers=users.filter(user=>isStaffRole(user.role));
   A.set('staff',staffUsers.map(user=>({
    id:user.id,name:user.full_name,email:user.email,
    role:user.role[0].toUpperCase()+user.role.slice(1).toLowerCase(),
    active:user.is_active,phone:user.phone,address:user.address||''
   })));
   // Store customer accounts separately so customer searches/profiles still work without polluting staff
   const customerUsers=users.filter(user=>String(user.role).toLowerCase()==='customer');
   if(customerUsers.length){
    A.set('customers',customerUsers.map(u=>({id:u.id,name:u.full_name,phone:u.phone,addr:u.address||''})));
   }
   // Clean up any stale customer keys from payroll rows
   const p=A.get('pay');
   if(p&&p.rows){
    const validEmails=new Set(staffUsers.map(u=>u.email.toLowerCase()));
    let cleaned=false;
    for(const email of Object.keys(p.rows)){
     if(!validEmails.has(email.toLowerCase())){
      delete p.rows[email];
      cleaned=true;
     }
    }
    if(cleaned)A.set('pay',p);
   }
  }else if(showFailure){
   toast(usersResult.reason?.message||'Unable to load admin users.');
  }
  if(page==='overview'||page==='orders')render();
 }catch(error){if(showFailure)toast(error.message)}
 finally{refreshingAdminOrders=false}
}

const ICONS={
 dashboard:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
 pos:'<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M6 9h.01M18 15h.01"/>',
 truck:'<path d="M1 6h13v10H1zM14 10h4l3 3v3h-7"/><circle cx="6" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
 box:'<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9"/>',
 card:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/>',
 users:'<circle cx="9" cy="8" r="3.5"/><path d="M2 20c0-3.5 3-6 7-6s7 2.5 7 6M17 4.5a3.5 3.5 0 0 1 0 7M22 20c0-2.6-1.6-4.6-4-5.5"/>',
 profile:'<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
 logout:'<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
 check:'<path d="M5 12l5 5 9-10"/>',bell:'<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 0 0 4 0"/>',
 flask:'<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M8 15h8"/>',
 trend:'<path d="M3 17l6-6 4 4 8-8M15 7h6v6"/>',pct:'<path d="M5 19L19 5"/><circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="17" r="2.5"/>',
 mail:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',phone:'<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
 pin:'<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
 plus:'<path d="M12 5v14M5 12h14"/>',alert:'<path d="M12 3l10 18H2zM12 10v5M12 18h.01"/>',drop:'<path d="M12 2.7l5.7 5.7a8 8 0 1 1-11.4 0z"/>'};
const ico=n=>`<svg class="ico" viewBox="0 0 24 24">${ICONS[n]}</svg>`;
const NAV=[['overview','Overview','dashboard'],['pos','Walk-in POS','pos'],['orders','Orders & Delivery','truck'],['inventory','Inventory','box'],['expenses','Expenses & Payroll','card'],['users','User Management','users'],['profile','My Profile','profile']];
const TITLES=Object.fromEntries(NAV.map(n=>[n[0],n[1]]));
let page='overview';
let stationOpen=null;

function paintStationButton(){
 const button=$('stBtn');
 if(!button)return;
 button.classList.toggle('closed',stationOpen===false);
 button.disabled=stationOpen===null;
 button.innerHTML=`<i></i>Station ${stationOpen===null?'Checking…':stationOpen?'Open':'Closed'}`;
}

function shell(){
 const u=A.get('user'),open=stationOpen===true,av=renderAvatarHtml(u.name, u.photo || u.photo_url);
 $('aSidebar').innerHTML=`<a class="logo" href="#overview"><img src="logo.png" alt="Mangao's Water Refilling Station"></a>
 <nav class="nav">${NAV.map(n=>`<a href="#${n[0]}" class="${n[0]===page?'active':''}">${ico(n[2])}<span>${n[1]}</span></a>`).join('')}</nav>
 <div class="side-user"><div class="av">${av}</div><div><b>${E(u.name)}</b>Station Administrator</div><a href="auth.html#login" data-logout title="Log out" aria-label="Log out">${ico('logout')}</a></div>`;
 $('aTopbar').innerHTML=`<div><h1 id="aTopbarTitle">${TITLES[page]}</h1><p id="aTopbarSub">Monitor and manage station operations.</p></div><div class="right"><button class="station ${open?'':'closed'}" id="stBtn" title="Click to open or close the station" ${stationOpen===null?'disabled':''}><i></i>Station ${stationOpen===null?'Checking…':open?'Open':'Closed'}</button>${NotificationSystem.getBellHtml('admin')}<div class="av" id="aTopbarAvatar" style="border-radius:50%;background:var(--blue)">${av}</div></div>`;
 NotificationSystem.bind('admin');
 $('stBtn').onclick=toggleStationStatus;
}
async function refreshAdminStationStatus(showFailure=false){
 try{
  const status=await mwrsRequest('/station/status');
  if(typeof status?.stationOpen!=='boolean')throw new Error('The server returned an invalid station status.');
  stationOpen=status.stationOpen;
  paintStationButton();
 }catch(error){if(showFailure)toast(error.message)}
}
async function toggleStationStatus(){
 if(stationOpen===null)return;
 const button=$('stBtn');
 if(button)button.disabled=true;
 try{
  const status=await mwrsRequest('/admin/station/status',{method:'PUT',body:{stationOpen:!stationOpen}});
  if(typeof status?.stationOpen!=='boolean')throw new Error('The server returned an invalid station status.');
  stationOpen=status.stationOpen;
  paintStationButton();
  toast(stationOpen?'Station is now open':'Station is now closed');
 }catch(error){
  toast(error.message);
  paintStationButton();
 }
}
function ask(title,fields,ok,cb){
 const d=$('aDlg');
 d.innerHTML=`<form method="dialog"><h3>${title}</h3>${fields.map(f=>`<div class="field"><label for="f_${f.id}">${f.label}</label>${f.options?`<select id="f_${f.id}">${f.options.map(o=>`<option ${o===f.value?'selected':''}>${o}</option>`).join('')}</select>`:`<input id="f_${f.id}" type="${f.type||'text'}" value="${E(f.value??'')}" placeholder="${E(f.ph||'')}">`}</div>`).join('')}<div class="row"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" id="dok">${ok}</button></div></form>`;
 $('dok').onclick=ev=>{ev.preventDefault();const v={};fields.forEach(f=>v[f.id]=$('f_'+f.id).value.trim());if(cb(v)!==false)d.close()};
 d.showModal();
}
const pill=s=>`<span class="pill ${({Completed:'green',Preparing:'amber',Ready:'blue','Out for Delivery':'blue'})[s]||''}">${s}</span>`;
/* ---- finance ---- */
let livePayrollRows=[];
let adminPayrollLoaded=false;
let payrollCommissionInitialized=false;
let payrollWasherBonusInitialized=false;
function payRows(){
 if(!adminPayrollLoaded)return[];
 const p=A.get('pay');
 return livePayrollRows.filter(row=>row.is_active!==false&&['admin','rider','washer'].includes(String(row.role).toLowerCase())).map(row=>{
  const roleLower=String(row.role).toLowerCase();
  const isRider=roleLower==='rider';
  const isWasher=roleLower==='washer';
  const isAdmin=roleLower==='admin';
  const defaultWage=isAdmin?500:400;
  const stored=(p.rows&&p.rows[row.email])||{};
  const wage=stored.wage!==undefined?Number(stored.wage):Number(row.daily_wage??defaultWage);
  const attendanceDays=Number(row.attendance_days)||0;
  const daysWorked=stored.daysWorked!==undefined?Number(stored.daysWorked):Number(row.days_worked)||0;
  const gallons=isRider?Number(row.total_delivered_gallons)||0:isWasher?Number(row.total_refilled_gallons)||0:0;
  const rate=isRider?Number(p.rate??row.delivery_commission_rate??10):isWasher?Number(p.washerRate??row.washer_production_bonus_rate??2):0;
  const rawBreakdown=isWasher?(row.production_breakdown||[]):(row.daily_breakdown||[]);
  const dailyBreakdown=rawBreakdown.map(day=>({...day,commission:Number(day.gallons||0)*rate}));
  const r={...stored,deliv:isRider?Number(row.completed_deliveries)||0:isWasher?Number(row.completed_refills)||0:0,
   gallons,attendanceDays,rate,
   daysWorkedOverride:row.days_worked_override===null||row.days_worked_override===undefined?null:Number(row.days_worked_override),
   daily_wage:wage,daily_breakdown:dailyBreakdown};
  const s={id:row.staff_id,name:row.full_name,email:row.email,phone:row.phone||'',
   role:roleLower.charAt(0).toUpperCase()+roleLower.slice(1),active:true};
  const daysWorkedValue=daysWorked;
  const baseSalary=wage*daysWorkedValue;
  const com=isRider||isWasher?gallons*rate:0;
  const total=baseSalary+com;
  return{s,r,daysWorked:daysWorkedValue,wage,baseSalary,gallons,com,total};
 });
}
function fin(){
 const overview=A.get('overview')||{};
 const sales=Number(overview.revenue)||0;
 const exp=Number(overview.expenses)||0;
 const net=Number.isFinite(Number(overview.net_profit))?Number(overview.net_profit):sales-exp;
 return{sales,exp,net,roi:exp?net/exp*100:0,pct:sales?exp/sales*100:0};
}
const card=(ic,cls,l,v,s)=>`<div class="card stat"><div class="ic ${cls}">${ico(ic)}</div><div><small>${l}</small><b>${v}</b><span>${s}</span></div></div>`;
async function refreshAdminOperations(showFailure=false){
 if(refreshingAdminOperations){
  refreshAdminOperationsQueued=true;
  refreshAdminOperationsQueuedFailure=refreshAdminOperationsQueuedFailure||showFailure;
  return;
 }
 refreshingAdminOperations=true;
 try{
  const pRange=(A.get('pay')||{}).range||'7';
  const[overviewResult,inventoryResult,payrollResult,borrowedResult,returnRequestsResult,labTestsResult]=await Promise.allSettled([
   mwrsRequest('/admin/overview'),
   mwrsRequest('/admin/inventory'),
   mwrsRequest(`/admin/payroll?days=${encodeURIComponent(pRange)}`),
   mwrsRequest('/admin/borrowed-containers'),
   mwrsRequest('/staff/container-return-requests'),
   mwrsRequest('/admin/lab-tests')
  ]);
  if(overviewResult.status==='rejected')throw overviewResult.reason;
  const overview=overviewResult.value;
  A.set('overview',overview);
  if(overview.tank){const t=overview.tank;localStorage.setItem('mwrs_tank',JSON.stringify({produced:Number(t.total_produced_today),tankUsed:Number(t.tank_capacity)-Number(t.current_level),tankCapacity:Number(t.tank_capacity),currentLevel:Number(t.current_level),lowThresholdPct:Number(t.low_level_threshold_pct??15)}))}
  if(inventoryResult.status==='fulfilled'&&Array.isArray(inventoryResult.value)){
   A.set('inv',inventoryResult.value.map(item=>({id:item.item_code,name:item.item_name,qty:Number(item.quantity),min:Number(item.min_stock),max:Number(item.max_stock),databaseId:item.id})));
  }else if(showFailure){
   toast(inventoryResult.status==='rejected'?inventoryResult.reason.message:'The server returned an invalid inventory list.');
  }
  if(borrowedResult.status==='fulfilled'&&Array.isArray(borrowedResult.value)){
   A.set('borrow',borrowedResult.value.map(record=>({
    id:record.id,databaseId:record.id,customer:record.customer_name,phone:record.customer_phone||'',
    size:record.container_size,qty:Number(record.quantity),returned:Boolean(record.is_returned),
    returnedQuantity:Number(record.returned_quantity)||0,customerId:record.customer_id,
    date:record.date_borrowed,source:record.source||(record.order_id==null?'Walk-in':'Online Order'),serverRecord:true
   })));
  }else if(showFailure){
   toast(borrowedResult.status==='rejected'?borrowedResult.reason.message:'The server returned an invalid borrowed-container list.');
  }
  if(returnRequestsResult.status==='fulfilled'&&Array.isArray(returnRequestsResult.value)){
   A.set('containerReturns',returnRequestsResult.value);
  }else if(showFailure){
   toast(returnRequestsResult.status==='rejected'?returnRequestsResult.reason.message:'The server returned an invalid container-return request list.');
  }
  if(labTestsResult.status==='fulfilled'&&Array.isArray(labTestsResult.value)){
   const latest=labTestsResult.value[0];
   A.set('lab',latest?{
    last:latest.test_date,due:latest.next_due_date,result:latest.result,
    lab_reference:latest.lab_reference,notes:latest.notes,cost:Number(latest.cost)||0
   }:{last:null,due:null,result:null,lab_reference:null,notes:null,cost:0});
  }else if(showFailure){
   toast(labTestsResult.status==='rejected'?labTestsResult.reason.message:'The server returned an invalid laboratory-test list.');
  }
  if(payrollResult.status==='fulfilled'&&Array.isArray(payrollResult.value)){
   const payrollData=payrollResult.value;
   livePayrollRows=payrollData;
   adminPayrollLoaded=true;
   const p=A.get('pay');
   p.rows=p.rows||{};
   if(!payrollCommissionInitialized){
    const firstRider=payrollData.find(row=>String(row.role).toLowerCase()==='rider');
    if(firstRider)p.rate=Number(firstRider.delivery_commission_rate??10);
    payrollCommissionInitialized=true;
   }
   if(!payrollWasherBonusInitialized){
    const firstWasher=payrollData.find(row=>String(row.role).toLowerCase()==='washer');
    if(firstWasher)p.washerRate=Number(firstWasher.washer_production_bonus_rate??2);
    payrollWasherBonusInitialized=true;
   }
   payrollData.forEach(row=>{
    if(row.email&&row.is_active!==false&&['admin','rider','washer'].includes(String(row.role).toLowerCase())){
     const role=String(row.role).toLowerCase();
     p.rows[row.email]={
      wage:Number(row.daily_wage),
      deliv:Number(role==='washer'?row.completed_refills:row.completed_deliveries)||0,
      gallons:Number(role==='washer'?row.total_refilled_gallons:row.total_delivered_gallons)||0,
      com:Number(role==='washer'?row.accrued_production_bonus:row.accrued_commission)||0,
      daysWorked:Number(row.days_worked)||0,
      daysWorkedOverride:row.days_worked_override===null||row.days_worked_override===undefined?null:Number(row.days_worked_override),
      attendanceDays:Number(row.attendance_days)||0,
      daily_breakdown:role==='washer'?(row.production_breakdown||[]):(row.daily_breakdown||[])
     };
    }
   });
   A.set('pay',p);
  }else if(showFailure){
   toast(payrollResult.status==='rejected'?payrollResult.reason.message:'The server returned an invalid payroll list.');
  }
  if(page==='overview'||page==='inventory'||page==='expenses')render();
 }catch(error){if(showFailure)toast(error.message)}
 finally{
  refreshingAdminOperations=false;
  if(refreshAdminOperationsQueued){
   const showQueuedFailure=refreshAdminOperationsQueuedFailure;
   refreshAdminOperationsQueued=false;
   refreshAdminOperationsQueuedFailure=false;
   refreshAdminOperations(showQueuedFailure);
  }
 }
}
function labDlg(){
 const d=$('aDlg'),today=new Date().toISOString().slice(0,10);
 d.innerHTML=`<form id="labTestForm">
  <h3>Record monthly laboratory water test</h3>
  <p class="hint">Record the bacteriological test result and its laboratory reference.</p>
  <div class="field"><label for="labTestDate">Test date</label><input id="labTestDate" type="date" value="${today}" required></div>
  <div class="field"><label for="labTestResult">Result</label><select id="labTestResult"><option>Passed</option><option>Failed</option></select></div>
  <div class="field"><label for="labTestReference">Lab reference</label><input id="labTestReference" maxlength="200" placeholder="Reference number or laboratory"></div>
  <div class="field"><label for="labTestNotes">Notes</label><textarea id="labTestNotes" rows="3" maxlength="2000" placeholder="Optional observations"></textarea></div>
  <div class="field"><label for="labTestCost">Test cost (₱)</label><input id="labTestCost" type="number" min="0" step="0.01" value="0"></div>
  <div class="row"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" id="saveLabTest">Record lab test</button></div>
 </form>`;
 d.showModal();
 $('labTestForm').addEventListener('submit',async event=>{
  event.preventDefault();
  const button=$('saveLabTest');
  button.disabled=true;
  try{
   await mwrsRequest('/admin/lab-tests',{method:'POST',body:{
    test_date:$('labTestDate').value,result:$('labTestResult').value,
    lab_reference:$('labTestReference').value.trim(),notes:$('labTestNotes').value.trim(),
    cost:Number($('labTestCost').value)
   }});
   d.close();
   toast('Laboratory test recorded.');
   await refreshAdminOperations(true);
  }catch(error){toast(error.message)}
  finally{button.disabled=false}
 });
}

/* ---- pages ---- */
function pOverview(){
 const f=fin(),o=A.get('orders'),lab=A.get('lab'),t=tank();
 const overview=A.get('overview')||{},salesSummary=overview.sales_summary||{};
 const dailySales=salesSummary.daily||{},weeklySales=salesSummary.weekly||{};
 const recentOrders=o.slice().sort((a,b)=>new Date(b.date)-new Date(a.date)).slice(0,8);
 const tankCapacity=Number(t.tankCapacity||CAP),currentLevel=Math.min(tankCapacity,Math.max(0,Number(t.currentLevel??tankCapacity-Number(t.tankUsed||0)))),tankLevel=+currentLevel.toFixed(1),pr=Math.min(100,Math.round(currentLevel/tankCapacity*100)),tankThreshold=Number(t.lowThresholdPct??15);
 const lowWater=currentLevel<=tankCapacity*tankThreshold/100,lowItems=A.get('inv').filter(item=>Number(item.qty)<=Number(item.min));
 const dueDate=lab.due?new Date(`${String(lab.due).slice(0,10)}T00:00:00`):null;
 const today=new Date();today.setHours(0,0,0,0);
 const daysToTest=dueDate?Math.ceil((dueDate-today)/864e5):null;
 const labStatus=lab.result==='Failed'?'Failed':!lab.last||daysToTest<0?'Past due':daysToTest<=7?'Due soon':'Passed / Up to date';
 const labStatusClass=labStatus==='Passed / Up to date'?'green':labStatus==='Due soon'?'amber':'red';
 const alertMarkup=lowWater||lowItems.length?`<section class="card banner" role="alert" style="border-color:#e7b0a7;background:#fff5f2;margin-bottom:16px"><div class="ic" style="color:#b33b2e">${ico('alert')}</div><div class="grow"><h3 style="color:#a63228">Station inventory alert</h3><p class="hint">${[lowWater?`Water tank is low (${currentLevel.toFixed(1)} / ${tankCapacity} gallons; threshold ${tankThreshold}%)`:null,...lowItems.map(item=>`${E(item.name)} is low (${item.qty} remaining)`)].filter(Boolean).join(' · ')}</p></div><a class="btn" href="#inventory">Review inventory</a></section>`:'';
 const chartRows=Array.isArray(overview.sales_chart)?overview.sales_chart:[];
 const chartSales=chartRows.map(row=>Number(row.sales)||0),chartExpenses=chartRows.map(row=>Number(row.expenses)||0);
 const max=Math.max(15000,Math.ceil(Math.max(0,...chartSales,...chartExpenses)/5000)*5000),ticks=[];for(let v=max;v>=0;v-=5000)ticks.push(v);
 const salesLabel=metrics=>`${Number(metrics.order_count)||0} orders · ${Number(metrics.gallon_count)||0} gallons/items`;
 $('aView').innerHTML=`${alertMarkup}<section class="stats">${card('trend','green','Daily sales',peso(dailySales.revenue||0),salesLabel(dailySales))}${card('trend','blue','Weekly sales',peso(weeklySales.revenue||0),'Mon–Sun · '+salesLabel(weeklySales))}${card('trend','green','Gross sales',peso(f.sales),'This month')}${card('card','amber','Total expenses',peso(f.exp),f.pct.toFixed(1)+'% of sales')}${card('pos','','Net profit',peso(f.net),'Sales minus expenses')}${card('pct','purple','ROI',f.roi.toFixed(1)+'%','Return on expenses')}</section>
 <div class="g2"><section class="card"><div class="card-head"><div><h3>Sales performance</h3><p class="hint">Gross sales and expenses · Current week (Mon–Sun)</p></div><select class="sel" aria-label="Period"><option>This week</option></select></div>
  <div class="chart"><div class="yax">${ticks.map(v=>`<span>${v?'₱'+(v/1000).toFixed(v%1000?1:0)+'k':'₱0'}</span>`).join('')}</div><div class="plot">${chartRows.map((row,i)=>{const dayKey=String(row.date instanceof Date?row.date.toISOString():row.date||'').slice(0,10),date=new Date(`${dayKey}T12:00:00`),label=Number.isFinite(date.getTime())?date.toLocaleDateString('en-US',{weekday:'short'}):'';return `<div class="day"><div class="bp"><i class="b2" style="height:${chartExpenses[i]/max*100}%"></i><i class="b1" style="height:${chartSales[i]/max*100}%"></i></div><small>${label}</small></div>`}).join('')}</div></div>
  <div class="legend"><span><i style="background:#2b8fb8"></i>Gross sales</span><span><i style="background:#c5dde9"></i>Expenses</span></div></section>
 <section class="card"><h3>Daily refill progress</h3><p class="hint">Today's 60-gallon tank target</p><div class="ring" style="--p:${pr}%"><div><span><b>${tankLevel}<small>/${tankCapacity}</small></b>gallons</span></div></div>
  <div class="bar h"><i style="width:${pr}%"></i></div><div class="between"><span>${tankLevel} / ${tankCapacity} gallons</span><span>${pr}%</span></div>
  <div class="remind">${ico('bell')}<div><b>Refill reminder active</b>Alert washer at 50 gallons</div></div></section></div>
 <section class="card banner"><div class="ic">${ico('flask')}</div><div class="grow"><h3>Monthly laboratory water test</h3><p class="hint" style="margin:2px 0 8px">Complete bacteriological water-quality testing once every month.</p>
  <div class="pair"><div><small>LAST TESTED</small><b>${lab.last?day(lab.last):'Not recorded'}</b></div><div><small>NEXT TEST DUE</small><b>${lab.due?day(lab.due):'Not scheduled'}</b></div></div>
  <p class="hint lab-test-details">${lab.result?`Result: <b>${E(lab.result)}</b>`:''}${lab.lab_reference?` · Reference: ${E(lab.lab_reference)}`:''}${lab.notes?`<br>${E(lab.notes)}`:''}</p></div>
  <span class="pill ${labStatusClass}">${labStatus}</span><button class="btn primary" data-act="lab">${ico('check')} Record lab test</button></section>
 <section class="card" id="overviewRatingsPanel"><div class="card-head"><div><h3>Customer Ratings &amp; Reviews</h3><p class="hint">Recent feedback from customers.</p></div></div><div class="empty">Loading reviews…</div></section>
 <section class="card"><div class="card-head"><div><h3>Recent orders</h3><p class="hint">Latest sales and delivery activity.</p></div><a class="link" href="#orders">View all orders</a></div>
  <div class="tblwrap"><table class="tbl"><thead><tr><th>Order</th><th>Customer</th><th>Items</th><th>Amount</th><th>Rider</th><th>Status</th></tr></thead>
  <tbody>${recentOrders.map(x=>`<tr><td><b>#${E(x.id)}</b></td><td>${E(x.customer)}</td><td>${itemsTxt(x)}<br>${containerModeBadge(x)}</td><td>${peso(x.amount)}</td><td>${x.rider?E(x.rider):x.ful==='Home delivery'?'Unassigned':'—'}</td><td>${pill(x.status)}</td></tr>`).join('')||'<tr><td colspan="6" class="empty">No live orders found.</td></tr>'}</tbody></table></div></section>`;
 loadAdminRatings();
}

let adminOrderFilter = 'all';
let adminHistoryPreset = 'all';
let adminHistoryCustomDate = '';
let adminRatingsCache = null;
let adminRatingsFetchedAt = 0;
let adminRatingsLoadPromise = null;

function filterAdminOrders(orders, filter){
 if(filter==='processing') return orders.filter(x=>x.status==='Pending'||x.status==='Preparing');
 if(filter==='ready') return orders.filter(x=>x.status==='Ready');
 if(filter==='out') return orders.filter(x=>x.status==='Out for Delivery');
 if(filter==='completed') return orders.filter(x=>(x.status==='Delivered'||x.status==='Completed')&&matchesHistoryDate(x.date,adminHistoryPreset,adminHistoryCustomDate));
 return orders.filter(x=>x.status!=='Delivered'&&x.status!=='Completed');
}

function renderAdminHistoryHeader(filteredList){
 const runs=filteredList.length;
 const gallons=filteredList.reduce((s,x)=>s+(Number(x.qty)||1),0);
 const revenue=filteredList.reduce((s,x)=>s+(Number(x.amount)||0),0);
 return `
  <div class="history-filter-bar" id="adminHistoryFilterBar">
   <div class="history-presets">
    <span style="font-size:12px;font-weight:600;color:#64748b;margin-right:4px">Date Filter:</span>
    <button type="button" class="history-preset-btn ${adminHistoryPreset==='all'&&!adminHistoryCustomDate?'active':''}" data-apreset="all">All</button>
    <button type="button" class="history-preset-btn ${adminHistoryPreset==='today'&&!adminHistoryCustomDate?'active':''}" data-apreset="today">Today</button>
    <button type="button" class="history-preset-btn ${adminHistoryPreset==='yesterday'&&!adminHistoryCustomDate?'active':''}" data-apreset="yesterday">Yesterday</button>
    <button type="button" class="history-preset-btn ${adminHistoryPreset==='week'&&!adminHistoryCustomDate?'active':''}" data-apreset="week">This Week</button>
   </div>
   <div class="history-custom-date">
    <label for="adminHistoryDateInput">Specific date:</label>
    <input type="date" id="adminHistoryDateInput" value="${adminHistoryCustomDate||''}">
   </div>
  </div>
  <div class="history-summary-bar">
   <div class="history-summary-card">
    <small>Total Gallons Sold</small>
    <b>${gallons} gal</b>
   </div>
   <div class="history-summary-card">
    <small>Completed Orders</small>
    <b>${runs} order${runs===1?'':'s'}</b>
   </div>
   <div class="history-summary-card">
    <small>Total Revenue</small>
    <b style="color:#0f766e">${peso(revenue)}</b>
   </div>
  </div>`;
}

function renderAdminOrderRows(orders, filter, riders){
 if(!orders.length){
  const msgs = {
   all: { title: "No active orders", desc: "No active sales or delivery orders are currently in progress." },
   processing: { title: "No orders in processing", desc: "No orders are currently being washed or refilled." },
   ready: { title: "No orders ready", desc: "No orders are currently cleaned, refilled, and waiting for pickup or dispatch." },
   out: { title: "No orders out for delivery", desc: "No orders are currently dispatched or in transit with a rider." },
   completed: { title: "No completed orders found", desc: "No completed and delivered orders match the selected date filter." }
  };
  const m = msgs[filter] || msgs.all;
  return `<tr><td colspan="9" style="padding:0">
   <div class="filter-empty-state">
    <div class="empty-icon">${ico('box')}</div>
    <h4>${m.title}</h4>
    <p>${m.desc}</p>
   </div>
  </td></tr>`;
 }
 return orders.map(x=>{
  const del=x.ful==='Home delivery',sts=['Pending','Preparing','Ready','Out for Delivery','Delivered'];
  return `<tr><td><button type="button" class="link" data-order-details="${E(x.dbId||x.id)}" aria-label="View order details for ${E(x.id)}">#${E(x.id)}</button><small>${day(x.date)}</small>${damageReportActions(x)}</td><td>${E(x.customer)}</td><td><span class="pill nodot ${x.type==='Online'?'blue':'green'}">${x.type}</span><small>${x.type==='Online'?'Customer portal':'Walk-in POS'}</small></td><td>${itemsTxt(x)}<br>${containerModeBadge(x)}</td><td>${x.ful}</td><td>${del?E(x.address):'Pickup at station'}</td>
  <td><b>${peso(x.amount)}</b><small style="display:block;font-size:10px;color:${x.paid ? '#059669' : '#b45309'}">${x.paid ? `✓ Paid (${E(x.payment_method || 'Online')})` : `COD (Unpaid)`}</small></td>
  <td>${del?`<select class="sel" data-assign="${x.dbId||''}" aria-label="Rider for ${x.id}"><option value="">Unassigned</option>${riders.map(r=>`<option value="${r.id}" ${r.id==x.riderId?'selected':''}>${E(r.name)}</option>`).join('')}</select>`:'Not required'}</td>
  <td><select class="sel" data-status="${x.dbId||''}" aria-label="Status for ${x.id}">${sts.map(s=>`<option ${s===x.status?'selected':''}>${s}</option>`).join('')}</select></td></tr>`;
 }).join('');
}

function openAdminOrderDetails(order){
 const d=$('aDlg');
 d.innerHTML=`<h3>Order #${E(order.id)}</h3>
  <div style="display:grid;gap:12px;font-size:12px">
   <div><b style="display:block;color:var(--muted)">Customer</b>${E(order.customer)}</div>
   <div><b style="display:block;color:var(--muted)">Items</b>${itemsTxt(order)}</div>
   <div><b style="display:block;color:var(--muted)">Container</b>${containerModeBadge(order)}</div>
   <div><b style="display:block;color:var(--muted)">Fulfillment</b>${E(order.ful||'Pickup')}</div>
   <div><b style="display:block;color:var(--muted)">Address / pickup</b>${order.ful==='Home delivery'?E(order.address):'Pickup at station'}</div>
   <div><b style="display:block;color:var(--muted)">Amount</b>${peso(order.amount)}</div>
   <div><b style="display:block;color:var(--muted)">Status</b>${pill(order.status)}</div>
   ${order.damageReport?`<div><b style="display:block;color:#a52c1d">Damaged Gallon</b>${E(order.damageReport.customerName||order.customer)} · ${E(order.damageReport.containerType||order.containerType)} · ${Number(order.damageReport.quantity)||1} affected · ${E(order.damageReport.reason)}<small style="display:block">${E(order.damageReport.notes||'No additional notes')} · Reported by ${E(order.damageReport.reportedBy||'Unknown')} (${E(order.damageReport.reporterRole||'Unknown')})</small></div>`:''}
  </div>
  <div class="row"><button type="button" class="btn primary" data-close>Close</button></div>`;
 d.showModal();
}

function bindAdminHistoryControls(currentOrders, riders){
 const bar=$('adminHistoryFilterBar');if(!bar)return;
 bar.querySelectorAll('[data-apreset]').forEach(btn=>{
  btn.onclick=()=>{
   adminHistoryPreset=btn.dataset.apreset;
   adminHistoryCustomDate='';
   updateAdminOrdersView(currentOrders, riders);
  };
 });
 const dateInp=$('adminHistoryDateInput');
 if(dateInp){
  dateInp.onchange=()=>{
   adminHistoryCustomDate=dateInp.value;
   adminHistoryPreset='';
   updateAdminOrdersView(currentOrders, riders);
  };
 }
}

function updateAdminOrdersView(currentOrders, riders){
 const nextFiltered=filterAdminOrders(currentOrders, adminOrderFilter);
 const container=$('adminHistoryHeaderContainer');
 if(container) container.innerHTML=adminOrderFilter==='completed'?renderAdminHistoryHeader(nextFiltered):'';
 $('adminOrdersTbody').innerHTML=renderAdminOrderRows(nextFiltered, adminOrderFilter, riders);
 bindAdminHistoryControls(currentOrders, riders);
}

function renderAdminDamageReportRows(reports){
 if(!reports.length)return '<tr><td colspan="8" class="empty">No damaged gallon reports have been filed.</td></tr>';
 return reports.map(report=>{
  const isReported=report.status==='Reported';
  return `<tr>
   <td><button type="button" class="link" data-view-damage="${E(report.orderId)}" data-damage-report="${escapeDamageHtml(JSON.stringify(report))}">#${E(report.orderCode||report.orderId)}</button></td>
   <td><b>${E(report.customerName)}</b></td>
   <td>${E(report.containerType)}<small>${Number(report.quantity)} affected</small></td>
   <td>${E(report.reason)}</td>
   <td>${E(report.notes||'—')}</td>
   <td>${E(report.reportedBy)}<small>${E(report.reporterRole)} · ${report.reportedAt?day(report.reportedAt):'—'}</small></td>
   <td><span class="pill ${report.status==='Reported'?'red':report.status==='Written Off'?'amber':'green'}">${E(report.status)}</span>${report.inventoryDeducted?'<small>Inventory deducted</small>':''}</td>
   <td>${isReported?`<label class="chk" style="font-size:10px"><input type="checkbox" data-damage-deduct="${E(report.id)}"> Deduct stock on write-off</label><div style="display:flex;gap:4px;margin-top:5px"><button type="button" class="btn sm" data-damage-report-status="${E(report.id)}" data-next-status="Resolved">Resolve</button><button type="button" class="btn sm" data-damage-report-status="${E(report.id)}" data-next-status="Written Off">Write Off</button></div>`:'—'}</td>
  </tr>`;
 }).join('');
}

async function refreshAdminDamageReports(showFailure=false){
 try{
  const reports=await mwrsRequest('/admin/damage-reports');
  if(!Array.isArray(reports))throw new Error('The server returned an invalid damage reports list.');
  adminDamageReports=reports;
  const rows=$('adminDamageReportsRows');
  if(rows)rows.innerHTML=renderAdminDamageReportRows(reports);
 }catch(error){if(showFailure)toast(error.message)}
}

function pOrders(){
 const o=A.get('orders').slice().sort((a,b)=>new Date(b.date)-new Date(a.date)),riders=A.get('staff').filter(s=>s.role==='Rider'&&s.active);
 const on=o.filter(x=>x.type==='Online').length;
 const activeCount=o.filter(x=>x.status!=='Delivered'&&x.status!=='Completed').length;
 const procCount=o.filter(x=>x.status==='Pending'||x.status==='Preparing').length;
 const readyCount=o.filter(x=>x.status==='Ready').length;
 const outCount=o.filter(x=>x.status==='Out for Delivery').length;
 const compCount=o.filter(x=>x.status==='Delivered'||x.status==='Completed').length;
 const filtered=filterAdminOrders(o, adminOrderFilter);
 const historyHeader=adminOrderFilter==='completed'?renderAdminHistoryHeader(filtered):'';

 $('aView').innerHTML=`<section class="card">
  <div class="card-head">
   <div><h3>Sales &amp; Delivery Management</h3><p class="hint">Filter active orders by workflow or review completed order history.</p></div>
   <span><span class="pill blue">${on} online</span> <span class="pill green">${o.length-on} walk-in</span></span>
  </div>
  <div class="filter-tabs" id="adminOrderFilterTabs">
   <button class="filter-tab ${adminOrderFilter==='all'?'active':''}" type="button" data-afilter="all">All Active <span class="tab-badge">${activeCount}</span></button>
   <button class="filter-tab ${adminOrderFilter==='processing'?'active':''}" type="button" data-afilter="processing">Processing <span class="tab-badge count-amber">${procCount}</span></button>
   <button class="filter-tab ${adminOrderFilter==='ready'?'active':''}" type="button" data-afilter="ready">Ready <span class="tab-badge count-blue">${readyCount}</span></button>
   <button class="filter-tab ${adminOrderFilter==='out'?'active':''}" type="button" data-afilter="out">Out for Delivery <span class="tab-badge count-amber">${outCount}</span></button>
   <button class="filter-tab ${adminOrderFilter==='completed'?'active':''}" type="button" data-afilter="completed">Completed History <span class="tab-badge count-green">${compCount}</span></button>
  </div>
  <div id="adminHistoryHeaderContainer">${historyHeader}</div>
  <div class="tblwrap"><table class="tbl" style="min-width:900px">
   <thead><tr><th>Order</th><th>Customer</th><th>Channel</th><th>Items</th><th>Fulfillment</th><th>Address / pickup</th><th>Amount</th><th>Rider</th><th>Status</th></tr></thead>
   <tbody id="adminOrdersTbody">${renderAdminOrderRows(filtered, adminOrderFilter, riders)}</tbody>
  </table></div>
 </section>
 <section class="card" id="ratingsPanel"><div class="card-head"><div><h3>Customer ratings &amp; reviews</h3><p class="hint">Reviews submitted for delivered orders.</p></div></div><div class="empty">Loading reviews…</div></section>`;

 document.querySelectorAll('#adminOrderFilterTabs .filter-tab').forEach(tab=>{
  tab.onclick=()=>{
   adminOrderFilter=tab.dataset.afilter;
   document.querySelectorAll('#adminOrderFilterTabs .filter-tab').forEach(t=>t.classList.toggle('active',t===tab));
   const currentOrders=A.get('orders').slice().sort((a,b)=>new Date(b.date)-new Date(a.date));
   updateAdminOrdersView(currentOrders, riders);
  };
 });

 bindAdminHistoryControls(o, riders);
 loadAdminRatings();
}

async function loadAdminRatings(){
 const panel=$('ratingsPanel'),overviewPanel=$('overviewRatingsPanel');
 if(!panel&&!overviewPanel)return;
 try{
  if(!adminRatingsCache||Date.now()-adminRatingsFetchedAt>30000){
   if(!adminRatingsLoadPromise){
    adminRatingsLoadPromise=mwrsRequest('/admin/ratings').then(reviews=>{
     if(!Array.isArray(reviews))throw new Error('The server returned an invalid reviews list.');
     adminRatingsCache=reviews;
     adminRatingsFetchedAt=Date.now();
     return reviews;
    }).finally(()=>{adminRatingsLoadPromise=null});
   }
   await adminRatingsLoadPromise;
  }
  const reviews=adminRatingsCache||[];
  const average=reviews.length?reviews.reduce((sum,review)=>sum+(Number(review.rating)||0),0)/reviews.length:0;
  const overviewStars='★'.repeat(Math.max(0,Math.min(5,Math.round(average))))+'☆'.repeat(5-Math.max(0,Math.min(5,Math.round(average))));
  if(overviewPanel){
   overviewPanel.innerHTML=`<div class="card-head"><div><h3>Customer Ratings &amp; Reviews</h3><p class="hint">Recent feedback from customers.</p></div><a class="link" href="#orders">View all reviews</a></div>
    <div class="admin-review-summary"><b>${average.toFixed(1)}</b><span class="admin-review-stars" aria-label="${average.toFixed(1)} out of 5 stars">${overviewStars}</span><small>${reviews.length} review${reviews.length===1?'':'s'}</small></div>
    <div class="admin-review-list">${reviews.slice(0,5).map(review=>`<article class="admin-review-item">
     <div class="admin-review-heading"><b>${E(review.customer_name||'Customer')}</b><span>#${E(review.order_code||review.order_id||'—')}</span><time>${day(review.created_at)}</time></div>
     <div class="admin-review-stars" aria-label="${Number(review.rating)||0} out of 5 stars">${'★'.repeat(Math.max(0,Math.min(5,Number(review.rating)||0)))}${'☆'.repeat(5-Math.max(0,Math.min(5,Number(review.rating)||0)))}</div>
     <p>${E(review.comment||'No comment provided.')}</p>
    </article>`).join('')||'<p class="empty">No reviews submitted yet.</p>'}</div>`;
  }
  if(panel){
   panel.innerHTML=`<div class="card-head"><div><h3>Customer ratings &amp; reviews</h3><p class="hint">Reviews submitted for delivered orders.</p></div><span class="pill blue">${reviews.length} reviews · ${average.toFixed(1)} ★ average</span></div>
    <div class="tblwrap"><table class="tbl"><tr><th>Customer</th><th>Order</th><th>Rating</th><th>Comment</th><th>Submitted</th></tr>
    ${reviews.map(review=>`<tr><td><b>${E(review.customer_name)}</b></td><td>${E(review.order_code||review.order_id)}</td><td><b>${Number(review.rating)} / 5 ★</b></td><td>${E(review.comment||'No comment')}</td><td>${day(review.created_at)}</td></tr>`).join('')||'<tr><td colspan="5" class="empty">No reviews submitted yet.</td></tr>'}</table></div>`;
  }
 }catch(error){
  if(overviewPanel)overviewPanel.innerHTML=`<div class="card-head"><h3>Customer Ratings &amp; Reviews</h3></div><p class="empty">${E(error.message)}</p>`;
  if(panel)panel.innerHTML=`<div class="card-head"><h3>Customer ratings &amp; reviews</h3></div><p class="empty">${E(error.message)}</p>`;
 }
}

let pos={qty:1};
function pPos(){
 const logs=A.get('borrow').slice().sort((a,b)=>new Date(b.date)-new Date(a.date)).slice(0,5),walk=A.get('orders').filter(o=>o.type==='Walk-in').sort((a,b)=>String(b.id??'').localeCompare(String(a.id??''))).slice(0,4);
 pos.qty=1;
 $('aView').innerHTML=`<div class="pos-grid"><section class="card"><div class="card-head"><div><h3>New walk-in sale</h3><p class="hint">Record payment, container handling, and optional home delivery.</p></div><span class="pill green">POS active</span></div>
  <div class="tiles">${ITEMS.map((i,n)=>`<label class="tile"><input type="radio" name="pitem" value="${i.id}" ${n?'':'checked'}><span class="thumb">${PIC[i.id]}</span><b>${i.name}</b><small>₱${i.pick} pickup · +₱5 delivery</small></label>`).join('')}</div>
  <div class="qty-row"><span>Quantity</span><div class="qty"><button type="button" id="minus" aria-label="Decrease">−</button><span id="qty">1</span><button type="button" id="plus" aria-label="Increase">+</button></div></div>
  <div class="opts">${[['borrow','Borrow Container',"Log a borrowed station container under the customer's record."],['own','Own Container',"Refill the customer's personal gallon."]].map((c,n)=>`<label class="opt"><input type="radio" name="pcont" value="${c[0]}" ${n?'':'checked'}><span class="dot"></span><span><b>${c[1]}</b><small>${c[2]}</small></span></label>`).join('')}</div>
  <div class="subbox"><h3 style="font-size:13px">Customer profile</h3><p class="hint" style="margin-bottom:10px">Search an existing customer to retrieve their saved details.</p><div class="field"><label for="psearch">Search by name, phone, or address</label><div class="iw">${IC_SEARCH}<input id="psearch" placeholder="Search customer records" autocomplete="off"></div></div><div id="presults"></div></div>
  <div class="form-grid"><div class="field"><label for="pname">Customer name</label><div class="iw">${IC_USER}<input id="pname" minlength="2" placeholder="Walk-in customer name"></div></div><div class="field"><label for="pphone">Contact number</label><div class="iw">${IC_PHONE}<input id="pphone" type="tel" inputmode="numeric" maxlength="11" pattern="[0-9]{11}" placeholder="09XXXXXXXXX"></div></div></div>
  <div class="opts" style="margin-top:14px"><label class="opt pos-fulfillment-option"><input id="pFulPickup" type="radio" name="pful" value="pickup" checked><span class="dot"></span><span><b>Store pickup (Free)</b><small>Customer receives the order at the station.</small></span></label>
  <label class="opt pos-fulfillment-option"><input id="pFulDelivery" type="radio" name="pful" value="delivery"><span class="dot"></span><span><b>Paid in store, deliver to home (+₱5 fee)</b><small>Queue this paid walk-in order for home delivery.</small></span></label></div>
  <div class="field" id="addrBox" style="margin-top:12px;display:none"><label for="paddr">Delivery address</label><input id="paddr" placeholder="House no., street, barangay" disabled></div></section>
  <aside class="card sum"><h3>Sale summary</h3><div class="ln" style="margin-top:14px"><span id="sI"></span><b id="sP"></b></div><div class="ln"><span>Customer</span><b id="sC">New</b></div><div class="ln"><span>Container option</span><b id="sO"></b></div><div class="ln"><span>Container log</span><b id="sL"></b></div><div class="ln"><span>Fulfillment</span><b id="sF"></b></div><div class="ln"><span>Payment</span><b>Paid in store</b></div>
  <div class="ln tot"><span>Total</span><b id="sT"></b></div><button class="btn primary block" id="recBtn">Record paid sale</button><p class="hint note-i">${IC_INFO}<span>This transaction will be saved in the container log.</span></p></aside></div>
 <div class="g2e"><section class="card"><h3>Suki Borrow Logs &amp; Returns</h3><p class="hint">Log borrowed station containers and their returns.</p><div class="form-grid" style="grid-template-columns:1fr 1fr">
  <div class="field"><label for="bkind">Action</label><select id="bkind"><option>Borrow</option><option>Return</option></select></div><div class="field"><label for="bname">Customer name</label><input id="bname" minlength="2"></div>
  <div class="field"><label for="bphone">Contact number</label><input id="bphone" type="tel" inputmode="numeric" maxlength="11" pattern="[0-9]{11}"></div><div class="field"><label for="bsize">Size</label><select id="bsize"><option>Slim</option><option>Round</option></select></div>
  <div class="field"><label for="bqty">Quantity</label><input id="bqty" type="number" min="1" value="1"></div></div><button class="btn primary block" id="logBtn" style="margin-top:14px">Log container borrow</button>
  <div class="mini-list" style="margin-top:14px">${logs.map(l=>`<div><span>${l.returned?'Returned':'Borrow'} · ${E(l.customer)}</span><b>${l.qty} × ${l.size}</b></div>`).join('')}</div></section>
 <section class="card"><h3>Recent walk-in sales</h3><p class="hint">Latest sales recorded at the station.</p><div class="mini-list">${walk.map(o=>`<div><span><b>ORD-${o.id.split('-')[1]} · ${E(o.customer==='Walk-in'?'Walk-in customer':o.customer)}</b><small>${itemsTxt(o)} · ${daytime(o.date)}</small></span><span>${pill(o.status)} <b>${peso(o.amount)}</b></span></div>`).join('')}</div></section></div>`;
 bindCustomerNameInput($('pname'));
 bindCustomerPhoneInput($('pphone'));
 bindCustomerNameInput($('bname'));
 bindCustomerPhoneInput($('bphone'));
 posSum();
}
const val=n=>document.querySelector(`[name=${n}]:checked`).value;
function posSum(){
 const fulfillmentInput=document.querySelector('input[name="pful"]:checked');
 const fulfillment=fulfillmentInput?fulfillmentInput.value:'pickup';
 const del=fulfillment==='delivery';
 const it=item(val('pitem')),c=val('pcont'),q=pos.qty;
 const refillFee = it.pick * q;
 const deliveryFee = del ? 5 : 0;
 const total = refillFee + deliveryFee;
 const nm=$('pname').value.trim();
 document.querySelectorAll('.pos-fulfillment-option').forEach(option=>{
  const input=option.querySelector('input[name="pful"]');
  option.classList.toggle('is-selected',Boolean(input&&input.checked));
 });
 $('qty').textContent=q;
 $('sI').textContent=it.name+' × '+q;
 $('sP').innerHTML='Refill: '+peso(refillFee)+(del?'<br><small style="color:var(--muted)">+ Delivery fee: '+peso(deliveryFee)+'</small>':'<br><small style="color:var(--muted)">Store pickup: Free ('+peso(it.pick)+'/gal)</small>');
 $('sC').textContent=nm||'New';
 $('sO').textContent=c==='borrow'?'Borrow Container':'Own Container';
 $('sL').textContent=c==='borrow'?q+' container'+(q>1?'s':''):'None';
 $('sF').textContent=del?'Home delivery':'Store pickup (Free)';
 $('sT').textContent=peso(total);
 $('addrBox').style.display=del?'':'none';
 $('paddr').disabled=!del;
 return {it,del,fulfillment,c,q,total};
}
async function recordSale(){
 const{it,c,q,total}=posSum(),nm=$('pname').value.trim(),ph=$('pphone').value.trim(),ad=$('paddr').value.trim();
 if(!isValidCustomerName(nm))return toast('Customer name must contain letters only and no special characters.');
 if(!isValidCustomerPhone(ph))return toast('Mobile number must be exactly 11 digits (e.g., 09XXXXXXXXX).');
 const fulfillmentInput=document.querySelector('input[name="pful"]:checked');
 const fulfillment=fulfillmentInput?fulfillmentInput.value:null;
 const del=fulfillment==='delivery';
 if(fulfillment!=='pickup'&&!del)return toast('Select a fulfillment method');
 if(c==='borrow'&&!nm)return toast('Enter the customer name to log the borrowed container');
 if(del&&!ad)return toast('Add a delivery address for home delivery');
 const button=$('recBtn');
 button.disabled=true;
 try{
 const sale=await mwrsRequest('/admin/pos/sale',{method:'POST',body:{
  customer_name:nm,customer_phone:ph,product_id:ITEMS.findIndex(item=>item.id===it.id)+1,
  quantity:q,containerMode:c,
   fulfillment,deliveryMethod:del?'Delivery':'Pickup',deliveryFee:del?5:0,address:del?ad:null,
   fulfillment_type:del?'Home delivery':'Store pickup',delivery_address:del?ad:null
 }});
 if(Array.isArray(sale.inventory)){
  A.set('inv',sale.inventory.map(item=>({id:item.item_code,name:item.item_name,qty:Number(item.quantity),min:Number(item.min_stock),max:Number(item.max_stock),databaseId:item.id})));
 }
 await Promise.all([refreshAdminOrders(true),refreshAdminOperations(true)]);
 toast('Sale recorded · '+peso(total));pPos();
 }catch(error){toast(error.message)}
 finally{const currentButton=$('recBtn');if(currentButton)currentButton.disabled=false;else button.disabled=false}
}
async function logContainer(){
 const k=$('bkind').value,nm=$('bname').value.trim(),sz=$('bsize').value,q=Math.max(1,+$('bqty').value||1);
 if(!isValidCustomerName(nm))return toast('Customer name must contain letters only and no special characters.');
 if(!isValidCustomerPhone($('bphone').value.trim()))return toast('Mobile number must be exactly 11 digits (e.g., 09XXXXXXXXX).');
 const button=$('logBtn'),b=A.get('borrow');
 button.disabled=true;
 try{
  if(k==='Borrow'){
   await mwrsRequest('/admin/borrowed-containers',{method:'POST',body:{
    customer_name:nm,customer_phone:$('bphone').value.trim(),container_size:sz,quantity:q
   }});
   await refreshAdminOperations(true);
   toast('Borrow logged');
   pPos();
   return;
  }
  const matching=b.filter(record=>!record.returned&&record.customer.toLowerCase()===nm.toLowerCase()&&record.size===sz)
   .sort((left,right)=>new Date(left.date)-new Date(right.date))[0];
  if(!matching)return toast('No open borrow found for that customer and size');
  if(matching.serverRecord){
   await mwrsRequest(`/staff/borrowed-containers/${matching.databaseId}/return`,{method:'PATCH'});
   await refreshAdminOperations(true);
  }else{
   const inv=A.get('inv'),stock=inv.find(x=>x.id===sz);
   matching.returned=true;
   if(stock)stock.qty+=matching.qty;
   A.set('borrow',b);A.set('inv',inv);
  }
  toast('Return logged');pPos();
 }catch(error){toast(error.message)}
 finally{const currentButton=$('logBtn');if(currentButton)currentButton.disabled=false;else button.disabled=false}
}

function pInventory(){
 const inv=A.get('inv'),b=A.get('borrow'),requests=A.get('containerReturns'),show=$('shr')?$('shr').checked:false,low=inv.filter(x=>x.qty<=x.min).length,out=b.filter(x=>!x.returned).reduce((a,x)=>a+Math.max(0,Number(x.qty)-Number(x.returnedQuantity||0)),0);
 $('aView').innerHTML=` <section class="stats three">${card('box','','Inventory items',inv.reduce((a,x)=>a+x.qty,0).toLocaleString(),'Across '+inv.length+' categories')}${card('drop','amber','Borrowed gallons',out,'Online orders and walk-in logs')}${card('bell','red','Low stock items',low,'Needs attention')}</section>
 <section class="card"><div class="card-head"><div><h3>Damaged Gallon Reports</h3><p class="hint">Review order-linked damage and resolve it or write off affected station stock.</p></div></div>
 <div class="tblwrap"><table class="tbl"><thead><tr><th>Order</th><th>Customer</th><th>Container / Quantity</th><th>Reason</th><th>Notes</th><th>Reported by</th><th>Status</th><th>Action</th></tr></thead><tbody id="adminDamageReportsRows"><tr><td colspan="8" class="empty">Loading damage reports…</td></tr></tbody></table></div></section>
 <section class="card"><div class="card-head"><div><h3>Stock levels</h3><p class="hint">Caps, seals, covers, gallons, and refill bottles.</p></div><span style="display:flex;gap:8px"><button class="btn" data-act="tankThreshold">Tank alert threshold</button><button class="btn" data-act="stockThreshold">Set stock thresholds</button><button class="btn" data-act="stock">Update stock</button></span></div>
 ${inv.map(x=>`<div class="stock"><span>${x.name}</span><div class="bar h"><i style="width:${Math.min(100,x.qty/x.max*100)}%"></i></div><span>${x.qty.toLocaleString()}</span><span class="pill ${x.qty<=x.min?'amber':'green'}">${x.qty<=x.min?'Reorder soon':'Healthy'}</span></div>`).join('')}</section>
 ${containerReturnCards(requests,E)}
 <section class="card"><div class="card-head"><div><h3>Borrowed container logs (Suki tracking)</h3><p class="hint">${out} gallons currently with customers.</p></div><label class="chk"><input type="checkbox" id="shr" ${show?'checked':''}> Show returned</label></div>
 <div class="tblwrap"><table class="tbl"><tr><th>Customer</th><th>Container</th><th>Source</th><th>Borrowed</th><th>Days out</th><th>Action</th></tr>
 ${b.filter(x=>show||!x.returned).sort((a,c)=>new Date(c.date)-new Date(a.date)).map(x=>{
  const d=Math.floor((Date.now()-new Date(x.date))/864e5);
  const hasActiveRequest=requests.some(request=>Number(request.customer_id)===Number(x.customerId));
  const action=x.returned?'Returned':x.serverRecord?`<button class="btn sm" data-server-ret="${E(x.databaseId)}">Mark Returned</button>`:`<button class="btn sm" data-ret="${x.id}">Mark Returned</button>`;
  const requestBadge=hasActiveRequest?'<span class="pill amber">Container Return Requested</span>':'';
  return `<tr><td><b>${E(x.customer)}</b><small>${E(x.phone)}</small></td><td>${Math.max(0,Number(x.qty)-Number(x.returnedQuantity||0))} / ${x.qty} × ${E(x.size)}${requestBadge?`<small>${requestBadge}</small>`:''}</td><td>${E(x.source||'Walk-in')}</td><td>${daytime(x.date)}</td><td>${x.returned?'Returned':`<b style="color:${d>=10?'#c24848':'inherit'}">${d}</b>`}</td><td>${action}</td></tr>`;
 }).join('')||'<tr><td colspan="6" class="empty">No borrowed containers.</td></tr>'}</table></div></section>`;
 refreshAdminDamageReports(true);
}

function openPayslip(email){
 const pr=payRows();
 const item=pr.find(x=>x.s.email.toLowerCase()===String(email).toLowerCase())||pr[0];
 if(!item)return toast('Staff member not found');
 const d=$('aDlg');
 const p=A.get('pay');
 const isRider=String(item.s.role).toLowerCase()==='rider';
 const isWasher=String(item.s.role).toLowerCase()==='washer';
 const payDate=new Date().toLocaleDateString('en-PH',{year:'numeric',month:'long',day:'numeric'});
 const payrollPeriodLabel=({today:'Today',7:'Last 7 Days',14:'Last 14 Days',month:'This Month',all:'All Time'})[p.range]||'Last 7 Days';
 const dailyBreakdown=item.r.daily_breakdown||[];
 d.innerHTML=`<div style="max-width:480px;padding:6px">
  <div style="text-align:center;border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:14px">
   <h3 style="margin:0 0 4px;font-size:17px;color:var(--head)">Mangao's Water Refilling Station</h3>
   <p style="margin:0;font-size:12px;color:var(--muted)">Official Staff Payroll Slip · ${payDate} · ${payrollPeriodLabel}</p>
  </div>
  <div style="display:flex;justify-content:space-between;align-items:center;background:var(--tint);padding:10px 14px;border-radius:8px;margin-bottom:14px">
   <div>
    <b style="font-size:14px;color:var(--head);display:block">${E(item.s.name)}</b>
    <small style="color:var(--muted);font-size:11px">${E(item.s.email)} · ${E(item.s.phone||'Station Staff')}</small>
   </div>
   <div>${roleBadge(item.s.role)}</div>
  </div>
  <div style="display:grid;gap:8px;font-size:12.5px;margin-bottom:16px">
   <div style="display:flex;justify-content:space-between;color:var(--muted)"><span>Days Worked ${item.r.daysWorkedOverride===null?'(Attendance)':'(Admin Override)'}</span><b>${item.daysWorked} day${item.daysWorked===1?'':'s'}</b></div>
   <div style="display:flex;justify-content:space-between;color:var(--muted)"><span>Daily Wage Rate</span><b>${peso(item.wage)} / day</b></div>
   <div style="display:flex;justify-content:space-between;border-top:1px dashed var(--line);padding-top:6px;color:var(--head)"><span>Base Salary</span><b>${peso(item.baseSalary)}</b></div>
   ${isRider||isWasher?`<div style="display:flex;justify-content:space-between;color:var(--muted);margin-top:4px"><span>${isRider?'Total Delivered Gallons':'Total Refilled Gallons'}</span><b>${Number(item.gallons.toFixed(2))} gallons (${item.r.deliv||0} ${isRider?'deliveries':'refills'})</b></div>
   <div style="display:flex;justify-content:space-between;color:var(--muted)"><span>${isRider?'Commission Rate':'Washer Bonus Rate'}</span><b>${peso(item.r.rate)} / gallon</b></div>
   <div style="display:flex;justify-content:space-between;border-top:1px dashed var(--line);padding-top:6px;color:var(--head)"><span>${isRider?'Accrued Delivery Commission':'Accrued Production Bonus'}</span><b>${peso(item.com)}</b></div>`:''}
   ${(isRider||isWasher)&&dailyBreakdown.length?`<div style="margin-top:8px;background:var(--card);border:1px solid var(--line);border-radius:6px;padding:8px 10px">
     <small style="font-weight:700;color:var(--head);display:block;margin-bottom:4px">${isRider?'Daily Delivery & Commission':'Daily Refill & Bonus'} Breakdown:</small>
     ${dailyBreakdown.map(d=>`<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);padding:2px 0"><span>${d.date} (${d.completed_orders||d.orders||d.completed_refills||0} ${isRider?'deliveries':'refills'})</span><b>${Number(Number(d.gallons||0).toFixed(2))} gal · ${peso(Number(d.commission)||0)}</b></div>`).join('')}
   </div>`:''}
   <div style="display:flex;justify-content:space-between;align-items:center;border-top:2px solid var(--head);margin-top:8px;padding-top:10px;font-size:14px">
    <b style="color:var(--head)">Total Net Salary</b>
    <b style="font-size:22px;color:var(--blue)">${peso(item.total)}</b>
   </div>
  </div>
  <div style="display:flex;justify-content:flex-end;gap:8px">
   <button type="button" class="btn" data-close>Close</button>
   <button type="button" class="btn primary" data-print-slip>${ico('check')} Print Slip</button>
  </div>
 </div>`;
 d.showModal();
 d.querySelector('[data-print-slip]').addEventListener('click',()=>window.print());
}

function pExpenses(){
 const ex=A.get('exp'),lab=A.get('lab'),filt=$('efilt')?$('efilt').value:'All',pr=payRows(),p=A.get('pay');
 const dueDate=lab.due?new Date(`${String(lab.due).slice(0,10)}T00:00:00`):null,today=new Date();today.setHours(0,0,0,0);
 const left=dueDate?Math.ceil((dueDate-today)/864e5):null;
 const sum=c=>ex.filter(e=>e.cat===c).reduce((a,e)=>a+e.amount,0);
 const selectedEmail=$('slipStaffSelect')?$('slipStaffSelect').value:(pr[0]?.s.email||'');
 const selectedStaff=pr.find(r=>r.s.email===selectedEmail)||pr[0];
 $('aView').innerHTML=`<section class="stats">${card('drop','','Filters',peso(sum('Filters')),'&nbsp;')}${card('bell','amber','Utilities',peso(sum('Utilities')),'&nbsp;')}${card('flask','green','Lab tests',peso(sum('Lab tests')),'&nbsp;')}${card('card','purple','All operating',peso(ex.reduce((a,e)=>a+e.amount,0)),'&nbsp;')}</section>
 <section class="card banner"><div class="ic">${ico('flask')}</div><div class="grow"><b>Monthly lab test</b><p class="hint" style="margin:2px 0 0">Last tested ${lab.last?day(lab.last):'not recorded'} · Next due ${lab.due?day(lab.due):'not scheduled'}${left===null?'':` (${left>=0?left+' days left':-left+' days overdue'})`}</p>${lab.lab_reference?`<small>Reference: ${E(lab.lab_reference)}</small>`:''}</div><span class="pill ${lab.result==='Failed'||left===null||left<0?'red':left<=7?'amber':'green'}">${lab.result==='Failed'?'Failed':left===null||left<0?'Past due':left<=7?'Due soon':'Passed / Up to date'}</span><button class="btn primary" data-act="lab">Log this month's lab test</button></section>
 <div class="g2e"><section class="card"><h3>Log an expense</h3><p class="hint">Record a cost paid by the station.</p>
  <div class="field" style="margin-bottom:12px"><label for="ecat">Category</label><select id="ecat">${CATS.map(c=>`<option>${c}</option>`).join('')}</select></div><div class="field" style="margin-bottom:12px"><label for="edesc">Description</label><input id="edesc"></div>
  <div class="form-grid"><div class="field"><label for="eamt">Amount (₱)</label><input id="eamt" type="number" min="0"></div><div class="field"><label for="edate">Date</label><input id="edate" type="date" value="${new Date().toISOString().slice(0,10)}"></div></div><button class="btn primary block" id="addExp" style="margin-top:16px">Add expense</button></section>
 <section class="card"><div class="card-head"><h3>Operational expenses</h3><select class="sel" id="efilt" aria-label="Filter category"><option>All</option>${CATS.map(c=>`<option ${c===filt?'selected':''}>${c}</option>`).join('')}</select></div>
  <div class="mini-list" style="margin-top:8px">${ex.filter(e=>filt==='All'||e.cat===filt).sort((a,b)=>new Date(b.date)-new Date(a.date)).map(e=>`<div><span><b>${E(e.desc)}</b><small>${e.cat} · ${day(e.date)}</small></span><b>${peso(e.amount)}</b></div>`).join('')||'<div class="empty">No expenses in this category.</div>'}</div></section></div>
 <section class="card">
  <div class="card-head" style="align-items:flex-start">
   <div>
    <div style="display:flex;align-items:center;gap:10px">
     <h3>Staff Daily Wages &amp; Payroll Payouts</h3>
     <span class="pill blue nodot" id="staffCountBadge">${pr.length} Staff Member${pr.length===1?'':'s'}</span>
    </div>
    <p class="hint" style="margin-top:4px">Rider commission is ₱ <input type="number" id="prate" value="${p.rate??10}" min="0" style="width:56px;height:26px;border:1px solid var(--line);border-radius:6px;padding:0 6px"> per delivered gallon · Washer bonus is ₱ <input type="number" id="pwasherRate" value="${p.washerRate??2}" min="0" style="width:56px;height:26px;border:1px solid var(--line);border-radius:6px;padding:0 6px"> per refilled gallon · Internal staff members only.</p>
   </div>
   <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
    <label for="payRangeSel" style="font-size:12px;font-weight:600;color:var(--head);display:flex;align-items:center;gap:6px">Payroll Period:
     <select class="sel" id="payRangeSel" style="height:32px;font-size:12px">
      <option value="today" ${p.range==='today'?'selected':''}>Today</option>
      <option value="7" ${(p.range||'7')==='7'?'selected':''}>Last 7 Days (Work Week)</option>
      <option value="14" ${(p.range||'7')==='14'?'selected':''}>Last 14 Days (Bi-weekly)</option>
      <option value="month" ${p.range==='month'?'selected':''}>This Month</option>
      <option value="all" ${(p.range||'7')==='all'?'selected':''}>All Time</option>
     </select>
    </label>
    <small class="hint">Days worked follows attendance; clear a row value to resume automatic calculation.</small>
   </div>
  </div>
  <div class="slip-generator" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;padding:12px 16px;background:var(--tint);border:1px solid var(--line);border-radius:10px;margin-bottom:14px">
   <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
    <label for="slipStaffSelect" style="font-size:12px;font-weight:600;color:var(--head);margin:0">Generate / View Payslip:</label>
    <select class="sel" id="slipStaffSelect" aria-label="Select staff member for payslip" style="min-width:210px;height:32px">
     ${pr.map(r=>`<option value="${E(r.s.email)}" data-role="${E(r.s.role)}" ${selectedStaff&&selectedStaff.s.email===r.s.email?'selected':''}>${E(r.s.name)} (${r.s.role})</option>`).join('')}
    </select>
    <span id="slipRoleBadge">${selectedStaff?roleBadge(selectedStaff.s.role):''}</span>
   </div>
   <button class="btn primary sm" type="button" id="btnOpenSelectedSlip" ${pr.length?'':'disabled'}>${ico('card')} View Payslip</button>
  </div>
  <div class="tblwrap"><table class="tbl">
   <thead><tr><th>Staff Member</th><th>Role</th><th>Days Worked</th><th>Daily Wage</th><th>Base Salary</th><th>Gallons Handled</th><th>Accrued Commission</th><th>Total Net Salary</th><th>Action</th></tr></thead>
   <tbody>
   ${pr.map(r=>`<tr>
    <td><b>${E(r.s.name)}</b><small style="display:block;font-size:11px;color:var(--muted)">${E(r.s.email)}</small></td>
    <td>${roleBadge(r.s.role)}</td>
    <td><input type="number" min="0" value="${r.daysWorked}" data-pay="${E(r.s.email)}" data-f="days" data-attendance-days="${r.r.attendanceDays}" title="Attendance: ${r.r.attendanceDays} days. Clear to use attendance automatically." aria-label="Days worked for ${E(r.s.name)}" style="width:55px"></td>
    <td><input type="number" min="0" value="${r.wage}" data-pay="${E(r.s.email)}" data-f="wage" aria-label="Daily wage for ${E(r.s.name)}" style="width:70px"></td>
    <td>${peso(r.baseSalary)}</td>
    <td>${r.s.role==='Rider'||r.s.role==='Washer'?`<b style="color:var(--head)">${Number(r.gallons.toFixed(2))} gal</b><small style="display:block;font-size:10px;color:var(--muted)">${r.r.deliv||0} ${r.s.role==='Washer'?'refills':'deliveries'}</small>`:'—'}</td>
    <td>${r.s.role==='Rider'||r.s.role==='Washer'?`<b style="color:#027a48">${peso(r.com)}</b><small style="display:block;font-size:10px;color:var(--muted)">(₱${r.rate}/gal)</small>`:'—'}</td>
    <td><b style="color:var(--blue);font-size:14px">${peso(r.total)}</b></td>
    <td><button class="btn sm" type="button" data-slip="${E(r.s.email)}" title="View payslip for ${E(r.s.name)}">Slip</button></td>
   </tr>`).join('')||`<tr><td colspan="9" class="empty">${adminPayrollLoaded?'No active internal staff members found.':'Loading live payroll data...'}</td></tr>`}
   </tbody>
  </table></div>
  <div class="row-between" style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;padding-top:12px;border-top:1px solid var(--line)">
   <span style="font-size:12px;color:var(--muted)">Active Staff Count: <b style="color:var(--head)">${pr.length}</b></span>
   <div style="display:flex;align-items:center;gap:12px">
    <span style="font-size:12px;color:var(--muted)">Staff Payroll Total</span>
    <b style="font-size:20px;color:var(--head)">${peso(pr.reduce((a,r)=>a+r.total,0))}</b>
   </div>
  </div>
 </section>`;
}

let permDraft=null;
function pUsers(){
 const st=A.get('staff'),pm=permDraft||A.get('perms'),roles=['Admin','Rider','Washer'];
 $('aView').innerHTML=`<section class="card"><div class="card-head"><div><h3>User management</h3><p class="hint">Create staff accounts and manage roles and account access.</p></div><button class="btn primary" data-act="newstaff">${ico('plus')} Create staff account</button></div>
 ${st.map((s,i)=>`<div class="staff"><div class="av">${ini(s.name)}</div><div class="t"><b>${E(s.name)}</b><small>${E(s.email)}</small></div><select class="sel" data-role="${i}" aria-label="Role for ${E(s.name)}" ${s.email==='admin@mwrs.ph'?'disabled':''}>${roles.map(r=>`<option ${r===s.role?'selected':''}>${r}</option>`).join('')}</select><span class="pill ${s.active?'green':''}">${s.active?'Active':'Inactive'}</span>${s.email==='admin@mwrs.ph'?'<span style="width:84px"></span>':`<button class="btn sm" data-tog="${i}" style="width:84px">${s.active?'Deactivate':'Activate'}</button>`}</div>`).join('')}</section>
 <section class="card"><div class="card-head"><div><h3>Roles & permissions</h3><p class="hint">Choose which pages each role can open. Changes apply the next time staff sign in.</p></div><span style="display:flex;gap:12px;align-items:center">${permDraft?'<small style="color:var(--muted)">Unsaved changes</small>':''}<button class="btn primary" data-act="saveperm" ${permDraft?'':'disabled'}>Save permissions</button></span></div>
 <div class="perm hd"><b>Page</b><span class="c"><b>Admin</b>Full access</span><span class="c"><b>Rider</b>Deliveries</span><span class="c"><b>Washer</b>Refill & wash</span></div>
 ${PAGES.map((p,i)=>`<div class="perm"><span><b>${p[0]}</b><small>${p[1]}</small></span><span class="c"><label class="sw"><input type="checkbox" checked disabled aria-label="Admin ${p[0]}"><s></s></label></span>${['Rider','Washer'].map(r=>`<span class="c"><label class="sw"><input type="checkbox" data-perm="${r}:${i}" ${pm[r][i]?'checked':''} aria-label="${r} ${p[0]}"><s></s></label></span>`).join('')}</div>`).join('')}
 <p class="hint" style="margin:14px 0 0">Admin has full access and can't be changed, so the station always has someone who can manage it.</p></section>`;
}

function pProfile(){
 const u=A.get('user'),av=renderAvatarHtml(u.name, u.photo || u.photo_url);
 $('aView').innerHTML=`<div class="w-grid"><section class="card"><div class="card-head"><div><h3>My profile</h3><p class="hint">Set up and update your photo and personal account information.</p></div><span class="pill blue">admin</span></div>
 <div class="photo-box"><div class="big-av" id="pv">${av}</div><div><b style="font-size:12px;color:var(--head)">Profile picture</b><p class="hint" style="margin:2px 0 8px">Upload a clear square photo so station staff can identify you.</p><label class="btn" for="photo" style="height:30px">Choose photo</label><input type="file" id="photo" accept="image/*" hidden></div></div>
 <div class="form-grid"><div class="field"><label for="n">Full name</label><input id="n" value="${E(u.name)}"></div><div class="field"><label for="e">Email address</label><input id="e" type="email" value="${E(u.email)}"></div><div class="field"><label for="p">Contact number</label><input id="p" inputmode="tel" value="${E(u.phone)}"></div><div class="field"><label for="a">Home address</label><input id="a" value="${E(u.address)}"></div></div>
 <button class="btn primary" id="save" style="margin-top:18px">Save profile changes</button></section>
 <aside class="card profile-card"><div class="big-av">${av}</div><h3>${E(u.name)}</h3><p class="hint">Admin account</p><span class="pill green">Active</span><dl><dt>Member email</dt><dd>${E(u.email)}</dd><dt>Contact number</dt><dd>${E(u.phone)}</dd></dl></aside></div>`;
 let photo=u.photo || u.photo_url || "";
 let photoFile=null;
 $('photo').onchange=ev=>{const f=ev.target.files[0];if(!f)return;if(f.size>5*1024*1024)return toast('Choose a photo under 5 MB');photoFile=f;photo=URL.createObjectURL(f);$('pv').innerHTML=`<img src="${photo}" alt="">`};
 $('save').onclick=async()=>{
  const name=$('n').value.trim();if(!name)return toast('Name is required');
  const saveBtn=$('save');saveBtn.disabled=true;saveBtn.textContent='Saving...';
  try{
   let user=await mwrsRequest('/profile',{method:'PUT',body:{full_name:name,email:$('e').value.trim(),phone:$('p').value.trim(),address:$('a').value.trim()}});
   if(photoFile){
    user=await mwrsUpload('/profile/photo',photoFile);
    photo=user.photo_url||user.photo||photo;
    photoFile=null;
   }
   cacheAuthenticatedUser(user);
   const savedPhoto=user.photo_url||user.photo||photo||'';
   A.set('user',{name:user.full_name,email:user.email,phone:user.phone||'',address:user.address||'',photo_url:savedPhoto,photo:savedPhoto,role:user.role});
   toast('Profile saved');
   shell();
   pProfile();
  }catch(x){toast(x.message||'Error saving profile')}
  finally{saveBtn.disabled=false;saveBtn.textContent='Save profile changes'}
 };
}

function render(){({overview:pOverview,pos:pPos,orders:pOrders,inventory:pInventory,expenses:pExpenses,users:pUsers,profile:pProfile})[page]()}

/* ---- events ---- */
document.addEventListener('click',async e=>{
 const a=e.target.closest('[data-act]'),t=e.target.closest('[data-tog]'),r=e.target.closest('[data-ret]');
 if(e.target.closest('[data-close]'))$('aDlg').close();
 const damageStatusButton=e.target.closest('[data-damage-report-status]');
 if(damageStatusButton){
  const reportId=damageStatusButton.dataset.damageReportStatus;
  const deductControl=document.querySelector(`[data-damage-deduct="${reportId}"]`);
  damageStatusButton.disabled=true;
  try{
   await mwrsRequest(`/admin/damage-reports/${reportId}/status`,{
    method:'PATCH',
    body:{
     status:damageStatusButton.dataset.nextStatus,
     deductStock:damageStatusButton.dataset.nextStatus==='Written Off'&&Boolean(deductControl&&deductControl.checked)
    }
   });
   toast(`Damage report marked ${damageStatusButton.dataset.nextStatus}.`);
   await Promise.all([refreshAdminOrders(false),refreshAdminOperations(true)]);
  }catch(error){toast(error.message)}
  finally{damageStatusButton.disabled=false}
  return;
 }
 const orderDetails=e.target.closest('[data-order-details]');
 if(orderDetails){
  const order=A.get('orders').find(x=>String(x.dbId||x.id)===orderDetails.dataset.orderDetails);
  if(order)openAdminOrderDetails(order);
 }
 if(e.target.id==='plus'){pos.qty=Math.min(50,pos.qty+1);posSum()}
 if(e.target.id==='minus'){pos.qty=Math.max(1,pos.qty-1);posSum()}
 if(e.target.id==='recBtn')recordSale();
 if(e.target.id==='logBtn')logContainer();
 if(e.target.id==='addExp'){const amt=+$('eamt').value,d=$('edesc').value.trim();if(!d||!(amt>0))return toast('Add a description and an amount');const ex=A.get('exp');ex.push({id:Date.now(),cat:$('ecat').value,desc:d,amount:amt,date:new Date($('edate').value||Date.now()).toISOString()});A.set('exp',ex);toast('Expense added');render()}
 if(e.target.id==='btnOpenSelectedSlip'){const sel=$('slipStaffSelect');if(sel&&sel.value)openPayslip(sel.value)}
 const slipBtn=e.target.closest('[data-slip]');if(slipBtn){openPayslip(slipBtn.dataset.slip)}
 if(a){const k=a.dataset.act;
  if(k==='lab')labDlg();
  if(k==='stock')ask('Update stock',[{id:'it',label:'Item',options:A.get('inv').map(x=>x.name)},{id:'q',label:'New quantity',type:'number',value:'0'}],'Save stock',v=>{
   const item=A.get('inv').find(x=>x.name===v.it),quantity=Number(v.q);if(!item||!Number.isInteger(quantity)||quantity<0){toast('Enter a whole-number quantity of 0 or more');return false}
   (async()=>{try{await mwrsRequest(`/admin/inventory/${item.databaseId}`,{method:'PUT',body:{quantity}});await refreshAdminOperations();toast('Stock updated')}catch(error){toast(error.message)}})();
  });
  if(k==='stockThreshold')ask('Set inventory thresholds',[{id:'it',label:'Item',options:A.get('inv').map(x=>x.name)},{id:'min',label:'Low-stock alert at',type:'number',value:String(A.get('inv')[0]?.min||0)},{id:'max',label:'Maximum stock',type:'number',value:String(A.get('inv')[0]?.max||0)}],'Save thresholds',v=>{
   const item=A.get('inv').find(x=>x.name===v.it),min=Number(v.min),max=Number(v.max);if(!item||![min,max].every(Number.isInteger)||min<0||max<min){toast('Enter whole numbers with maximum at least the minimum');return false}
   (async()=>{try{await mwrsRequest(`/admin/inventory/${item.databaseId}`,{method:'PUT',body:{min_stock:min,max_stock:max}});await refreshAdminOperations();toast('Inventory thresholds updated')}catch(error){toast(error.message)}})();
  });
  if(k==='tankThreshold')ask('Set low-tank alert threshold',[{id:'pct',label:'Alert at or below tank capacity (%)',type:'number',value:String(Number(tank().lowThresholdPct??15))}],'Save threshold',async v=>{
   const pct=Number(v.pct);if(!Number.isFinite(pct)||pct<0||pct>100){toast('Enter a threshold from 0 to 100');return false}
   try{const updated=await mwrsRequest('/admin/tank/threshold',{method:'PUT',body:{low_level_threshold_pct:pct}});localStorage.setItem('mwrs_tank',JSON.stringify({...tank(),lowThresholdPct:Number(updated.low_level_threshold_pct)}));toast('Tank alert threshold saved');await refreshAdminOperations();render()}
   catch(error){toast(error.message)}
  });
  if(k==='newstaff')ask('Create staff account',[{id:'name',label:'Full name'},{id:'email',label:'Email address',type:'email'},{id:'role',label:'Role',options:['Rider','Washer','Admin']},{id:'pw',label:'Temporary password',type:'password'}],'Create account',v=>{
   const st=A.get('staff');if(!v.name||!v.email.includes('@')||v.pw.length<4){toast('Enter a name, a valid email, and a password of 4+ characters');return false}
   if(st.some(s=>s.email.toLowerCase()===v.email.toLowerCase())){toast('That email already has an account');return false}
   st.push({name:v.name,email:v.email,password:v.pw,role:v.role,active:true,phone:'',address:''});A.set('staff',st);toast('Account created');render()});
  if(k==='saveperm'){A.set('perms',permDraft);permDraft=null;toast('Permissions saved');render()}}
 if(t){const st=A.get('staff'),s=st[+t.dataset.tog];s.active=!s.active;A.set('staff',st);toast(s.name+(s.active?' activated':' deactivated'));render()}
 if(r){const b=A.get('borrow'),l=b.find(x=>x.id==r.dataset.ret),inv=A.get('inv'),s=inv.find(x=>x.id===l.size);l.returned=true;if(s)s.qty+=l.qty;A.set('borrow',b);A.set('inv',inv);toast('Container marked as returned');render()}
 const serverReturn=e.target.closest('[data-server-ret]');
 if(serverReturn){
  serverReturn.disabled=true;
  try{
   await mwrsRequest(`/staff/borrowed-containers/${serverReturn.dataset.serverRet}/return`,{method:'PATCH'});
   await refreshAdminOperations();
   toast('Container marked as returned.');
  }catch(error){serverReturn.disabled=false;toast(error.message)}
 }
 const requestReturn=e.target.closest('[data-mark-container-return]');
 if(requestReturn){
  requestReturn.disabled=true;
  try{
   await mwrsRequest(`/staff/container-return-requests/${requestReturn.dataset.markContainerReturn}/returned`,{method:'PATCH'});
   await refreshAdminOperations();
   toast('Container return confirmed and inventory updated.');
  }catch(error){requestReturn.disabled=false;toast(error.message)}
 }
 const sr=e.target.closest('#presults button');
 if(sr){const c=A.get('customers')[+sr.dataset.i];$('pname').value=c.name;$('pphone').value=c.phone;$('paddr').value=c.addr||'';$('presults').innerHTML='';posSum()}
});
document.addEventListener('change',async e=>{
 const t=e.target;
 if(t.dataset.assign){
  t.disabled=true;
  try{await mwrsRequest(`/admin/orders/${t.dataset.assign}/assign-rider`,{method:'PATCH',body:{rider_id:t.value?Number(t.value):null}});await refreshAdminOrders();toast(t.value?'Rider assigned':'Rider unassigned')}
  catch(error){toast(error.message);await refreshAdminOrders()}
  finally{t.disabled=false}
 }
 else if(t.dataset.status){
  const order=A.get('orders').find(y=>String(y.dbId)===t.dataset.status);if(!order)return;
  t.disabled=true;
  try{await mwrsRequest(`/admin/orders/${t.dataset.status}/status`,{method:'PATCH',body:{status:t.value}});await refreshAdminOrders();toast('#'+order.id+' is now '+t.value)}
  catch(error){toast(error.message);await refreshAdminOrders()}
  finally{t.disabled=false}
 }
 else if(t.dataset.role){const st=A.get('staff');st[+t.dataset.role].role=t.value;A.set('staff',st);toast('Role updated');render()}
 else if(t.dataset.perm){permDraft=permDraft||JSON.parse(JSON.stringify(A.get('perms')));const[r,i]=t.dataset.perm.split(':');permDraft[r][+i]=t.checked?1:0;render()}
 else if(t.id==='slipStaffSelect'){const opt=t.selectedOptions[0];if(opt&&$('slipRoleBadge'))$('slipRoleBadge').innerHTML=roleBadge(opt.dataset.role)}
 else if(t.id==='payRangeSel'){
  const p=A.get('pay');p.range=t.value;A.set('pay',p);
  await refreshAdminOperations(true);
 }
 else if(t.dataset.pay){
  const p=A.get('pay'),email=t.dataset.pay,staffMember=livePayrollRows.find(row=>row.email.toLowerCase()===email.toLowerCase());
  if(!staffMember)return;
  const current={...(p.rows[email]||{})};
  let daysOverride=current.daysWorkedOverride===undefined?staffMember.days_worked_override:current.daysWorkedOverride;
  let daysWorked=Number(current.daysWorked!==undefined?current.daysWorked:staffMember.days_worked)||0;
  let wage=Number(current.wage!==undefined?current.wage:staffMember.daily_wage)||0;
  if(t.dataset.f==='days'){
   if(t.value.trim()===''){
    daysOverride=null;
    daysWorked=Number(staffMember.attendance_days)||0;
   }else{
    daysOverride=Number(t.value);
    if(!Number.isInteger(daysOverride)||daysOverride<0){toast('Days worked must be a non-negative whole number, or blank to use attendance.');return}
    daysWorked=daysOverride;
   }
  }else{
   wage=Number(t.value);
   if(!Number.isFinite(wage)||wage<0){toast('Daily wage must be a non-negative amount.');return}
  }
  p.rows[email]={...current,wage,daysWorked,daysWorkedOverride:daysOverride};
  A.set('pay',p);
  render();
  try{
   const config={
    staff_id:staffMember.staff_id,daily_wage:wage,
    delivery_commission_rate:String(staffMember.role).toLowerCase()==='rider'?Number(p.rate??10):0,
    days_worked:daysOverride
   };
   if(String(staffMember.role).toLowerCase()==='washer')config.washer_production_bonus_rate=Number(p.washerRate??2);
   await mwrsRequest('/admin/payroll/config',{method:'PUT',body:config});
   await refreshAdminOperations();
  }catch(error){toast(error.message);await refreshAdminOperations()}
 }
 else if(t.id==='prate'||t.id==='pwasherRate'){
  const isWasherRate=t.id==='pwasherRate';
  const rate=Number(t.value);
  if(!Number.isFinite(rate)||rate<0){toast(`${isWasherRate?'Washer bonus':'Rider commission'} must be a non-negative amount.`);return}
  const p=A.get('pay');
  if(isWasherRate)p.washerRate=rate;else p.rate=rate;
  A.set('pay',p);render();
  const role=isWasherRate?'washer':'rider';
  try{
   await Promise.all(livePayrollRows.filter(row=>String(row.role).toLowerCase()===role).map(row=>{
    const current=p.rows[row.email]||{};
    const config={
     staff_id:row.staff_id,daily_wage:Number(current.wage??row.daily_wage),
     delivery_commission_rate:isWasherRate?0:rate,
     days_worked:current.daysWorkedOverride===undefined?row.days_worked_override:current.daysWorkedOverride
    };
    if(isWasherRate)config.washer_production_bonus_rate=rate;
    return mwrsRequest('/admin/payroll/config',{method:'PUT',body:config});
   }));
   await refreshAdminOperations();
  }catch(error){
   toast(error.message);
   if(isWasherRate)payrollWasherBonusInitialized=false;else payrollCommissionInitialized=false;
   await refreshAdminOperations();
  }
 }
 else if(t.id==='efilt'||t.id==='shr')render();
 else if(page==='pos'&&(t.name==='pitem'||t.name==='pcont'||t.name==='pful'))posSum();
});
document.addEventListener('input',e=>{
 if(e.target.id==='pname'&&page==='pos')posSum();
 if(e.target.matches('input[data-pay]')){
  const email=e.target.dataset.pay.toLowerCase(),row=payRows().find(item=>item.s.email.toLowerCase()===email),tr=e.target.closest('tr');
  if(row&&tr){
   const daysValue=e.target.dataset.f==='days'?(e.target.value.trim()===''?row.r.attendanceDays:Number(e.target.value)):row.daysWorked;
   const wageValue=e.target.dataset.f==='wage'?Number(e.target.value):row.wage;
   if(Number.isFinite(daysValue)&&daysValue>=0&&Number.isFinite(wageValue)&&wageValue>=0){
    const base=daysValue*wageValue,total=base+row.com;
    tr.cells[4].textContent=peso(base);
    const totalValue=tr.cells[7].querySelector('b');
    if(totalValue)totalValue.textContent=peso(total);
   }
  }
 }
 if(e.target.id==='psearch'){const q=e.target.value.trim().toLowerCase(),cs=A.get('customers'),m=q?cs.map((c,i)=>({c,i})).filter(({c})=>(c.name+c.phone+c.addr).toLowerCase().includes(q)):[];
  $('presults').innerHTML=q?(m.length?`<div class="results">${m.map(({c,i})=>`<button data-i="${i}"><b>${E(c.name)}</b> <small>${E(c.phone)} ${E(c.addr||'')}</small></button>`).join('')}</div>`:'<p class="hint" style="margin-top:8px">No saved customer found.</p>'):''}
});

/* Log out: invalidate the server session before leaving the portal. */
$('aSidebar').addEventListener('click',e=>{if(e.target.closest('[data-logout]')){e.preventDefault();logoutMWRS()}});

/* ---- router (location.hash) ---- */
function route(){
 const h=location.hash.replace('#','');
 page=h==='walkin'?'inventory':TITLES[h]?h:'overview';
 permDraft=null;
 if($('aDlg').open)$('aDlg').close();
 shell();render();window.scrollTo(0,0);
 if(page==='expenses'||page==='inventory')refreshAdminOperations();
}
async function syncAdminProfile(){
 try{
  const profile=await mwrsRequest('/profile');
  if(profile){
   cacheAuthenticatedUser(profile);
   const photo=profile.photo_url||profile.photo||'';
   A.set('user',{name:profile.full_name||profile.name,email:profile.email,phone:profile.phone||'',address:profile.address||'',photo_url:photo,photo:photo,role:profile.role});
   shell();
   if(page==='profile')pProfile();
  }
 }catch(e){}
}

document.addEventListener('mwrs:damage-report-saved',()=>{
 refreshAdminOrders(false);
 if(page==='inventory')refreshAdminDamageReports(true);
});
window.addEventListener('hashchange',route);
route();
syncAdminProfile();
refreshAdminStationStatus(true);
refreshAdminOrders(true);
refreshAdminOperations(true);
setInterval(()=>{if(document.visibilityState==='visible')refreshAdminOrders()},5000);
setInterval(()=>{if(document.visibilityState==='visible')refreshAdminOperations()},5000);
setInterval(()=>{if(document.visibilityState==='visible')refreshAdminStationStatus()},15000);

})();


/* ##########################################################################
   RIDER PAGES  (rider.html)
   Routes (location.hash): #dashboard  #assigned  #history  #profile
   Needs a rider login from auth.html, otherwise goes back to the login page.
   ########################################################################## */
if (document.getElementById("riderApp")) (function () {

  /* ---------- Login guard ---------- */
  let currentRole = getStoredRole();
  const riderProfile = getPortalUser("rider");
  if (currentRole && currentRole !== "rider") {
    window.location.replace("auth.html#login");
    return;
  }
  if (!currentRole && !riderProfile) {
      localStorage.setItem("mwrs_user_rider", JSON.stringify({
        name: "Carlo Reyes",
        email: "rider@mwrs.ph",
        phone: "09171234567",
        address: "Quezon City",
        photo: "",
        role: "rider"
      }));
  }

  warnIfOldCss("riderApp");

/* Rider portal — shared data + layout. Data lives in localStorage until a backend is connected. */
let page='dashboard';
const TITLES={dashboard:'Dashboard',assigned:'Assigned Deliveries',history:'Delivery History',profile:'My Profile'};
const KIND={dashboard:'dash',assigned:'assigned',history:'history',profile:'profile'};
const STEPS=['Pending','Preparing','Ready','Out for Delivery','Delivered'];
const COMMISSION_RATE=10; /* ₱10 commission per delivered gallon on completed delivery orders */
const FEE=COMMISSION_RATE;
let riderActiveFilter='all';
const R={
  get(k,d){try{const v=JSON.parse(localStorage.getItem(k));return v??d}catch(e){return d}},
  set(k,v){localStorage.setItem(k,JSON.stringify(v))},
  user(){return getPortalUser('rider')||this.get('mwrs_user_rider',{name:'Carlo Reyes',email:'rider@mwrs.ph',phone:'09171234567',address:'Quezon City',photo:''})},
  orders(){return this.get('mwrs_rider_orders',[
    {id:'AZ-1046',customer:'Liza Mendoza',phone:'0917 555 0142',address:'12 Rizal St., Brgy. Bagong Silang',items:'4 Big slim gallons',quantity:4,fulfillment_type:'Home delivery',pay:'Cash on delivery',total:125,type:'Online Order',status:'Delivered',mine:true,date:new Date(Date.now()-7200000).toISOString()},
    {id:'AZ-1048',customer:'Maria Santos',phone:'0917 123 4567',address:'123 Mabini St., Brgy. San Isidro',items:'2 Big slim gallons',quantity:2,fulfillment_type:'Home delivery',pay:'Cash on delivery',total:65,type:'Online Order',status:'Ready',mine:true,date:new Date(Date.now()-3600000).toISOString()},
    {id:'AZ-1049',customer:'Joel Ramirez',phone:'0928 412 9081',address:'45 Luna Ave., Brgy. Central',items:'1 Round gallon',quantity:1,fulfillment_type:'Home delivery',pay:'Cash on delivery',total:35,type:'Online Order',status:'Out for Delivery',mine:true,date:new Date(Date.now()-1800000).toISOString()},
    {id:'AZ-1051',customer:'Ana Lim',phone:'0916 775 2480',address:'8 Sampaguita St., Brgy. Malaya',items:'3 Mini slim gallons',quantity:3,fulfillment_type:'Store pickup',pay:'Cash on delivery',total:95,type:'Walk-in',status:'Ready',mine:false,date:new Date(Date.now()-5400000).toISOString()}])},
  esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))},
  initials(n){return n.split(/\s+/).map(w=>w[0]).slice(0,2).join('').toUpperCase()},
  toast(m){showToast(m)}
};
let currentRiderPage='dashboard';
async function refreshRiderDeliveries(showFailure=false){
  try{
    const [orders, summary, returnRequests, borrowedRecords] = await Promise.all([
      mwrsRequest('/rider/deliveries'),
      mwrsRequest('/rider/summary').catch(()=>null),
      mwrsRequest('/staff/container-return-requests').catch(error=>{
        if(showFailure)R.toast(error.message);
        return R.get('mwrs_container_returns',[]);
      }),
      mwrsRequest('/staff/borrowed-containers').catch(error=>{
        if(showFailure)R.toast(error.message);
        return R.get('mwrs_borrowed_logs',[]);
      })
    ]);
    R.set('mwrs_rider_orders',orders.map(order=>({
      id:String(order.id),code:order.order_code,customer:order.customer_name,phone:order.customer_phone||'',
      address:order.delivery_address||'Store pickup',items:`${order.quantity} ${order.product_name}`,
      quantity:Number(order.quantity)||1,
      product_name:order.product_name,
      fulfillment_type:order.fulfillment_type||(order.order_type==='Walk-in'?'Store pickup':'Home delivery'),
      fulfillment:order.fulfillment||order.fulfillment_type||order.deliveryMethod,
      paymentStatus:order.paymentStatus||(order.order_type==='Walk-in'&&order.payment_status?'Paid in Store':order.payment_status?'Paid':'Cash on Delivery'),
      latitude:order.latitude||null,
      longitude:order.longitude||null,
      map_url:order.map_url||(order.latitude&&order.longitude?`https://www.google.com/maps?q=${order.latitude},${order.longitude}`:null),
      pay:order.order_type==='Walk-in'&&order.payment_status?'Paid in Store':order.payment_status ? (order.payment_method ? `Paid (${order.payment_method})` : 'Paid') : (order.payment_method || 'Cash on delivery'),
      total:Number(order.total_amount),type:order.order_type,
      containerMode:order.container_mode||order.containerMode||(String(order.container_option||'').toLowerCase().includes('borrow')?'borrow':'own'),
      containerOption:order.container_option??order.containerOption??order.gallonOption,
      isBorrow:order.isBorrow??order.borrow,
      status:normalizeRiderStatus(order.status),mine:Boolean(order.mine),date:order.created_at,
      payment_method:order.payment_method || (order.order_type==='Walk-in'&&order.payment_status?'Paid in Store':'Cash on Delivery'),
      payment_status:Boolean(order.payment_status),
      source:order.source||(order.order_type==='Walk-in'?'Walk-in POS':'Online Order'),
      containerType:order.container_type||order.product_name||'Gallon',
      damageReport:order.damageReport||order.damage_report||null,
      reportable:true,
      payment_ref:order.payment_ref || null
    })));
    R.set('mwrs_container_returns',Array.isArray(returnRequests)?returnRequests:[]);
    R.set('mwrs_borrowed_logs',Array.isArray(borrowedRecords)?borrowedRecords:[]);
    if(summary) R.set('mwrs_rider_summary', summary);
    if(currentRiderPage!=='profile')render();
  }catch(error){if(showFailure)R.toast(error.message)}
}
const ICONS={
  dashboard:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  truck:'<path d="M1 6h13v10H1zM14 10h4l3 3v3h-7"/><circle cx="6" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  profile:'<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
  logout:'<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  check:'<path d="M5 12l5 5 9-10"/>',
  wallet:'<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M16 14h2"/>',
  shield:'<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  mail:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  phone:'<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
  pin:'<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
  bag:'<path d="M6 7h12l1 13H5zM9 7a3 3 0 0 1 6 0"/>',
  walk:'<circle cx="13" cy="4.5" r="1.8"/><path d="M9 21l3-6 3 2v4M12 15l-1-5 4 1 2 3M9 11l2-4"/>'
};
const ico=n=>`<svg class="ico" viewBox="0 0 24 24">${ICONS[n]}</svg>`;
const $=id=>document.getElementById(id);
const E=R.esc;

function shell(){
  const u=R.user();
  const av=renderAvatarHtml(u.name, u.photo || u.photo_url);
  const nav=[['dashboard','Dashboard','dashboard'],['assigned','Assigned Deliveries','truck'],['history','Delivery History','clock'],['profile','My Profile','profile']];
  $('rSidebar').innerHTML=`<a class="logo" href="#dashboard"><img src="logo.png" alt="Mangao's Water Refilling Station"></a>
  <nav class="nav">${nav.map(n=>`<a href="#${n[0]}" class="${n[0]===page?'active':''}">${ico(n[2])}<span>${n[1]}</span></a>`).join('')}</nav>
  <div class="side-user"><div class="av">${av}</div><div><b>${E(u.name)}</b>Delivery Rider</div><a href="auth.html#login" data-logout title="Log out" aria-label="Log out">${ico('logout')}</a></div>`;
  $('rTopbar').innerHTML=`<div><h1 id="rTopbarTitle">${TITLES[page]}</h1><p id="rTopbarSub">Manage today's assigned deliveries.</p></div><div class="top-right">${NotificationSystem.getBellHtml('rider')}<div class="av" id="rTopbarAvatar">${av}</div></div>`;
  NotificationSystem.bind('rider');
}

const stepper=i=>`<div class="stepper"><small>DELIVERY STATUS UPDATER</small><div class="steps">${STEPS.map((s,n)=>`<div class="st ${n<i?'done':n===i?'now':''}"><i>${n<i?'✓':n+1}</i><span>${s}</span></div>`).join('')}</div></div>`;
const statusPill=s=>`<span class="pill ${s==='Out for Delivery'?'amber':s==='Delivered'?'green':s==='Ready'?'blue':''}">${s}</span>`;
const isDeliveryOrder=o=>[o.fulfillment_type,o.fulfillment,o.deliveryMethod].filter(Boolean).some(value=>String(value).toLowerCase().includes('deliver'));
const normalizeRiderStatus=status=>{
  const normalized=String(status||'').trim().toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ');
  if(normalized==='pending'||normalized==='pending refill')return 'Pending';
  if(normalized==='processing'||normalized==='preparing'||normalized==='for refilling')return 'Preparing';
  if(normalized==='ready')return 'Ready';
  if(normalized==='out for delivery')return 'Out for Delivery';
  if(normalized==='delivered')return 'Delivered';
  if(normalized==='completed')return 'Completed';
  return status;
};

function stats(){
  const allOrders=R.orders().filter(o=>o.mine);
  const out=allOrders.filter(o=>o.status==='Out for Delivery').length;
  const summary=R.get('mwrs_rider_summary', null);

  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const weekCutoff = Date.now() - 7 * 86400000;

  const completedHomeDeliveries = allOrders.filter(o=>(o.status==='Delivered'||o.status==='Completed')&&isDeliveryOrder(o));

  let todayGallons = 0, todayCount = 0;
  let weekGallons = 0, weekCount = 0;

  if (summary && summary.today && summary.week) {
    todayGallons = summary.today.gallons || 0;
    todayCount = summary.today.orders || 0;
    weekGallons = summary.week.gallons || 0;
    weekCount = summary.week.orders || 0;
  } else {
    completedHomeDeliveries.forEach(o => {
      const q = o.quantity || 1;
      const d = o.date ? new Date(o.date) : null;
      if (o.date && o.date.slice(0, 10) === todayStr) {
        todayGallons += q;
        todayCount += 1;
      }
      if (d && d.getTime() >= weekCutoff) {
        weekGallons += q;
        weekCount += 1;
      }
    });
  }

  const todayCom = todayGallons * COMMISSION_RATE;
  const weekCom = weekGallons * COMMISSION_RATE;

  const card=(ic,cls,l,v,s)=>`<div class="card stat"><div class="ic ${cls}">${ico(ic)}</div><div><small>${l}</small><b>${v}</b><span>${s}</span></div></div>`;
  return `<section class="stats">${card('truck','','Assigned today',allOrders.length,(allOrders.length-todayCount)+' active')}${card('clock','amber','Out for delivery',out,'Currently active')}${card('check','green','Completed deliveries',todayCount + ' orders', todayGallons + ' gal delivered')}${card('wallet','purple','Accrued Commission','₱'+todayCom,'Weekly: ₱'+weekCom+' ('+weekGallons+' gal)')}</section>`;
}
const note=`<section class="card note">${ico('shield')}<div><b>Delivery access</b>You can view ready and active deliveries. Only delivery statuses can be updated from this account.</div></section>`;

function row(o,i,mode){
  const idx=STEPS.indexOf(o.status),active=o.mine&&(o.status==='Ready'||o.status==='Out for Delivery');
  const qty = o.quantity || 1;
  const isDeliv = isDeliveryOrder(o);
  const isWalkIn = o.type === 'Walk-in';
  const paidInStore = isWalkIn && o.payment_status;
  const com = isDeliv ? (qty * COMMISSION_RATE) : 0;
  let chips=isWalkIn?'<span class="pill nodot green">Walk-in • Paid in Store</span>':'';
  if(mode==='assigned'){
    chips+=(o.mine?statusPill(o.status)+'<span class="pill green">Assigned to me</span>':'<span class="pill">Not assigned to me</span>');
  }else chips+=statusPill(o.status);
  if(isDeliv)chips+='<span class="pill blue">Delivery</span>';
  chips+=containerModeBadge(o);
  const timeInfo = o.date ? ` · <small style="color:var(--muted)">${new Date(o.date).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</small>` : '';
  const paymentSummary=paidInStore
    ? `Paid at station: <b>₱${o.total}</b> (Paid in Store)`
    : o.payment_status ? `Paid: <b>₱${o.total}</b>` : `Total to collect: <b>₱${o.total}</b> (Cash on Delivery)`;
  return `<article class="del"><span class="num">${i+1}</span><div class="info"><div class="who"><b>${E(o.customer)}</b>${chips}${timeInfo}</div>
    <p>${ico('pin')} ${E(o.address)} ${o.map_url ? `<a href="${E(o.map_url)}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:3px;font-size:11px;font-weight:600;color:#14739e;background:#e9f4fa;border:1px solid #c8e2f0;border-radius:4px;padding:2px 7px;text-decoration:none;margin-left:6px" title="Open delivery location in Google Maps">📍 View Map ↗</a>` : ''}</p><p>${ico('phone')} ${E(o.phone)}</p><p>#${o.code||o.id} · ${E(o.items)}</p>
    <div class="pricing-tag">Quantity: ${qty} gallon${qty>1?'s':''} · Commission: <b>₱${com}.00</b> (₱10/gal) · ${paymentSummary}</div>
    ${active&&mode!=='history'?stepper(idx):''}</div>
    <div class="acts"><button class="btn" data-view="${o.id}">View details</button>${o.mine?damageReportActions(o):''}${active&&mode!=='history'?`<button class="btn primary" data-move="${o.id}">Move to ${STEPS[idx+1]}</button>`:''}</div></article>`;
}

let riderHistoryPreset = 'all';
let riderHistoryCustomDate = '';

function filterRiderOrders(orders, filter){
  if(filter==='ready') return orders.filter(o=>isOrderToday(o.date)&&normalizeRiderStatus(o.status)==='Ready');
  if(filter==='out') return orders.filter(o=>isOrderToday(o.date)&&normalizeRiderStatus(o.status)==='Out for Delivery');
  if(filter==='completed') return orders.filter(o=>['Delivered','Completed'].includes(normalizeRiderStatus(o.status))&&matchesHistoryDate(o.date,riderHistoryPreset,riderHistoryCustomDate));
  return orders.filter(o=>isOrderToday(o.date)&&!['Delivered','Completed'].includes(normalizeRiderStatus(o.status)));
}

function renderRiderHistoryHeader(filteredList){
  const runs = filteredList.length;
  const gallons = filteredList.reduce((s, o) => s + (Number(o.quantity) || 1), 0);
  const commission = filteredList.reduce((s, o) => {
    const isDel = isDeliveryOrder(o);
    return s + (isDel ? (Number(o.quantity) || 1) * COMMISSION_RATE : 0);
  }, 0);
  const collected = filteredList.reduce((s, o) => s + (Number(o.total) || 0), 0);
  return `
    <div class="history-filter-bar" id="riderHistoryFilterBar">
      <div class="history-presets">
        <span style="font-size:12px;font-weight:600;color:#64748b;margin-right:4px">Date Filter:</span>
        <button type="button" class="history-preset-btn ${riderHistoryPreset === 'all' && !riderHistoryCustomDate ? 'active' : ''}" data-rpreset="all">All</button>
        <button type="button" class="history-preset-btn ${riderHistoryPreset === 'today' && !riderHistoryCustomDate ? 'active' : ''}" data-rpreset="today">Today</button>
        <button type="button" class="history-preset-btn ${riderHistoryPreset === 'yesterday' && !riderHistoryCustomDate ? 'active' : ''}" data-rpreset="yesterday">Yesterday</button>
        <button type="button" class="history-preset-btn ${riderHistoryPreset === 'week' && !riderHistoryCustomDate ? 'active' : ''}" data-rpreset="week">This Week</button>
      </div>
      <div class="history-custom-date">
        <label for="riderHistoryDateInput">Specific date:</label>
        <input type="date" id="riderHistoryDateInput" value="${riderHistoryCustomDate || ''}">
      </div>
    </div>
    <div class="history-summary-bar">
      <div class="history-summary-card">
        <small>Completed Deliveries</small>
        <b>${runs} run${runs === 1 ? '' : 's'}</b>
      </div>
      <div class="history-summary-card">
        <small>Gallons Delivered</small>
        <b>${gallons} gal</b>
      </div>
      <div class="history-summary-card">
        <small>Rider Commission (₱10/gal)</small>
        <b style="color:#0f766e">${peso(commission)}</b>
      </div>
      <div class="history-summary-card">
        <small>Total COD Collected</small>
        <b>${peso(collected)}</b>
      </div>
    </div>
  `;
}

function renderRiderList(orders, filter, mode){
  if(!orders.length){
    const msgs = {
      all: { title: "No active deliveries today", desc: "No assigned delivery orders currently active for today." },
      ready: { title: "No orders ready today", desc: "No completed refills are currently waiting at the station for pickup today." },
      out: { title: "No orders out for delivery today", desc: "You do not have any deliveries currently in transit today." },
      completed: { title: "No completed deliveries found", desc: "No delivered water orders match the selected date filter." }
    };
    const m = msgs[filter] || msgs.all;
    return `<div class="filter-empty-state">
      <div class="empty-icon">${ico("truck")}</div>
      <h4>${m.title}</h4>
      <p>${m.desc}</p>
    </div>`;
  }
  return orders.map((o,i)=>row(o,i,mode)).join('');
}

function riderTabsHtml(sourceOrders){
  const todayActive = sourceOrders.filter(o=>isOrderToday(o.date)&&o.status!=='Delivered'&&o.status!=='Completed').length;
  const readyCount = sourceOrders.filter(o=>isOrderToday(o.date)&&o.status==='Ready').length;
  const outCount = sourceOrders.filter(o=>isOrderToday(o.date)&&o.status==='Out for Delivery').length;
  const compCount = sourceOrders.filter(o=>o.status==='Delivered'||o.status==='Completed').length;
  return `<div class="filter-tabs" id="riderFilterTabs">
    <button class="filter-tab ${riderActiveFilter==='all'?'active':''}" type="button" data-rfilter="all">All Active (Today) <span class="tab-badge">${todayActive}</span></button>
    <button class="filter-tab ${riderActiveFilter==='ready'?'active':''}" type="button" data-rfilter="ready">Ready <span class="tab-badge count-blue">${readyCount}</span></button>
    <button class="filter-tab ${riderActiveFilter==='out'?'active':''}" type="button" data-rfilter="out">Out for Delivery <span class="tab-badge count-amber">${outCount}</span></button>
    <button class="filter-tab ${riderActiveFilter==='completed'?'active':''}" type="button" data-rfilter="completed">Completed History <span class="tab-badge count-green">${compCount}</span></button>
  </div>`;
}

function bindRiderHistoryControls(sourceOrders, mode){
  const bar = $('riderHistoryFilterBar');
  if(!bar) return;
  bar.querySelectorAll('[data-rpreset]').forEach(btn => {
    btn.onclick = () => {
      riderHistoryPreset = btn.dataset.rpreset;
      riderHistoryCustomDate = '';
      updateRiderListView(sourceOrders, mode);
    };
  });
  const dateInp = $('riderHistoryDateInput');
  if(dateInp){
    dateInp.onchange = () => {
      riderHistoryCustomDate = dateInp.value;
      riderHistoryPreset = '';
      updateRiderListView(sourceOrders, mode);
    };
  }
}

function updateRiderListView(sourceOrders, mode){
  const filtered = filterRiderOrders(sourceOrders, riderActiveFilter);
  const container = $('riderHistoryHeaderContainer');
  if(container) container.innerHTML = riderActiveFilter === 'completed' ? renderRiderHistoryHeader(filtered) : '';
  $('rList').innerHTML = renderRiderList(filtered, riderActiveFilter, mode);
  bindRiderHistoryControls(sourceOrders, mode);
}

function bindRiderFilterTabs(sourceOrders, mode){
  document.querySelectorAll('#riderFilterTabs .filter-tab').forEach(tab=>{
    tab.onclick=()=>{
      riderActiveFilter=tab.dataset.rfilter;
      document.querySelectorAll('#riderFilterTabs .filter-tab').forEach(t=>t.classList.toggle('active', t===tab));
      updateRiderListView(sourceOrders, mode);
    };
  });
  bindRiderHistoryControls(sourceOrders, mode);
}

function render(){
  try {
    const k=KIND[page],all=R.orders(),mine=all.filter(o=>o.mine);
    if(k==='profile')return renderProfile();
    if(k==='dash'){
      const source=all;
      const filtered=filterRiderOrders(source, riderActiveFilter);
      const headerHtml = riderActiveFilter === 'completed' ? renderRiderHistoryHeader(filtered) : '';
      $('rView').innerHTML=stats()+`<section class="card"><div class="card-head"><div><h3>Delivery Dispatch &amp; Route</h3><p class="hint">View today's assigned deliveries or review past completed history.</p></div><span class="pill blue">${source.filter(o=>isOrderToday(o.date)&&!['Delivered','Completed'].includes(normalizeRiderStatus(o.status))).length} active today</span></div>
        ${riderTabsHtml(source)}
        <div id="riderHistoryHeaderContainer">${headerHtml}</div>
        <div class="list" id="rList">${renderRiderList(filtered, riderActiveFilter, 'dash')}</div></section>`+note;
      bindRiderFilterTabs(source, 'dash');
    }else if(k==='assigned'){
      const source=all;
      const filtered=filterRiderOrders(source, riderActiveFilter);
      const headerHtml = riderActiveFilter === 'completed' ? renderRiderHistoryHeader(filtered) : '';
      $('rView').innerHTML=containerReturnCards(R.get('mwrs_container_returns',[]),E)+borrowedContainerReturnCards(R.get('mwrs_borrowed_logs',[]),R.get('mwrs_container_returns',[]),E)+`<section class="card"><div class="card-head"><div><h3>Assigned &amp; Available Deliveries</h3><p class="hint">Review today's assigned deliveries and available ready orders.</p></div><span class="pill blue">${all.filter(o=>o.mine&&isOrderToday(o.date)).length} assigned today</span></div>
        ${riderTabsHtml(source)}
        <div id="riderHistoryHeaderContainer">${headerHtml}</div>
        <div class="list" id="rList">${renderRiderList(filtered, riderActiveFilter, 'assigned')}</div></section>`+note;
      bindRiderFilterTabs(source, 'assigned');
    }else{
      riderActiveFilter = 'completed';
      const source=mine.filter(o=>o.status==='Delivered'||o.status==='Completed');
      const filtered=filterRiderOrders(source, 'completed');
      const headerHtml = renderRiderHistoryHeader(filtered);
      $('rView').innerHTML=stats()+`<section class="card"><div class="card-head"><div><h3>Delivery History &amp; Reconciliation</h3><p class="hint">Review past completed deliveries, gallons delivered, and accrued commissions.</p></div><span class="pill green">${source.length} total completed</span></div>
        <div id="riderHistoryHeaderContainer">${headerHtml}</div>
        <div class="list" id="rList">${renderRiderList(filtered, 'completed', 'history')}</div></section>`+note;
      bindRiderHistoryControls(source, 'history');
    }
  } catch (err) {
    console.error("Rider render error:", err);
    const view = $('rView');
    if (view) {
      view.innerHTML = `<div class="card" style="padding:28px 20px;text-align:center">
        <div style="font-size:32px;margin-bottom:8px">⚠️</div>
        <h3 style="margin-bottom:6px">Unable to display deliveries</h3>
        <p style="color:var(--muted);font-size:13px">${E(err.message || 'An error occurred while loading.')}</p>
        <a class="btn primary" style="margin-top:14px" href="#dashboard">Return to Dashboard</a>
      </div>`;
    }
  }
}

$('rView').addEventListener('click',async event=>{
  const button=event.target.closest('[data-mark-container-return]');
  if(button){
    button.disabled=true;
    try{
      await mwrsRequest(`/staff/container-return-requests/${button.dataset.markContainerReturn}/returned`,{method:'PATCH'});
      await refreshRiderDeliveries();
      R.toast('Container return confirmed and inventory updated.');
    }catch(error){
      button.disabled=false;
      R.toast(error.message);
    }
    return;
  }
  const borrowedButton=event.target.closest('[data-mark-borrowed-return]');
  if(borrowedButton){
    borrowedButton.disabled=true;
    try{
      await mwrsRequest(`/staff/borrowed-containers/${borrowedButton.dataset.markBorrowedReturn}/return`,{method:'PATCH'});
      await refreshRiderDeliveries();
      R.toast('Borrowed container marked returned; inventory updated.');
    }catch(error){
      borrowedButton.disabled=false;
      R.toast(error.message);
    }
  }
});

document.addEventListener('click',async e=>{
  if(e.target.closest('[data-close]'))$('rDlg').close();
  const mv=e.target.closest('[data-move]'),vw=e.target.closest('[data-view]');
  if(mv){const o=R.orders().find(x=>x.id===mv.dataset.move);if(!o)return;
    const status=o.status==='Ready'?'Out for Delivery':'Delivered';
    mv.disabled=true;
    try{
      await mwrsRequest(`/rider/deliveries/${o.id}/status`,{method:'PATCH',body:{status}});
      await refreshRiderDeliveries();
      const qty = o.quantity || 1;
      const isDeliv = isDeliveryOrder(o);
      const earned = isDeliv ? (qty * COMMISSION_RATE) : 0;
      R.toast(status==='Delivered'?`#${o.code||o.id} delivered · ₱${earned}.00 commission earned (${qty} gal × ₱10)`:`#${o.code||o.id} is now ${status}`);
    }catch(error){mv.disabled=false;R.toast(error.message)}
  }
  if(vw){const o=R.orders().find(x=>x.id===vw.dataset.view);
    if(!o)return;
    const qty = o.quantity || 1;
    const isDeliv = isDeliveryOrder(o);
    const com = isDeliv ? (qty * COMMISSION_RATE) : 0;
    const d=$('rDlg');d.innerHTML=`<h3>Order #${E(o.code||o.id)}</h3><dl>
      <dt>Customer</dt><dd>${E(o.customer)}</dd>
      <dt>Phone</dt><dd>${E(o.phone)}</dd>
      <dt>Address</dt><dd>${E(o.address)} ${o.map_url ? `<a href="${E(o.map_url)}" target="_blank" rel="noopener noreferrer" style="margin-left:8px;font-size:12px;color:#14739e;font-weight:600">📍 View on Google Maps ↗</a>` : ''}</dd>
      <dt>Items</dt><dd>${E(o.items)} (${qty} gal)</dd>
      <dt>Rider commission</dt><dd><b style="color:#027a48">₱${com}.00</b> ${isDeliv ? '(₱10.00 / delivered gallon)' : '(Store pickup - no delivery commission)'}</dd>
      <dt>Payment method</dt><dd>${E(o.payment_method || o.pay || 'Cash on Delivery')} ${o.payment_ref ? `(Ref: ${E(o.payment_ref)})` : ''}</dd>
      <dt>${o.payment_status ? 'Payment status' : 'Amount to collect (COD)'}</dt><dd><b style="font-size:16px;color:${o.payment_status ? '#027a48' : '#14739e'}">${o.type==='Walk-in'&&o.payment_status ? 'Paid in Store' : o.payment_status ? 'Paid (₱0 to collect)' : `₱${o.total}`}</b> (${E(o.pay)})</dd>
      <dt>Order type</dt><dd>${E(o.source || o.type)} · ${isDeliveryOrder(o) ? 'Home delivery' : 'Store pickup'}</dd>
      <dt>Status</dt><dd>${statusPill(o.status)}</dd>
      ${o.date ? `<dt>Order date</dt><dd>${new Date(o.date).toLocaleString()}</dd>` : ''}
    </dl>
    <div class="row"><button class="btn primary" data-close>Close</button></div>`;d.showModal()}
});

function renderProfile(){
  const u=R.user(),av=renderAvatarHtml(u.name, u.photo || u.photo_url);
  $('rView').innerHTML=`<div class="w-grid"><section class="card"><div class="card-head"><div><h3>My profile</h3><p class="hint">Set up and update your photo and personal account information.</p></div><span class="pill blue">rider</span></div>
    <div class="photo-box"><div class="big-av" id="pv">${av}</div><div><b style="font-size:12px;color:var(--head)">Profile picture</b><p class="hint" style="margin:2px 0 8px">Upload a clear square photo so station staff can identify you.</p>
    <label class="btn" for="photo" style="height:30px">Choose photo</label><input type="file" id="photo" accept="image/*" hidden></div></div>
    <div class="form-grid"><div class="field"><label for="n">Full name</label><input id="n" value="${E(u.name)}"></div><div class="field"><label for="e">Email address</label><input id="e" type="email" value="${E(u.email)}"></div>
    <div class="field"><label for="p">Contact number</label><input id="p" inputmode="tel" value="${E(u.phone)}"></div><div class="field"><label for="a">Home address</label><input id="a" value="${E(u.address)}"></div></div>
    <button class="btn primary" id="save" style="margin-top:18px">Save profile changes</button></section>
    <aside class="card profile-card"><div class="big-av">${av}</div><h3>${E(u.name)}</h3><p class="hint">Rider account</p><span class="pill green">Active</span>
    <dl><dt>Member email</dt><dd>${E(u.email)}</dd><dt>Contact number</dt><dd>${E(u.phone)}</dd></dl></aside></div>`;
  let photo=u.photo || u.photo_url || "";
  let photoFile=null;
  $('photo').onchange=ev=>{const f=ev.target.files[0];if(!f)return;if(f.size>5*1024*1024)return R.toast('Choose a photo under 5 MB');
    photoFile=f;photo=URL.createObjectURL(f);$('pv').innerHTML=`<img src="${photo}" alt="">`};
  $('save').onclick=async()=>{
    const name=$('n').value.trim();if(!name)return R.toast('Name is required');
    const saveBtn=$('save');saveBtn.disabled=true;saveBtn.textContent='Saving...';
    try{
      let user=await mwrsRequest('/profile',{method:'PUT',body:{full_name:name,email:$('e').value.trim(),phone:$('p').value.trim(),address:$('a').value.trim()}});
      if(photoFile){
        user=await mwrsUpload('/profile/photo',photoFile);
        photo=user.photo_url||user.photo||photo;
        photoFile=null;
      }
      cacheAuthenticatedUser(user);
      const savedPhoto=user.photo_url||user.photo||photo||'';
      R.set('mwrs_user_rider',{...R.user(),id:user.id,full_name:user.full_name,name:user.full_name,email:user.email,phone:user.phone||'',address:user.address||'',photo_url:savedPhoto,photo:savedPhoto,role:user.role});
      R.toast('Profile saved');
      shell();
      renderProfile();
    }catch(x){R.toast(x.message||'Error saving profile')}
    finally{saveBtn.disabled=false;saveBtn.textContent='Save profile changes'}
  };
}

/* Log out: invalidate the server session before leaving the portal. */
$('rSidebar').addEventListener('click',e=>{if(e.target.closest('[data-logout]')){e.preventDefault();logoutMWRS()}});

/* ---- router (location.hash) ---- */
function route(){
  const h=location.hash.replace('#','');
  page=TITLES[h]?h:'dashboard';
  currentRiderPage=page;
  if($('rDlg').open)$('rDlg').close();
  shell();render();window.scrollTo(0,0);
}

async function syncRiderProfile() {
  try {
    const profile = await mwrsRequest('/profile');
    if (profile) {
      cacheAuthenticatedUser(profile);
      const photo = profile.photo_url || profile.photo || '';
      R.set('mwrs_user_rider', {
        ...R.user(),
        id: profile.id,
        full_name: profile.full_name || profile.name,
        name: profile.full_name || profile.name,
        email: profile.email,
        phone: profile.phone || '',
        address: profile.address || '',
        photo_url: photo,
        photo: photo,
        role: profile.role
      });
      shell();
      if (currentRiderPage === 'profile') renderProfile();
    }
  } catch (e) {}
}

document.addEventListener('mwrs:damage-report-saved',()=>refreshRiderDeliveries(false));
window.addEventListener('hashchange',route);
route();
syncRiderProfile();
refreshRiderDeliveries(true);
setInterval(()=>{if(document.visibilityState==='visible')refreshRiderDeliveries()},10000);

})();