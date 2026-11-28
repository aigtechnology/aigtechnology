import {
  clearVerifiedPurchase,
  fillCopyrightYear
} from "./purchase-verification.js?v=20261127-mobile-ui";
import { API_BASE_URL } from "./api-config.js?v=20261117-customer-account";
import { signOut as firebaseSignOut } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { auth } from "./firebase-client.js";
import { getPublicSettings } from "./firestore.js?v=20261025-retailer";
import { initMobileBottomNav, setMobileNavActive } from "./mobile-nav.js?v=20261127-mobile-ui";
import {
  SessionExpiredError,
  createSavedAddress,
  deleteSavedAddress,
  formatAddressSummary,
  listSavedAddresses,
  setDefaultSavedAddress,
  updateSavedAddress,
  validateAddressFields,
  validateSavedAddressForShipping
} from "./address-book.js?v=20261128-checkout-ux";

const LOGIN_PAGE = "customer-login.html";
const profileName = document.querySelector("#customer-phone-display");
const profileMobile = document.querySelector("#customer-mobile-line");
const profileEmail = document.querySelector("#customer-email-line");
const profilePill = document.querySelector("#customer-verified-pill");
const profilePurchaseNowBtn = document.querySelector("#profile-purchase-now-btn");
const servicesSubtitle = document.querySelector("#services-panel-subtitle");
const servicesActions = document.querySelector("#services-panel-actions");
const avatarEl = document.querySelector("#customer-avatar");
const purchaseStatus = document.querySelector("#purchase-status");
const purchaseSource = document.querySelector("#purchase-source");
const purchaseList = document.querySelector("#purchase-records");
const serviceList = document.querySelector("#service-request-records");
const signOutButton = document.querySelector("#customer-sign-out");
const mobileLogoutButton = document.querySelector("#mobile-logout-btn");
const accountBackButton = document.querySelector("#account-back-btn");
const headerTitle = document.querySelector("#account-header-title");
const statOnline = document.querySelector("#stat-online-orders");
const statStore = document.querySelector("#stat-store-invoices");
const statTotal = document.querySelector("#stat-total-linked");

const invoiceModal = document.querySelector("#invoice-modal");
const invoiceModalTitle = document.querySelector("#invoice-modal-title");
const invoiceModalContent = document.querySelector("#invoice-modal-content");
const invoicePrintBtn = document.querySelector("#invoice-print-btn");
const invoiceDownloadBtn = document.querySelector("#invoice-download-btn");

const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const isMobileViewport = () => window.matchMedia("(max-width: 760px)").matches;

let accountData = null;
let currentFilter = "all";
let currentSection = "overview";
let activeInvoiceHtml = "";
let activeInvoiceFilename = "AIG-Invoice.html";

const SECTION_TITLES = {
  overview: "My Account",
  orders: "Orders & Tracking",
  services: "Service & Repair",
  addresses: "Saved Addresses",
  support: "Customer Support",
  store: "Ahmedabad Store"
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
}

function formatAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && value !== null && value !== "" ? currency.format(amount) : "Not recorded";
}

function formatDate(value) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not recorded"
    : date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function displayEmail(email) {
  const clean = String(email || "").trim();
  if (!clean || /@(guest|google)\.aigtechnology\.local$/i.test(clean)) return "Email not linked yet";
  return clean;
}

function getInitials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  return parts.slice(0, 2).map(part => part[0].toUpperCase()).join("");
}

function statusTone(status) {
  const lower = String(status || "").toLowerCase();
  if (/delivered|completed|under warranty|captured/.test(lower)) return "success";
  if (/cancelled|failed|rejected|expired|refunded/.test(lower)) return "danger";
  return "info";
}

function buildOnlineInvoiceHtml(order) {
  const isIntraState = order.tax_regime === "CGST_SGST";
  const billingAddr = order.billing_address || order.shipping_address || {};
  const shippingAddr = order.shipping_address || {};
  const invoiceRef = order.invoice_number || order.order_id;
  const taxRows = isIntraState
    ? `<div><span>CGST</span><strong>${escapeHtml(formatAmount(order.cgst_amount ?? 0))}</strong></div>
       <div><span>SGST</span><strong>${escapeHtml(formatAmount(order.sgst_amount ?? 0))}</strong></div>`
    : `<div><span>IGST</span><strong>${escapeHtml(formatAmount(order.igst_amount ?? 0))}</strong></div>`;

  return `<article class="tax-invoice">
    <div class="tax-invoice__header">
      <div>
        <p class="eyebrow">${order.payment_status === "Captured" ? "Tax Invoice" : "Order Summary"}</p>
        <h2>${escapeHtml(invoiceRef)}</h2>
        <p class="purchase-meta">Order ID: ${escapeHtml(order.order_id)} · Date: ${escapeHtml(formatDate(order.order_date))}</p>
      </div>
    </div>
    <div class="tax-invoice__parties">
      <div>
        <h3>Seller</h3>
        <p><strong>${escapeHtml(order.seller_name || "AIG TECHNOLOGY")}</strong><br>${escapeHtml(order.seller_address || "")}<br>State: ${escapeHtml(order.seller_state || "Gujarat")}${order.seller_gstin ? `<br><strong>GSTIN:</strong> ${escapeHtml(order.seller_gstin)}` : ""}</p>
      </div>
      <div>
        <h3>Bill To / Place of Supply</h3>
        <p><strong>${escapeHtml(order.customer || "")}</strong>${order.customer_gstin ? `<br><strong>Customer GSTIN:</strong> ${escapeHtml(order.customer_gstin)}` : ""}<br>${escapeHtml(billingAddr.line1 || "")}${billingAddr.line2 ? `<br>${escapeHtml(billingAddr.line2)}` : ""}<br>${escapeHtml(billingAddr.city || "")}, ${escapeHtml(billingAddr.state || "")} ${escapeHtml(billingAddr.postal_code || "")}<br><strong>Place of supply:</strong> ${escapeHtml(order.place_of_supply_state || billingAddr.state || "—")} (${isIntraState ? "Intra-state: CGST + SGST" : "Inter-state: IGST"})</p>
      </div>
    </div>
    <div class="table-wrap">
      <table class="invoice-table">
        <thead>
          <tr><th>Product / SKU</th><th>Qty</th><th>Base</th><th>Taxable</th><th>GST</th><th>Total</th></tr>
        </thead>
        <tbody>
          ${(order.items || []).map(item => {
            const specs = [item.selected_processor, item.selected_ram, item.selected_storage].filter(Boolean).join(" · ");
            return `<tr>
              <td><strong>${escapeHtml(item.name)}</strong><br><small>SKU: ${escapeHtml(item.purchased_sku || item.sku)}${specs ? ` · ${escapeHtml(specs)}` : ""}${item.hsn_code ? ` · HSN: ${escapeHtml(item.hsn_code)}` : ""}</small></td>
              <td>${escapeHtml(item.quantity)}</td>
              <td>${escapeHtml(formatAmount(item.base_price ?? item.base_unit_price ?? item.unit_price))}</td>
              <td>${escapeHtml(formatAmount(item.taxable_value ?? item.subtotal))}</td>
              <td>${escapeHtml(String(Number(item.gst_rate ?? 0)))}% (${escapeHtml(formatAmount(item.gst_amount ?? 0))})<br><small>${isIntraState ? `CGST ${escapeHtml(formatAmount(item.cgst_amount ?? 0))} + SGST ${escapeHtml(formatAmount(item.sgst_amount ?? 0))}` : `IGST ${escapeHtml(formatAmount(item.igst_amount ?? 0))}`}</small></td>
              <td><strong>${escapeHtml(formatAmount(item.subtotal))}</strong></td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>
    </div>
    <div class="price-breakdown tax-invoice__totals">
      <div><span>Base Price (Taxable Value)</span><strong>${escapeHtml(formatAmount(order.base_subtotal ?? order.subtotal))}</strong></div>
      <div><span>Total GST</span><strong>${escapeHtml(formatAmount(order.gst_amount ?? 0))}</strong></div>
      ${Number(order.gst_amount ?? 0) > 0 ? taxRows : ""}
      <div><span>Subtotal Including GST</span><strong>${escapeHtml(formatAmount(order.subtotal))}</strong></div>
      <div><span>Shipping Charges</span><strong>${escapeHtml(formatAmount(order.delivery_charge ?? 0))}</strong></div>
      <div class="price-breakdown__total"><span>Grand Total</span><strong>${escapeHtml(formatAmount(order.total_amount))}</strong></div>
    </div>
    ${shippingAddr.line1 ? `<p class="purchase-meta" style="margin-top:14px"><strong>Delivery Address:</strong> ${escapeHtml([shippingAddr.line1, shippingAddr.line2, shippingAddr.city, shippingAddr.state, shippingAddr.postal_code].filter(Boolean).join(", "))}</p>` : ""}
  </article>`;
}

function buildStoreReceiptHtml(record) {
  const products = Array.isArray(record.products) ? record.products : [];
  return `<article class="tax-invoice">
    <div class="tax-invoice__header">
      <div>
        <p class="eyebrow">Store Purchase Receipt · ${escapeHtml(record.invoice_type || "STORE")}</p>
        <h2>Invoice ${escapeHtml(record.reference)}</h2>
        <p class="purchase-meta">Purchase Date: ${escapeHtml(formatDate(record.purchase_date))} · Warranty: ${escapeHtml(record.warranty_status || "Recorded")}</p>
      </div>
    </div>
    <div class="tax-invoice__parties">
      <div>
        <h3>Seller</h3>
        <p><strong>AIG TECHNOLOGY</strong><br>G6, Gayatri Complex, Near Jaymala AMTS Bus Stop, Jaymala Cross Road, Isanpur, Ahmedabad, Gujarat 382443, India</p>
      </div>
      <div>
        <h3>Customer</h3>
        <p><strong>${escapeHtml(record.customer_name || "Store Customer")}</strong><br>Mobile: ${escapeHtml(record.mobile || "")}${record.email ? `<br>Email: ${escapeHtml(record.email)}` : ""}</p>
      </div>
    </div>
    <div class="table-wrap">
      <table class="invoice-table">
        <thead>
          <tr><th>Product</th><th>Model / Serial</th><th>Warranty</th><th>Amount</th></tr>
        </thead>
        <tbody>
          ${products.map(p => `<tr>
            <td><strong>${escapeHtml(p.name || "Product")}</strong></td>
            <td>${escapeHtml([p.model, p.serial_number ? `S/N: ${p.serial_number}` : ""].filter(Boolean).join(" · ") || "—")}</td>
            <td>${Number(p.warranty_months) > 0 ? `${escapeHtml(p.warranty_months)} month(s)` : "N/A"}</td>
            <td><strong>${escapeHtml(formatAmount(p.invoice_amount))}</strong></td>
          </tr>`).join("")}
        </tbody>
      </table>
    </div>
  </article>`;
}

function openInvoiceModal(title, innerHtml, filename) {
  if (!invoiceModal || !invoiceModalContent) return;
  activeInvoiceHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)} | AIG TECHNOLOGY</title><style>body{font-family:Inter,system-ui,sans-serif;color:#101114;padding:24px;max-width:860px;margin:auto}table{width:100%;border-collapse:collapse;margin:14px 0}th,td{padding:9px;border-bottom:1px solid #dfe7ef;text-align:left;font-size:14px}th{background:#f5f9fc;color:#173d8f}.tax-invoice__parties{display:grid;grid-template-columns:1fr 1fr;gap:16px;padding:14px;background:#f5f9fc;border:1px solid #dfe7ef;border-radius:8px;margin:14px 0}.price-breakdown>div{display:flex;justify-content:space-between;padding:5px 0}.price-breakdown__total{border-top:1px solid #dfe7ef;margin-top:8px;padding-top:8px;font-size:18px}</style></head><body>${innerHtml}</body></html>`;
  activeInvoiceFilename = filename;
  if (invoiceModalTitle) invoiceModalTitle.textContent = title;
  invoiceModalContent.innerHTML = innerHtml;
  invoiceModal.hidden = false;
  document.body.style.overflow = "hidden";
}

function closeInvoiceModal() {
  if (!invoiceModal) return;
  invoiceModal.hidden = true;
  document.body.style.overflow = "";
}

function renderOrderCard(order, index) {
  const row = document.createElement("li");
  row.className = "purchase-record account-order-card";

  const isIntra = order.tax_regime === "CGST_SGST";
  const gstText = Number(order.gst_amount || 0) > 0
    ? `${formatAmount(order.gst_amount)} (${isIntra ? `CGST ${formatAmount(order.cgst_amount)} + SGST ${formatAmount(order.sgst_amount)}` : `IGST ${formatAmount(order.igst_amount)}`})`
    : formatAmount(0);

  const head = document.createElement("div");
  head.className = "account-order-card__head";
  const title = document.createElement("p");
  title.className = "purchase-record__title";
  title.textContent = `${index + 1}. Order ${order.order_id}`;
  const badge = document.createElement("span");
  badge.className = `account-status-badge account-status-badge--${statusTone(order.status || "Order Placed")}`;
  badge.textContent = order.status || "Order Placed";
  head.append(title, badge);
  row.append(head);

  const meta = document.createElement("dl");
  meta.className = "purchase-record__meta";
  [
    ["Invoice", order.invoice_number || order.order_id],
    ["Products", (order.items || []).map(item => {
      const specs = [item.selected_processor, item.selected_ram, item.selected_storage].filter(Boolean).join(", ");
      return `${item.name} [SKU: ${item.purchased_sku || item.sku}${specs ? ` · ${specs}` : ""}] × ${item.quantity} (Base ${formatAmount(item.taxable_value ?? item.subtotal)} + GST ${Number(item.gst_rate || 0)}%)`;
    }).join("; ")],
    ["Purchase date", formatDate(order.order_date)],
    ["Payment", order.payment_status],
    ["Base Price (Taxable)", formatAmount(order.base_subtotal ?? order.subtotal)],
    ["GST", gstText],
    ["Shipping Charges", formatAmount(order.delivery_charge || 0)],
    ["Grand Total", formatAmount(order.total_amount)],
    ["Dispatch date", formatDate(order.actual_dispatch_date || order.dispatch_date)],
    ["Estimated delivery", formatDate(order.estimated_delivery_date)],
    ["Shipment", order.tracking_number ? `${order.carrier || "Courier"} · ${order.tracking_number}` : "Tracking details will appear once dispatched."]
  ].forEach(([label, value]) => {
    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");
    description.textContent = value || "Not recorded";
    meta.append(term, description);
  });
  row.append(meta);

  const actions = document.createElement("div");
  actions.className = "account-order-card__actions";

  const invoiceBtn = document.createElement("button");
  invoiceBtn.type = "button";
  invoiceBtn.className = "button button-small";
  invoiceBtn.textContent = "Download Invoice";
  invoiceBtn.addEventListener("click", () => {
    const invNo = order.invoice_number || order.order_id;
    openInvoiceModal(`Tax Invoice ${invNo}`, buildOnlineInvoiceHtml(order), `Invoice-${String(invNo).replace(/[^\w.-]+/g, "_")}.html`);
  });
  actions.append(invoiceBtn);

  if (order.tracking_url && /^https?:\/\//i.test(order.tracking_url)) {
    const trackLink = document.createElement("a");
    trackLink.className = "button button-secondary button-small";
    trackLink.href = order.tracking_url;
    trackLink.target = "_blank";
    trackLink.rel = "noopener noreferrer";
    trackLink.textContent = "Track Shipment";
    actions.append(trackLink);
  }

  row.append(actions);
  return row;
}

function renderOfflineCard(record, index) {
  const row = document.createElement("li");
  row.className = "purchase-record account-order-card";

  const head = document.createElement("div");
  head.className = "account-order-card__head";
  const title = document.createElement("p");
  title.className = "purchase-record__title";
  title.textContent = `Store Invoice ${record.reference}`;
  const badge = document.createElement("span");
  badge.className = `account-status-badge account-status-badge--${statusTone(record.warranty_status)}`;
  badge.textContent = record.warranty_status || "Recorded";
  head.append(title, badge);
  row.append(head);

  const product = Array.isArray(record.products) && record.products[0] ? record.products[0] : {};
  const meta = document.createElement("dl");
  meta.className = "purchase-record__meta";
  [
    ["Product", product.name || "Store Purchase"],
    ["Bill Type", record.invoice_type || "STORE"],
    ["Purchase Date", formatDate(record.purchase_date)],
    ["Model", product.model],
    ["Serial Number", product.serial_number],
    ["Warranty", Number(product.warranty_months) > 0 ? `${product.warranty_months} month(s)` : ""],
    ["Invoice Amount", product.invoice_amount !== undefined ? formatAmount(product.invoice_amount) : ""]
  ].filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== "").forEach(([label, value]) => {
    const term = document.createElement("dt");
    term.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = String(value);
    meta.append(term, dd);
  });
  row.append(meta);

  const actions = document.createElement("div");
  actions.className = "account-order-card__actions";
  const receiptBtn = document.createElement("button");
  receiptBtn.type = "button";
  receiptBtn.className = "button button-secondary button-small";
  receiptBtn.textContent = "View / Download Receipt";
  receiptBtn.addEventListener("click", () => {
    openInvoiceModal(`Store Invoice ${record.reference}`, buildStoreReceiptHtml(record), `Store-Invoice-${String(record.reference).replace(/[^\w.-]+/g, "_")}.html`);
  });
  actions.append(receiptBtn);
  row.append(actions);
  return row;
}

function renderFilteredPurchases() {
  if (!accountData || !purchaseList) return;
  const orders = Array.isArray(accountData.orders) ? accountData.orders : [];
  const offline = Array.isArray(accountData.offline_purchases) ? accountData.offline_purchases : [];

  const cards = [];
  if (currentFilter === "all" || currentFilter === "online") {
    orders.forEach((order, index) => cards.push(renderOrderCard(order, index)));
  }
  if (currentFilter === "all" || currentFilter === "store") {
    offline.forEach((record, index) => cards.push(renderOfflineCard(record, index)));
  }

  if (!cards.length) {
    const empty = document.createElement("li");
    empty.className = "empty-state account-empty-state";
    const msg = currentFilter === "online"
      ? "You don't have any online orders yet."
      : currentFilter === "store"
        ? "No store invoices are linked to this account yet."
        : "You haven't made a purchase from AIG Technology yet.";
    empty.innerHTML = `<p>${msg}</p>
      <div class="account-empty-cta">
        <a class="button button-small" href="products.html">Purchase Now</a>
        <a class="button button-secondary button-small" href="customer-login.html?verify=new">Verify Existing Bill</a>
      </div>`;
    purchaseList.replaceChildren(empty);
  } else {
    purchaseList.replaceChildren(...cards);
  }
}

function renderServiceRequests(account) {
  if (!serviceList) return;
  const requests = Array.isArray(account.service_requests) ? account.service_requests : [];
  if (!requests.length) {
    const empty = document.createElement("li");
    empty.className = "empty-state";
    empty.textContent = "No service or repair requests submitted yet.";
    serviceList.replaceChildren(empty);
    return;
  }

  serviceList.replaceChildren(...requests.map(sr => {
    const item = document.createElement("li");
    item.className = "purchase-record account-order-card";
    const head = document.createElement("div");
    head.className = "account-order-card__head";
    const title = document.createElement("p");
    title.className = "purchase-record__title";
    title.textContent = `${sr.reference_id} · ${sr.service_category}`;
    const badge = document.createElement("span");
    badge.className = `account-status-badge account-status-badge--${statusTone(sr.status)}`;
    badge.textContent = sr.status || "New Request";
    head.append(title, badge);
    item.append(head);

    const meta = document.createElement("dl");
    meta.className = "purchase-record__meta";
    [
      ["Device", [sr.device_type, sr.brand_model].filter(Boolean).join(" · ")],
      ["Purchase Ref", sr.purchase_reference],
      ["Submitted", formatDate(sr.created_at)],
      ["Issue", sr.problem_description]
    ].forEach(([label, value]) => {
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = value || "—";
      meta.append(dt, dd);
    });
    item.append(meta);
    return item;
  }));
}

function renderLinkedOrders(account) {
  accountData = account;
  const orders = Array.isArray(account.orders) ? account.orders : [];
  const offline = Array.isArray(account.offline_purchases) ? account.offline_purchases : [];
  const totalCount = orders.length + offline.length;

  const fullName = account.customer?.full_name || "AIG Customer";
  const mobile = account.customer?.phone || account.verified_mobile || "";
  const email = displayEmail(account.customer?.email);

  if (profileName) profileName.textContent = fullName;
  if (profileMobile) profileMobile.textContent = mobile ? `Mobile: +91 ${mobile.replace(/^\+?91/, "")}` : "Mobile: Add at checkout or verify a bill";
  if (profileEmail) profileEmail.textContent = email;
  if (profilePill) {
    profilePill.textContent = totalCount > 0 ? "Verified Customer" : "Account Active";
  }
  if (profilePurchaseNowBtn) {
    profilePurchaseNowBtn.hidden = totalCount > 0;
  }
  if (servicesSubtitle && servicesActions) {
    if (totalCount === 0) {
      servicesSubtitle.textContent = "Warranty-linked service and repair booking unlocks automatically after your first AIG Technology purchase.";
      servicesActions.innerHTML = `<a class="button button-small" href="products.html">Purchase Now</a>
        <a class="button button-secondary button-small" href="customer-login.html?verify=new">Verify Existing Bill</a>`;
    } else {
      servicesSubtitle.textContent = "Book computer diagnostics, repairs, or hardware upgrades for your verified purchases.";
      servicesActions.innerHTML = `<a class="button button-small" href="services.html#service-enquiry">Book Repair / Diagnostics</a>
        <a class="button button-secondary button-small" href="services.html?category=Hardware%20Upgrade#service-enquiry">Request Hardware Upgrade</a>`;
    }
  }
  if (avatarEl) {
    const initials = getInitials(fullName);
    if (initials) avatarEl.textContent = initials;
  }

  if (statOnline) statOnline.textContent = String(orders.length);
  if (statStore) statStore.textContent = String(offline.length);
  if (statTotal) statTotal.textContent = String(totalCount);

  if (purchaseStatus) {
    purchaseStatus.textContent = totalCount > 0
      ? `${totalCount} purchase record${totalCount === 1 ? "" : "s"} linked to this account.`
      : "No purchases linked yet. Explore desktops, CPUs, and accessories to place your first order.";
  }
  if (purchaseSource) {
    purchaseSource.textContent = [mobile ? `Registered mobile: ${mobile}` : "", email].filter(Boolean).join(" · ");
  }

  renderFilteredPurchases();
  renderServiceRequests(account);
  renderAccountAddresses(account.saved_addresses || []);
}

const addressListEl = document.querySelector("#account-address-list");
const addressForm = document.querySelector("#account-address-form");
const addressFormTitle = document.querySelector("#account-address-form-title");
const addressStatusEl = document.querySelector("#account-address-status");
const addAddressBtn = document.querySelector("#account-new-address-btn");
const cancelAddressBtn = document.querySelector("#account-address-cancel-btn");
let editingAccountAddressId = null;

function openAccountAddressForm(addr = null) {
  if (!addressForm) return;
  editingAccountAddressId = addr?.id ?? null;
  if (addressFormTitle) addressFormTitle.textContent = addr ? "Edit shipping address" : "Add shipping address";
  addressForm.elements.label.value = addr?.label || "Home";
  addressForm.elements.recipient_name.value = addr?.recipient_name || accountData?.customer?.full_name || "";
  addressForm.elements.recipient_phone.value = addr?.recipient_phone || accountData?.verified_mobile || "";
  addressForm.elements.line1.value = addr?.line1 || "";
  addressForm.elements.line2.value = addr?.line2 || "";
  addressForm.elements.city.value = addr?.city || "";
  addressForm.elements.state.value = addr?.state || "";
  addressForm.elements.postal_code.value = addr?.postal_code || "";
  addressForm.elements.is_default.checked = Boolean(addr?.is_default);
  if (addressStatusEl) { addressStatusEl.textContent = ""; addressStatusEl.dataset.state = ""; }
  addressForm.hidden = false;
  addressForm.elements.line1.focus();
}

function renderAccountAddresses(addresses) {
  if (!addressListEl) return;
  if (!addresses.length) {
    addressListEl.innerHTML = `<p class="notice">No saved shipping addresses yet. Add one below so you can select it in one tap during checkout.</p>`;
    return;
  }
  addressListEl.innerHTML = addresses.map(addr => `<article class="saved-address-card${addr.is_default ? " is-selected" : ""}">
    <div class="saved-address-card__top">
      <div class="saved-address-card__badges">
        <strong class="saved-address-label">${escapeHtml(addr.label || "Home")}</strong>
        ${addr.is_default ? '<span class="saved-address-default">Default</span>' : ""}
      </div>
      <div class="saved-address-card__actions">
        ${!addr.is_default ? `<button type="button" class="button-link" data-acc-addr-default="${addr.id}">Set Default</button>` : ""}
        <button type="button" class="button-link" data-acc-addr-edit="${addr.id}">Edit</button>
        <button type="button" class="button-link button-link--danger" data-acc-addr-delete="${addr.id}">Delete</button>
      </div>
    </div>
    <p class="saved-address-card__recipient">${escapeHtml(addr.recipient_name || accountData?.customer?.full_name || "Customer")}${addr.recipient_phone ? ` · ${escapeHtml(addr.recipient_phone)}` : ""}</p>
    <p class="saved-address-card__text">${escapeHtml(formatAddressSummary(addr))}</p>
  </article>`).join("");

  addressListEl.querySelectorAll("[data-acc-addr-edit]").forEach(btn => {
    btn.addEventListener("click", () => {
      const target = addresses.find(a => a.id === Number(btn.dataset.accAddrEdit));
      if (target) openAccountAddressForm(target);
    });
  });

  addressListEl.querySelectorAll("[data-acc-addr-default]").forEach(btn => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await setDefaultSavedAddress(Number(btn.dataset.accAddrDefault));
        renderAccountAddresses(await listSavedAddresses());
      } catch (err) {
        if (err instanceof SessionExpiredError) window.location.replace(`${LOGIN_PAGE}?reason=expired&return=customer-account.html%3Ftab%3Daddresses`);
      } finally { btn.disabled = false; }
    });
  });

  addressListEl.querySelectorAll("[data-acc-addr-delete]").forEach(btn => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await deleteSavedAddress(Number(btn.dataset.accAddrDelete));
        renderAccountAddresses(await listSavedAddresses());
      } catch (err) {
        if (err instanceof SessionExpiredError) window.location.replace(`${LOGIN_PAGE}?reason=expired&return=customer-account.html%3Ftab%3Daddresses`);
      } finally { btn.disabled = false; }
    });
  });
}

addAddressBtn?.addEventListener("click", () => openAccountAddressForm(null));
cancelAddressBtn?.addEventListener("click", () => { if (addressForm) addressForm.hidden = true; editingAccountAddressId = null; });
addressForm?.addEventListener("submit", async event => {
  event.preventDefault();
  const candidate = {
    label: addressForm.elements.label.value,
    recipient_name: addressForm.elements.recipient_name.value,
    recipient_phone: addressForm.elements.recipient_phone.value,
    line1: addressForm.elements.line1.value,
    line2: addressForm.elements.line2.value,
    city: addressForm.elements.city.value,
    state: addressForm.elements.state.value,
    postal_code: addressForm.elements.postal_code.value,
    is_default: addressForm.elements.is_default.checked
  };
  const check = validateAddressFields(candidate);
  if (!check.valid) {
    if (addressStatusEl) { addressStatusEl.textContent = check.reason; addressStatusEl.dataset.state = "error"; }
    return;
  }
  const saveBtn = document.querySelector("#account-address-save-btn");
  if (saveBtn) saveBtn.disabled = true;
  if (addressStatusEl) { addressStatusEl.textContent = "Validating PIN & saving…"; addressStatusEl.dataset.state = ""; }
  try {
    const shippingCheck = await validateSavedAddressForShipping(check.normalized);
    if (!shippingCheck.valid) {
      throw new Error(shippingCheck.reason);
    }
    if (editingAccountAddressId) await updateSavedAddress(editingAccountAddressId, shippingCheck.normalized);
    else await createSavedAddress(shippingCheck.normalized);
    editingAccountAddressId = null;
    addressForm.hidden = true;
    renderAccountAddresses(await listSavedAddresses());
  } catch (err) {
    if (err instanceof SessionExpiredError) {
      window.location.replace(`${LOGIN_PAGE}?reason=expired&return=customer-account.html%3Ftab%3Daddresses`);
      return;
    }
    if (addressStatusEl) { addressStatusEl.textContent = err.message; addressStatusEl.dataset.state = "error"; }
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
});

function activateSection(sectionName, { updateUrl = true } = {}) {
  const valid = ["overview", "orders", "services", "addresses", "support", "store"].includes(sectionName) ? sectionName : "overview";
  currentSection = valid;

  document.body.classList.toggle("mobile-section-detail", valid !== "overview");
  document.querySelectorAll("[data-detail-section]").forEach(panel => {
    panel.classList.toggle("is-active", panel.dataset.detailSection === (valid === "overview" ? "orders" : valid));
  });

  if (headerTitle) headerTitle.textContent = SECTION_TITLES[valid] || "My Account";
  setMobileNavActive(valid === "orders" ? "orders" : "account");

  if (updateUrl) {
    const url = new URL(window.location.href);
    if (valid === "overview") url.searchParams.delete("tab");
    else url.searchParams.set("tab", valid);
    history.replaceState(null, "", url.pathname + url.search);
  }

  if (valid !== "overview") {
    if (isMobileViewport()) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      document.querySelector(`[data-detail-section="${valid}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }
}

function setOrderFilter(filter) {
  currentFilter = filter;
  document.querySelectorAll("[data-order-filter]").forEach(btn => {
    const active = btn.dataset.orderFilter === filter;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  renderFilteredPurchases();
}

function signOut() {
  clearVerifiedPurchase();
  window.location.href = LOGIN_PAGE;
}

async function performLogout() {
  await fetch(`${API_BASE_URL}/customer/logout`, { method: "POST", credentials: "include" }).catch(() => {});
  if (auth?.currentUser) await firebaseSignOut(auth).catch(() => {});
  signOut();
}

async function loadAccount() {
  const currentTab = new URLSearchParams(location.search).get("tab") || (location.hash === "#orders" ? "orders" : "overview");
  const returnDest = currentTab && currentTab !== "overview" ? `customer-account.html?tab=${encodeURIComponent(currentTab)}` : "customer-account.html";
  try {
    const response = await fetch(`${API_BASE_URL}/customer/account`, { credentials: "include" });
    if (!response.ok) throw new Error("Customer verification is required");
    const data = await response.json();
    renderLinkedOrders(data);
    activateSection(currentTab, { updateUrl: false });
  } catch {
    window.location.replace(`${LOGIN_PAGE}?return=${encodeURIComponent(returnDest)}`);
  }
}

document.querySelectorAll("[data-account-nav]").forEach(btn => {
  btn.addEventListener("click", () => activateSection(btn.dataset.accountNav));
});

document.querySelectorAll("[data-open-orders]").forEach(btn => {
  btn.addEventListener("click", () => {
    setOrderFilter(btn.dataset.openOrders);
    activateSection("orders");
  });
});

document.querySelectorAll("[data-order-filter]").forEach(btn => {
  btn.addEventListener("click", () => setOrderFilter(btn.dataset.orderFilter));
});

accountBackButton?.addEventListener("click", () => {
  if (isMobileViewport() && currentSection !== "overview") {
    activateSection("overview");
  } else {
    window.location.href = "index.html";
  }
});

document.querySelectorAll("[data-close-invoice]").forEach(el => el.addEventListener("click", closeInvoiceModal));
invoicePrintBtn?.addEventListener("click", () => {
  if (!activeInvoiceHtml) return;
  const popup = window.open("", "_blank", "width=900,height=700");
  if (popup) {
    popup.document.write(activeInvoiceHtml);
    popup.document.close();
    popup.focus();
    popup.print();
  } else {
    window.print();
  }
});
invoiceDownloadBtn?.addEventListener("click", () => {
  if (!activeInvoiceHtml) return;
  const blob = new Blob([activeInvoiceHtml], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = activeInvoiceFilename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
});

signOutButton?.addEventListener("click", performLogout);
mobileLogoutButton?.addEventListener("click", performLogout);

fillCopyrightYear();
initMobileBottomNav({
  onNavigateTab(tabId) {
    activateSection(tabId === "orders" ? "orders" : "overview");
  }
});
getPublicSettings().then(settings => {
  const num = String(settings?.whatsappNumber || "").replace(/\D/g, "");
  if (num.length >= 8) {
    document.querySelectorAll('a[href^="https://wa.me/"]').forEach(link => {
      link.href = `https://wa.me/${num}`;
    });
  }
}).catch(() => {});
loadAccount();
