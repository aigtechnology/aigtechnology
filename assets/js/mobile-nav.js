import { fetchCustomerSessionStatus, getSitePrefix } from "./purchase-verification.js?v=20261127-mobile-ui";

const NAV_ICONS = {
  home: '<svg class="mobile-bottom-nav__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5"/></svg>',
  shop: '<svg class="mobile-bottom-nav__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9l1.5-5h15L21 9"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8"/><path d="M9 21v-5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v5"/></svg>',
  services: '<svg class="mobile-bottom-nav__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4l-6.6 6.6a1.4 1.4 0 0 0 2 2l6.6-6.6a4 4 0 0 0 5.4-5.4l-2.3 2.3-2.2-2.2 2.5-2.1Z"/></svg>',
  orders: '<svg class="mobile-bottom-nav__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h14v18l-2.3-1.5L14.3 21 12 19.5 9.7 21l-2.4-1.5L5 21V3Z"/><path d="M9 8h6"/><path d="M9 12h6"/><path d="M9 16h4"/></svg>',
  account: '<svg class="mobile-bottom-nav__icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-3.5 3.6-6 8-6s8 2.5 8 6"/></svg>'
};

let sessionCheckPromise = null;
let cachedSession = null;

export function getCustomerSessionOnce(forceRefresh = false) {
  if (forceRefresh || !sessionCheckPromise) {
    sessionCheckPromise = fetchCustomerSessionStatus().then(result => {
      cachedSession = result;
      return result;
    });
  }
  return sessionCheckPromise;
}

export function detectActiveMobileTab() {
  const path = location.pathname.toLowerCase();
  const page = path.split("/").pop() || "index.html";
  const params = new URLSearchParams(location.search);
  const tab = (params.get("tab") || "").toLowerCase();
  const hash = location.hash.toLowerCase();
  const returnTarget = (params.get("return") || "").toLowerCase();

  if (page === "" || page === "index.html") return "home";
  if (page === "products.html" || page === "product.html" || page === "cart.html" || page === "checkout.html") return "shop";
  if (page === "services.html") return "services";
  if (page === "order-confirmation.html") return "orders";
  if (page === "customer-account.html") {
    return tab === "orders" || hash === "#orders" || hash === "#orders-panel" ? "orders" : "account";
  }
  if (page === "customer-login.html") {
    return returnTarget.includes("orders") ? "orders" : "account";
  }
  return "";
}

export function setMobileNavActive(tabName) {
  const nav = document.querySelector(".mobile-bottom-nav");
  if (!nav) return;
  nav.querySelectorAll("[data-mobile-tab]").forEach(item => {
    const active = item.dataset.mobileTab === tabName;
    item.classList.toggle("is-active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}

export function initMobileBottomNav({ onNavigateTab } = {}) {
  const prefix = getSitePrefix();
  const existing = document.querySelector(".mobile-bottom-nav");
  if (existing) {
    setMobileNavActive(detectActiveMobileTab());
    return existing;
  }

  const nav = document.createElement("nav");
  nav.className = "mobile-bottom-nav";
  nav.setAttribute("aria-label", "Mobile bottom navigation");

  const items = [
    { id: "home", label: "Home", href: `${prefix}index.html`, authRequired: false },
    { id: "shop", label: "Shop", href: `${prefix}products.html`, authRequired: false },
    { id: "services", label: "Services", href: `${prefix}services.html`, authRequired: false },
    { id: "orders", label: "Orders", href: `${prefix}customer-account.html?tab=orders`, returnTarget: "customer-account.html?tab=orders", authRequired: true },
    { id: "account", label: "Account", href: `${prefix}customer-account.html`, returnTarget: "customer-account.html", authRequired: true }
  ];

  nav.innerHTML = items.map(item =>
    `<a href="${item.href}" data-mobile-tab="${item.id}"${item.authRequired ? ' data-auth-required="true"' : ""}>${NAV_ICONS[item.id]}<small>${item.label}</small></a>`
  ).join("");

  document.body.append(nav);
  setMobileNavActive(detectActiveMobileTab());

  // Start non-blocking session check so Orders/Account clicks know auth state without console 401 errors.
  getCustomerSessionOnce();

  const currentPage = location.pathname.split("/").pop() || "index.html";
  nav.querySelectorAll('a[data-auth-required="true"]').forEach(link => {
    link.addEventListener("click", async event => {
      const tabId = link.dataset.mobileTab;
      const item = items.find(entry => entry.id === tabId);
      if (!item) return;

      // On customer-account.html itself, allow seamless tab switching if handler provided
      if (currentPage === "customer-account.html" && typeof onNavigateTab === "function") {
        event.preventDefault();
        onNavigateTab(tabId);
        return;
      }

      event.preventDefault();
      const session = cachedSession ?? await getCustomerSessionOnce();
      if (session?.authenticated) {
        if (currentPage === "customer-account.html") {
          setMobileNavActive(tabId);
        }
        window.location.href = item.href;
        return;
      }

      const loginUrl = `${prefix}customer-login.html?return=${encodeURIComponent(item.returnTarget)}`;
      window.location.href = loginUrl;
    });
  });

  return nav;
}
