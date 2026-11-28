import { API_BASE_URL } from "./api-config.js?v=20261116-live";
import { backendRequest } from "./backend-api.js?v=20261116-live";
import { cartItemKey, clearCart, readCart, removeCartItem, updateCartItem } from "./cart-store.js";
import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { auth, isFirebaseConfigured } from "./firebase-client.js";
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

const CHECKOUT_DRAFT_KEY = "aigCheckoutDraft:v1";

function readCheckoutDraft() {
  try {
    const raw = localStorage.getItem(CHECKOUT_DRAFT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function clearCheckoutDraft() {
  try {
    localStorage.removeItem(CHECKOUT_DRAFT_KEY);
  } catch { /* ignore storage failure */ }
}

const byId = id => document.getElementById(id);
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[character]);
const money = value => new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", minimumFractionDigits: 2
}).format(Number(value));
const orderKey = orderId => `aigOrderAccess:${orderId}`;

function cartLines(cart, pricedItems = []) {
  const prices = new Map(pricedItems.map(item => [JSON.stringify({ sku: item.sku, configuration: item.configuration || {} }), item]));
  return cart.map(item => {
    const price = prices.get(JSON.stringify({ sku: item.sku, configuration: item.configuration || {} })) || prices.get(JSON.stringify({ sku: item.sku, configuration: {} }));
    const displaySku = price?.display_sku || price?.purchased_sku || item.displaySku || item.sku;
    const specLine = [price?.selected_processor, price?.selected_ram, price?.selected_storage].filter(Boolean).join(" · ");
    const gstLine = price
      ? `<p>Base: ${money(price.unit_base_price ?? price.base_unit_price)} · GST (${escapeHtml(String(Number(price.gst_rate ?? 0)))}%): ${money(price.unit_gst_amount ?? 0)} · <strong>${money(price.unit_price)} each</strong></p>
         <p>Taxable: ${money(price.taxable_value ?? price.subtotal)} · GST: ${money(price.gst_amount ?? 0)} · <strong>Subtotal: ${money(price.subtotal)}</strong></p>`
      : `<p>Price and availability will be checked at checkout.</p>`;
    return `<article class="cart-line">
      ${item.image ? `<img class="product-image" src="${escapeHtml(item.image)}" alt="" loading="lazy">` : `<span class="product-placeholder" aria-hidden="true">Image unavailable</span>`}
      <div class="cart-line__details"><h3>${escapeHtml(price?.name || item.name || item.sku)}</h3><p>SKU: <strong>${escapeHtml(displaySku)}</strong>${specLine ? ` · ${escapeHtml(specLine)}` : ""}</p>${price?.upgrade_breakdown?.length ? `<p class="cart-line__configuration">Upgrades: ${price.upgrade_breakdown.map(option => `${escapeHtml(option.label)} (+${money(option.amount)})`).join(", ")}</p>` : ""}
        ${gstLine}
      </div>
      <label class="cart-quantity">Quantity
        <input type="number" min="1" max="10" value="${item.quantity}" data-cart-quantity="${escapeHtml(cartItemKey(item))}" aria-label="Quantity for ${escapeHtml(price?.name || item.name || item.sku)}">
      </label>
      <button class="button button-secondary button-small" type="button" data-remove-cart="${escapeHtml(cartItemKey(item))}">Remove</button>
    </article>`;
  }).join("");
}

function gstSummaryRows(result) {
  const breakdown = Array.isArray(result.gst_breakdown) ? result.gst_breakdown : [];
  const rows = [];
  const uniformRate = breakdown.length === 1 ? Number(breakdown[0].gst_rate) : null;
  if (breakdown.length > 1) {
    rows.push(`<div><span>Total GST</span><strong>${money(result.gst_amount ?? 0)}</strong></div>`);
    for (const entry of breakdown) {
      rows.push(`<div class="price-breakdown__sub"><span>GST (${escapeHtml(String(Number(entry.gst_rate)))}%)</span><span>${money(entry.gst_amount)}</span></div>`);
    }
  } else {
    rows.push(`<div><span>GST (${escapeHtml(String(uniformRate ?? 0))}%)</span><strong>${money(result.gst_amount ?? 0)}</strong></div>`);
  }
  if (Number(result.gst_amount ?? 0) > 0) {
    if (result.tax_regime === "CGST_SGST") {
      const halfRate = uniformRate !== null ? ` (${uniformRate / 2}%)` : "";
      rows.push(`<div class="price-breakdown__sub"><span>CGST${escapeHtml(halfRate)} — ${escapeHtml(result.place_of_supply_state || "Intra-state")}</span><span>${money(result.cgst_amount ?? 0)}</span></div>`);
      rows.push(`<div class="price-breakdown__sub"><span>SGST${escapeHtml(halfRate)} — ${escapeHtml(result.place_of_supply_state || "Intra-state")}</span><span>${money(result.sgst_amount ?? 0)}</span></div>`);
    } else if (result.tax_regime === "IGST") {
      const fullRate = uniformRate !== null ? ` (${uniformRate}%)` : "";
      rows.push(`<div class="price-breakdown__sub"><span>IGST${escapeHtml(fullRate)} — ${escapeHtml(result.place_of_supply_state || "Inter-state")}</span><span>${money(result.igst_amount ?? 0)}</span></div>`);
    }
  }
  return rows.join("");
}

function renderSummary(target, result, { includeItems = false } = {}) {
  const itemsHtml = includeItems && Array.isArray(result.items)
    ? `<ul class="checkout-items">${result.items.map(item => `<li>${escapeHtml(item.name)} <small>[${escapeHtml(item.display_sku || item.purchased_sku || item.sku)}]</small> × ${item.quantity} — ${money(item.subtotal)} <small>(Base ${money(item.taxable_value ?? item.subtotal)} + GST ${escapeHtml(String(Number(item.gst_rate ?? 0)))}%)</small></li>`).join("")}</ul>`
    : "";
  const shippingText = result.delivery_verified ? money(result.delivery_charge) : "As applicable";
  const grandTotalText = result.delivery_verified ? money(result.total) : `${money(result.subtotal)} + shipping`;
  target.innerHTML = `${itemsHtml}<div class="price-breakdown">
    <div><span>Product Base Price</span><strong>${money(result.base_subtotal ?? result.subtotal)}</strong></div>
    ${gstSummaryRows(result)}
    <div><span>Subtotal Including GST</span><strong>${money(result.subtotal)}</strong></div>
    <div><span>Shipping Charges</span><strong>${shippingText}</strong></div>
    ${Number(result.discount ?? 0) > 0 ? `<div><span>Discount</span><strong>−${money(result.discount)}</strong></div>` : ""}
    <div class="price-breakdown__total"><span>Grand Total</span><strong>${grandTotalText}</strong></div>
  </div>${result.delivery_message ? `<p class="form-status" role="status">${escapeHtml(result.delivery_message)}</p>` : ""}`;
}

async function validateCart(cart, postalCode = "", state = "", billingState = "") {
  if (!cart.length) throw new Error("Your cart is empty.");
  return backendRequest("/checkout/validate", {
    method: "POST",
    body: JSON.stringify({
      items: cart.map(({ sku, quantity, configuration }) => ({ sku, quantity, configuration: configuration || {} })),
      ...(postalCode ? { postal_code: postalCode } : {}),
      ...(state ? { state } : {}),
      ...(billingState ? { billing_state: billingState } : {})
    })
  });
}

async function initCartPage() {
  const items = byId("cart-items");
  if (!items) return;
  const summary = byId("cart-summary");
  const status = byId("cart-status");
  const checkout = byId("cart-checkout");
  const render = async () => {
    let cart;
    try { cart = readCart(); }
    catch (error) {
      status.textContent = error.message;
      items.innerHTML = "";
      checkout.hidden = true;
      return;
    }
    if (!cart.length) {
      items.innerHTML = `<div class="empty-state">Your cart is empty. <a href="products.html">Browse products</a>.</div>`;
      summary.innerHTML = `<p>No items yet.</p>`;
      checkout.hidden = true;
      status.textContent = "";
      return;
    }
    checkout.hidden = false;
    items.innerHTML = cartLines(cart);
    try {
      const result = await validateCart(cart);
      items.innerHTML = cartLines(cart, result.items);
      renderSummary(summary, result);
      status.textContent = "";
    } catch (error) {
      summary.innerHTML = `<p>Current totals are unavailable until the server confirms product price and stock.</p>`;
      status.textContent = error.message;
    }
  };
  items.addEventListener("change", async event => {
    const input = event.target.closest("[data-cart-quantity]");
    if (!input) return;
    try { updateCartItem(input.dataset.cartQuantity, input.value); await render(); }
    catch (error) { status.textContent = error.message; }
  });
  items.addEventListener("click", async event => {
    const button = event.target.closest("[data-remove-cart]");
    if (!button) return;
    try {
      removeCartItem(button.dataset.removeCart);
      await render();
    } catch (error) {
      status.textContent = error.message;
    }
  });
  window.addEventListener("aig-cart-updated", render);
  await render();
}

function addressFrom(form, prefix = "") {
  const value = name => form.elements[`${prefix}${name}`].value.trim();
  return {
    line1: value("line1"),
    line2: value("line2"),
    city: value("city"),
    state: value("state"),
    postal_code: value("postal_code")
  };
}

function storeOrderAccess(order) {
  sessionStorage.setItem(orderKey(order.order_id), order.lookup_token);
  sessionStorage.setItem("aigLatestWebsiteOrder", order.order_id);
}

function showPaymentMessage(panel, message, error = false) {
  panel.hidden = false;
  panel.innerHTML = `<div class="notice${error ? " notice-warning" : ""}" role="status">${escapeHtml(message)}</div>`;
}

function redirectToOrder(orderId) {
  location.href = `order-confirmation.html?id=${encodeURIComponent(orderId)}`;
}

function showFailedPayment(order, panel) {
  panel.hidden = false;
  panel.innerHTML = `<div class="notice notice-warning" role="status"><strong>Payment was not completed.</strong> No payment was captured. You can try placing a new order.</div><button class="button button-secondary" id="retry-order" type="button">Return to checkout</button>`;
  byId("retry-order").addEventListener("click", () => {
    panel.hidden = true;
    byId("checkout-form").hidden = false;
    byId("place-order").disabled = false;
    sessionStorage.removeItem("aigCheckoutIdempotencyKey");
    sessionStorage.removeItem(orderKey(order.order_id));
  });
}

async function verifyPayment(order, body, panel) {
  const lookupToken = sessionStorage.getItem(orderKey(order.order_id));
  if (!lookupToken) throw new Error("This order's secure access token is missing.");
  const status = await backendRequest("/payments/verify", {
    method: "POST",
    headers: { "X-Order-Access-Token": lookupToken },
    body: JSON.stringify({ order_id: order.order_id, payment_id: order.payment_id, ...body })
  });
  if (status.payment_status === "Captured" && status.order_status === "Confirmed") {
    clearCart();
    clearCheckoutDraft();
    redirectToOrder(order.order_id);
    return;
  }
  if (status.payment_status === "Failed") {
    showFailedPayment(order, panel);
    return;
  }
  if (["Refunded", "Partially Refunded"].includes(status.payment_status) ||
      (status.order_status === "Cancelled" && status.payment_status === "Captured")) {
    showPaymentMessage(panel, `Payment status: ${status.payment_status}. Check the order and refund status on the order page.`);
    const details = document.createElement("a");
    details.className = "button button-secondary";
    details.href = `order-confirmation.html?id=${encodeURIComponent(order.order_id)}`;
    details.textContent = "View order status";
    panel.append(details);
    return;
  }
  showPaymentMessage(panel, "Payment is not yet confirmed. You can safely check the status again; do not retry payment unless the provider confirms it failed.");
  const statusButton = document.createElement("button");
  statusButton.className = "button button-secondary";
  statusButton.type = "button";
  statusButton.textContent = "Check payment status";
  statusButton.addEventListener("click", () => checkPaymentStatus(order, panel));
  panel.append(statusButton);
}

async function checkPaymentStatus(order, panel) {
  const lookupToken = sessionStorage.getItem(orderKey(order.order_id));
  const response = await backendRequest(`/payments/${encodeURIComponent(order.payment_id)}/status`, {
    headers: { "X-Order-Access-Token": lookupToken }
  });
  if (response.payment_status === "Captured" && response.order_status === "Confirmed") {
    clearCart();
    clearCheckoutDraft();
    redirectToOrder(order.order_id);
  } else if (response.payment_status === "Failed") {
    showFailedPayment(order, panel);
  } else if (["Refunded", "Partially Refunded"].includes(response.payment_status) ||
      (response.order_status === "Cancelled" && response.payment_status === "Captured")) {
    showPaymentMessage(panel, `Payment status: ${response.payment_status}. Check the order and refund status on the order page.`);
    const details = document.createElement("a");
    details.className = "button button-secondary";
    details.href = `order-confirmation.html?id=${encodeURIComponent(order.order_id)}`;
    details.textContent = "View order status";
    panel.append(details);
  } else {
    showPaymentMessage(panel, `Payment status: ${response.payment_status}. The order is not marked paid.`);
  }
}

async function loadRazorpayCheckout() {
  if (window.Razorpay) return;
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = resolve;
    script.onerror = () => reject(new Error("Razorpay Checkout could not be loaded."));
    document.head.append(script);
  });
}

async function startPayment(order, customer, panel) {
  const lookupToken = sessionStorage.getItem(orderKey(order.order_id));
  const payment = await backendRequest("/payments/create-order", {
    method: "POST",
    headers: { "X-Order-Access-Token": lookupToken },
    body: JSON.stringify({ order_id: order.order_id })
  });
  panel.hidden = false;
  if (payment.provider !== "razorpay" || !payment.key_id) {
    throw new Error("Online payment is temporarily unavailable. Please contact AIG Technology support.");
  }
  await loadRazorpayCheckout();
  const checkout = new window.Razorpay({
    key: payment.key_id,
    amount: Math.round(Number(payment.amount) * 100),
    currency: payment.currency,
    name: "AIG TECHNOLOGY",
    description: `Order ${order.order_id}`,
    order_id: payment.provider_order_id,
    prefill: { name: customer.full_name, email: customer.email, contact: customer.phone },
    handler: async result => {
      try {
        await verifyPayment(order, {
          razorpay_order_id: result.razorpay_order_id,
          razorpay_payment_id: result.razorpay_payment_id,
          razorpay_signature: result.razorpay_signature
        }, panel);
      } catch (error) {
        await checkPaymentStatus(order, panel).catch(() => showPaymentMessage(panel, error.message, true));
      }
    },
    modal: { ondismiss: () => checkPaymentStatus(order, panel).catch(error => showPaymentMessage(panel, error.message, true)) },
    theme: { color: "#1269A6" }
  });
  checkout.open();
}

async function waitForFirebaseUser() {
  if (!isFirebaseConfigured || !auth) return null;
  if (auth.currentUser) return auth.currentUser;
  return new Promise(resolve => {
    const timer = window.setTimeout(() => { unsubscribe(); resolve(auth.currentUser || null); }, 1200);
    const unsubscribe = onAuthStateChanged(auth, user => {
      window.clearTimeout(timer);
      unsubscribe();
      resolve(user || null);
    });
  });
}

async function fetchAccountSafe() {
  if (!API_BASE_URL) return null;
  const res = await fetch(`${API_BASE_URL}/customer/account`, { credentials: "include" });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

async function resolveCheckoutSession() {
  const firebaseUser = await waitForFirebaseUser();
  let firebaseIdToken = firebaseUser ? await firebaseUser.getIdToken().catch(() => null) : null;
  let account = await fetchAccountSafe();

  if (!account && firebaseIdToken && API_BASE_URL) {
    const syncRes = await fetch(`${API_BASE_URL}/customer/firebase-session`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${firebaseIdToken}` },
      body: JSON.stringify({})
    }).catch(() => null);
    if (syncRes?.ok) {
      account = await fetchAccountSafe();
    }
  }

  return {
    authenticated: Boolean(account),
    account,
    firebaseUser,
    firebaseIdToken
  };
}

function captureCheckoutDraft(form, billingDetails, extra = {}) {
  if (!form) return;
  const payload = {
    full_name: form.elements.full_name?.value ?? "",
    phone: form.elements.phone?.value ?? "",
    email: form.elements.email?.value ?? "",
    customer_gstin: form.elements.customer_gstin?.value ?? "",
    line1: form.elements.line1?.value ?? "",
    line2: form.elements.line2?.value ?? "",
    city: form.elements.city?.value ?? "",
    state: form.elements.state?.value ?? "",
    postal_code: form.elements.postal_code?.value ?? "",
    billing_open: Boolean(billingDetails?.open),
    billing_line1: form.elements.billing_line1?.value ?? "",
    billing_line2: form.elements.billing_line2?.value ?? "",
    billing_city: form.elements.billing_city?.value ?? "",
    billing_state: form.elements.billing_state?.value ?? "",
    billing_postal_code: form.elements.billing_postal_code?.value ?? "",
    terms_accepted: Boolean(form.elements.terms_accepted?.checked),
    selectedAddressId: extra.selectedAddressId ?? null,
    useNewAddress: Boolean(extra.useNewAddress),
    saveAddress: Boolean(extra.saveAddress),
    addressLabel: extra.addressLabel ?? "Home",
    makeDefaultAddress: Boolean(extra.makeDefaultAddress),
    savedAt: Date.now()
  };
  try {
    localStorage.setItem(CHECKOUT_DRAFT_KEY, JSON.stringify(payload));
  } catch { /* ignore storage failure */ }
}

function applyDraftToForm(form, billingDetails, billingFields, draft) {
  if (!form || !draft) return false;
  let restoredAny = false;
  for (const name of [
    "full_name", "phone", "email", "customer_gstin",
    "line1", "line2", "city", "state", "postal_code",
    "billing_line1", "billing_line2", "billing_city", "billing_state", "billing_postal_code"
  ]) {
    if (typeof draft[name] === "string" && draft[name] && form.elements[name]) {
      form.elements[name].value = draft[name];
      restoredAny = true;
    }
  }
  if (draft.billing_open && billingDetails) {
    billingDetails.open = true;
    billingFields.forEach(field => { field.required = field.name !== "billing_line2"; });
  }
  if (typeof draft.terms_accepted === "boolean" && form.elements.terms_accepted) {
    form.elements.terms_accepted.checked = draft.terms_accepted;
  }
  return restoredAny;
}

async function initCheckoutPage() {
  const form = byId("checkout-form");
  if (!form) return;
  const status = byId("checkout-status");
  const summary = byId("checkout-summary");
  const paymentPanel = byId("payment-panel");

  const postalField = form.elements.postal_code;
  const cityField = form.elements.city;
  const stateField = form.elements.state;
  const deliveryStatus = document.createElement("p");
  deliveryStatus.className = "form-status";
  deliveryStatus.id = "delivery-location-status";
  deliveryStatus.setAttribute("role", "status");
  deliveryStatus.setAttribute("aria-live", "polite");
  deliveryStatus.textContent = "Enter your PIN code to verify delivery charges.";
  postalField.closest(".field")?.append(deliveryStatus);
  cityField.readOnly = true;
  stateField.readOnly = true;

  const billingDetails = document.querySelector(".billing-details");
  const billingFields = [...form.querySelectorAll("[name^='billing_']")];
  const currentBillingState = () => (billingDetails.open ? (form.elements.billing_state?.value || "").trim() : "");

  let cart;
  let deliveryVerification = null;
  let lookupTimer = null;
  let firebaseIdToken = null;
  let isAuthenticated = false;
  let wasAuthenticatedInitially = false;
  let savedAddresses = [];
  let selectedAddressId = null;
  let editingAddressId = null;
  let useNewAddress = false;
  let invalidAddressIds = new Map();

  const stateSnapshot = () => ({
    selectedAddressId,
    useNewAddress,
    saveAddress: Boolean(byId("checkout-save-address")?.checked),
    addressLabel: byId("checkout-address-label")?.value ?? "Home",
    makeDefaultAddress: Boolean(byId("checkout-make-default-address")?.checked)
  });

  const persistDraft = () => captureCheckoutDraft(form, billingDetails, stateSnapshot());

  const redirectExpiredSession = message => {
    persistDraft();
    if (status) {
      status.textContent = message || "Your session expired. Redirecting to login to restore your cart and checkout progress…";
      status.dataset.state = "warning";
    }
    window.location.href = "customer-login.html?reason=expired&return=checkout.html";
  };

  const refreshSummaryWithLocation = async () => {
    const postalCode = postalField.value.trim();
    const validPin = /^[1-9][0-9]{5}$/.test(postalCode) ? postalCode : "";
    const validated = await validateCart(cart, validPin, stateField.value.trim(), currentBillingState());
    renderSummary(summary, validated, { includeItems: true });
    return validated;
  };

  const setDeliveryError = message => {
    deliveryVerification = null;
    cityField.value = "";
    stateField.value = "";
    deliveryStatus.textContent = message;
    deliveryStatus.dataset.state = "error";
  };

  const verifyDelivery = async () => {
    const postalCode = postalField.value.trim();
    if (!/^[1-9][0-9]{5}$/.test(postalCode)) {
      setDeliveryError("Enter a valid 6-digit Indian PIN code.");
      return false;
    }
    deliveryStatus.textContent = "Verifying delivery location…";
    deliveryStatus.dataset.state = "";
    try {
      const result = await backendRequest(`/delivery/lookup?postal_code=${encodeURIComponent(postalCode)}`);
      deliveryVerification = result;
      cityField.value = result.city || "";
      stateField.value = result.state || "";
      deliveryStatus.textContent = result.message || `Delivery charge: ${money(result.delivery_charge)}`;
      deliveryStatus.dataset.state = "success";
      const validated = await refreshSummaryWithLocation();
      deliveryStatus.textContent = validated.delivery_message || deliveryStatus.textContent;
      persistDraft();
      return true;
    } catch (error) {
      setDeliveryError(error.message || "We could not verify this PIN code.");
      return false;
    }
  };

  const prefillCustomerProfile = account => {
    if (!account?.customer) return;
    const customer = account.customer;
    const email = String(customer.email || "").trim();
    const safeEmail = email && !/@(guest|google)\.aigtechnology\.local$/i.test(email) ? email : "";
    if (!form.elements.full_name.value.trim() && customer.full_name) {
      form.elements.full_name.value = customer.full_name;
    }
    const cleanPhone = String(customer.phone || account.verified_mobile || "").replace(/\D/g, "").slice(-10);
    if (!form.elements.phone.value.trim() && /^[6-9]\d{9}$/.test(cleanPhone)) {
      form.elements.phone.value = cleanPhone;
    }
    if (!form.elements.email.value.trim() && safeEmail) {
      form.elements.email.value = safeEmail;
    }
  };

  // Validate saved address fields & delivery serviceability before using for shipping
  const selectAndValidateSavedAddress = async addr => {
    if (!addr) return false;
    const check = await validateSavedAddressForShipping(addr);
    if (!check.valid) {
      invalidAddressIds.set(addr.id, check.reason);
      selectedAddressId = addr.id;
      useNewAddress = false;
      deliveryVerification = null;
      renderSavedAddressesSection();
      setDeliveryError(`Selected address "${addr.label}" cannot be used: ${check.reason}`);
      return false;
    }
    invalidAddressIds.delete(addr.id);
    selectedAddressId = addr.id;
    useNewAddress = false;
    editingAddressId = null;

    form.elements.line1.value = check.normalized.line1;
    form.elements.line2.value = check.normalized.line2;
    form.elements.city.value = check.normalized.city;
    form.elements.state.value = check.normalized.state;
    form.elements.postal_code.value = check.normalized.postal_code;
    if (!form.elements.full_name.value.trim() && addr.recipient_name) {
      form.elements.full_name.value = addr.recipient_name;
    }
    if (!form.elements.phone.value.trim() && /^[6-9]\d{9}$/.test(String(addr.recipient_phone || ""))) {
      form.elements.phone.value = addr.recipient_phone;
    }

    deliveryVerification = check.delivery;
    deliveryStatus.textContent = check.delivery?.message || `Delivery verified for ${check.normalized.postal_code}.`;
    deliveryStatus.dataset.state = "success";
    await refreshSummaryWithLocation().catch(() => {});
    renderSavedAddressesSection();
    persistDraft();
    return true;
  };

  const deliveryHeading = [...form.querySelectorAll("h2")].find(heading => heading.textContent.trim() === "Delivery address");
  let accountChoiceEl = null;
  let savedAddressesHost = null;
  let saveAddressBox = null;

  const renderSavedAddressesSection = () => {
    if (!deliveryHeading) return;
    if (!isAuthenticated) {
      savedAddressesHost?.remove();
      savedAddressesHost = null;
      saveAddressBox?.remove();
      saveAddressBox = null;
      return;
    }

    if (!savedAddressesHost) {
      savedAddressesHost = document.createElement("section");
      savedAddressesHost.id = "saved-addresses-section";
      savedAddressesHost.className = "saved-addresses-section";
      savedAddressesHost.setAttribute("aria-label", "Saved shipping addresses");
      deliveryHeading.after(savedAddressesHost);
    }

    const cardsHtml = savedAddresses.length
      ? savedAddresses.map(addr => {
          const isSelected = !useNewAddress && selectedAddressId === addr.id;
          const invalidReason = invalidAddressIds.get(addr.id);
          return `<article class="saved-address-card${isSelected ? " is-selected" : ""}${invalidReason ? " is-invalid" : ""}" data-address-id="${addr.id}">
            <div class="saved-address-card__top">
              <label class="saved-address-card__select">
                <input type="radio" name="saved_address_choice" value="${addr.id}"${isSelected ? " checked" : ""}>
                <span class="saved-address-card__badges">
                  <strong class="saved-address-label">${escapeHtml(addr.label || "Home")}</strong>
                  ${addr.is_default ? '<span class="saved-address-default">Default</span>' : ""}
                  ${invalidReason ? '<span class="saved-address-invalid">Needs fix</span>' : ""}
                </span>
              </label>
              <div class="saved-address-card__actions">
                ${!addr.is_default ? `<button type="button" class="button-link" data-addr-default="${addr.id}">Set Default</button>` : ""}
                <button type="button" class="button-link" data-addr-edit="${addr.id}">Edit</button>
                <button type="button" class="button-link button-link--danger" data-addr-delete="${addr.id}">Delete</button>
              </div>
            </div>
            <p class="saved-address-card__recipient">${escapeHtml(addr.recipient_name || form.elements.full_name.value || "Customer")}${addr.recipient_phone ? ` · ${escapeHtml(addr.recipient_phone)}` : ""}</p>
            <p class="saved-address-card__text">${escapeHtml(formatAddressSummary(addr))}</p>
            ${invalidReason ? `<p class="saved-address-card__error">${escapeHtml(invalidReason)}</p>` : ""}
          </article>`;
        }).join("")
      : `<p class="notice">No saved shipping addresses yet. Enter your delivery address below and save it to your account for faster future checkouts.</p>`;

    savedAddressesHost.innerHTML = `<div class="saved-addresses-header">
        <strong>Saved shipping addresses</strong>
        <button type="button" class="button button-secondary button-small" id="add-new-address-btn">+ Add new address</button>
      </div>
      <div class="saved-addresses-list">${cardsHtml}</div>
      ${editingAddressId ? `<p class="notice notice-warning" id="editing-address-banner">Editing saved address below. Update the fields and click <strong>Save edited address</strong>, or cancel. <button type="button" class="button-link" id="cancel-edit-address-btn">Cancel</button></p>` : ""}`;

    savedAddressesHost.querySelectorAll('input[name="saved_address_choice"]').forEach(radio => {
      radio.addEventListener("change", () => {
        const chosen = savedAddresses.find(entry => entry.id === Number(radio.value));
        if (chosen) selectAndValidateSavedAddress(chosen);
      });
    });

    savedAddressesHost.querySelectorAll("[data-addr-default]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.addrDefault);
        btn.disabled = true;
        try {
          await setDefaultSavedAddress(id);
          savedAddresses = await listSavedAddresses();
          const chosen = savedAddresses.find(entry => entry.id === id);
          if (chosen) await selectAndValidateSavedAddress(chosen);
          else renderSavedAddressesSection();
        } catch (error) {
          if (error instanceof SessionExpiredError) redirectExpiredSession();
          else setDeliveryError(error.message);
        } finally {
          btn.disabled = false;
        }
      });
    });

    savedAddressesHost.querySelectorAll("[data-addr-edit]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = Number(btn.dataset.addrEdit);
        const addr = savedAddresses.find(entry => entry.id === id);
        if (!addr) return;
        editingAddressId = id;
        selectedAddressId = id;
        useNewAddress = true;
        form.elements.line1.value = addr.line1 || "";
        form.elements.line2.value = addr.line2 || "";
        form.elements.city.value = addr.city || "";
        form.elements.state.value = addr.state || "";
        form.elements.postal_code.value = addr.postal_code || "";
        renderSavedAddressesSection();
        renderSaveAddressControls(addr);
        form.elements.line1.focus();
      });
    });

    savedAddressesHost.querySelectorAll("[data-addr-delete]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.addrDelete);
        btn.disabled = true;
        try {
          await deleteSavedAddress(id);
          savedAddresses = await listSavedAddresses();
          invalidAddressIds.delete(id);
          if (editingAddressId === id) editingAddressId = null;
          if (selectedAddressId === id) {
            selectedAddressId = null;
            const nextDefault = savedAddresses.find(a => a.is_default) || savedAddresses[0];
            if (nextDefault) {
              await selectAndValidateSavedAddress(nextDefault);
              return;
            }
            useNewAddress = true;
          }
          renderSavedAddressesSection();
          persistDraft();
        } catch (error) {
          if (error instanceof SessionExpiredError) redirectExpiredSession();
          else setDeliveryError(error.message);
        } finally {
          btn.disabled = false;
        }
      });
    });

    byId("add-new-address-btn")?.addEventListener("click", () => {
      editingAddressId = null;
      selectedAddressId = null;
      useNewAddress = true;
      form.elements.line1.value = "";
      form.elements.line2.value = "";
      form.elements.city.value = "";
      form.elements.state.value = "";
      form.elements.postal_code.value = "";
      deliveryVerification = null;
      deliveryStatus.textContent = "Enter your PIN code to verify delivery charges.";
      deliveryStatus.dataset.state = "";
      renderSavedAddressesSection();
      renderSaveAddressControls();
      const saveToggle = byId("checkout-save-address");
      if (saveToggle) {
        saveToggle.checked = true;
        saveToggle.dispatchEvent(new Event("change"));
      }
      form.elements.line1.focus();
      persistDraft();
    });

    byId("cancel-edit-address-btn")?.addEventListener("click", () => {
      editingAddressId = null;
      renderSavedAddressesSection();
      renderSaveAddressControls();
    });

    renderSaveAddressControls();
  };

  const renderSaveAddressControls = (editingAddr = null) => {
    if (!billingDetails) return;
    if (!isAuthenticated) {
      saveAddressBox?.remove();
      saveAddressBox = null;
      return;
    }
    if (!saveAddressBox) {
      saveAddressBox = document.createElement("div");
      saveAddressBox.id = "checkout-save-address-box";
      saveAddressBox.className = "checkout-save-address-box";
      billingDetails.before(saveAddressBox);
    }
    const addrToEdit = editingAddr || (editingAddressId ? savedAddresses.find(a => a.id === editingAddressId) : null);
    const prevSaved = byId("checkout-save-address")?.checked ?? (useNewAddress || !savedAddresses.length);
    const prevLabel = addrToEdit?.label || byId("checkout-address-label")?.value || "Home";
    const prevDefault = addrToEdit ? Boolean(addrToEdit.is_default) : (byId("checkout-make-default-address")?.checked ?? !savedAddresses.length);

    saveAddressBox.innerHTML = `<label class="terms-field save-address-check">
        <input id="checkout-save-address" type="checkbox"${(addrToEdit || prevSaved) ? " checked" : ""}>
        <span>${addrToEdit ? "Update this saved address in my account" : "Save this shipping address to my account"}</span>
      </label>
      <div class="save-address-options" id="save-address-options"${(addrToEdit || prevSaved) ? "" : " hidden"}>
        <div class="form-grid">
          <div class="field">
            <label for="checkout-address-label">Address label</label>
            <input id="checkout-address-label" maxlength="60" placeholder="e.g. Home, Office" value="${escapeHtml(prevLabel)}">
          </div>
          <div class="field save-address-default-wrap">
            <label class="terms-field">
              <input id="checkout-make-default-address" type="checkbox"${prevDefault ? " checked" : ""}>
              <span>Designate as default shipping address</span>
            </label>
          </div>
        </div>
        <div class="save-address-actions">
          <button type="button" id="checkout-save-address-btn" class="button button-secondary button-small">${addrToEdit ? "Save edited address" : "Save address to account"}</button>
          <span id="checkout-address-save-status" class="form-status" role="status" aria-live="polite"></span>
        </div>
      </div>`;

    const toggle = byId("checkout-save-address");
    const options = byId("save-address-options");
    const saveBtn = byId("checkout-save-address-btn");
    const saveStatus = byId("checkout-address-save-status");

    toggle?.addEventListener("change", () => {
      if (options) options.hidden = !toggle.checked;
      persistDraft();
    });
    byId("checkout-address-label")?.addEventListener("input", persistDraft);
    byId("checkout-make-default-address")?.addEventListener("change", persistDraft);

    saveBtn?.addEventListener("click", async () => {
      const candidate = {
        label: byId("checkout-address-label")?.value.trim() || "Home",
        recipient_name: form.elements.full_name.value.trim(),
        recipient_phone: form.elements.phone.value.trim(),
        line1: form.elements.line1.value.trim(),
        line2: form.elements.line2.value.trim(),
        city: form.elements.city.value.trim() || "Ahmedabad",
        state: form.elements.state.value.trim() || "Gujarat",
        postal_code: form.elements.postal_code.value.trim(),
        is_default: Boolean(byId("checkout-make-default-address")?.checked)
      };
      const localCheck = validateAddressFields(candidate);
      if (!localCheck.valid) {
        if (saveStatus) { saveStatus.textContent = localCheck.reason; saveStatus.dataset.state = "error"; }
        return;
      }
      saveBtn.disabled = true;
      if (saveStatus) { saveStatus.textContent = "Validating & saving address…"; saveStatus.dataset.state = ""; }
      try {
        const saved = editingAddressId
          ? await updateSavedAddress(editingAddressId, localCheck.normalized)
          : await createSavedAddress(localCheck.normalized);
        editingAddressId = null;
        savedAddresses = await listSavedAddresses();
        await selectAndValidateSavedAddress(saved);
        if (saveStatus) { saveStatus.textContent = "Address validated and saved to your account."; saveStatus.dataset.state = "success"; }
      } catch (error) {
        if (error instanceof SessionExpiredError) redirectExpiredSession();
        else if (saveStatus) { saveStatus.textContent = error.message; saveStatus.dataset.state = "error"; }
      } finally {
        saveBtn.disabled = false;
      }
    });
  };

  const renderGuestAccountChoice = () => {
    if (!deliveryHeading || isAuthenticated) {
      accountChoiceEl?.remove();
      accountChoiceEl = null;
      return;
    }
    if (!accountChoiceEl) {
      accountChoiceEl = document.createElement("section");
      accountChoiceEl.className = "checkout-account-choice";
      accountChoiceEl.setAttribute("aria-labelledby", "checkout-account-title");
      accountChoiceEl.innerHTML = `<div><p class="eyebrow">Optional</p><h3 id="checkout-account-title">Choose how to continue</h3><p class="checkout-account-choice__text">Sign in with Google or your customer account to use saved addresses and track this order, or continue as a guest.</p></div><div class="checkout-account-choice__actions"><button class="button button-secondary" id="checkout-google-login" type="button">Continue with Google</button><a class="button button-secondary" id="checkout-login-link" href="customer-login.html?return=checkout.html">Sign in / Verify bill</a><button class="button button-ghost" id="checkout-guest" type="button">Continue as guest</button></div><p class="checkout-account-choice__status" id="checkout-account-status" role="status" aria-live="polite">Guest checkout is selected by default.</p>`;
      deliveryHeading.before(accountChoiceEl);
    }

    const googleButton = byId("checkout-google-login");
    const guestButton = byId("checkout-guest");
    const loginLink = byId("checkout-login-link");
    const accountStatus = byId("checkout-account-status");

    loginLink?.addEventListener("click", () => persistDraft());

    guestButton?.addEventListener("click", () => {
      firebaseIdToken = null;
      accountStatus.textContent = "Continuing as guest. You can place this order without signing in.";
      accountStatus.dataset.state = "success";
    });

    googleButton?.addEventListener("click", async () => {
      if (!isFirebaseConfigured || !auth) {
        accountStatus.textContent = "Google login is not available right now. You can continue as a guest.";
        accountStatus.dataset.state = "error";
        return;
      }
      googleButton.disabled = true;
      accountStatus.textContent = "Opening Google sign-in…";
      try {
        const result = await signInWithPopup(auth, new GoogleAuthProvider());
        firebaseIdToken = await result.user.getIdToken();
        const session = await backendRequest("/customer/firebase-session", {
          method: "POST",
          headers: { Authorization: `Bearer ${firebaseIdToken}` },
          body: JSON.stringify({})
        });
        if (session?.authenticated) {
          isAuthenticated = true;
          wasAuthenticatedInitially = true;
          const account = await fetchAccountSafe();
          prefillCustomerProfile(account);
          savedAddresses = Array.isArray(account?.saved_addresses) ? account.saved_addresses : [];
          accountChoiceEl?.remove();
          accountChoiceEl = null;
          renderSavedAddressesSection();
          const defaultAddr = savedAddresses.find(a => a.is_default) || savedAddresses[0];
          if (defaultAddr && !form.elements.line1.value.trim()) {
            await selectAndValidateSavedAddress(defaultAddr);
          }
          persistDraft();
        }
      } catch (error) {
        firebaseIdToken = null;
        accountStatus.textContent = error.code === "auth/popup-closed-by-user"
          ? "Google sign-in was cancelled. You can continue as a guest."
          : (error.message || "Google sign-in failed. You can continue as a guest.");
        accountStatus.dataset.state = "error";
      } finally {
        if (googleButton) googleButton.disabled = false;
      }
    });
  };

  billingDetails.addEventListener("toggle", () => {
    billingFields.forEach(field => { field.required = billingDetails.open && field.name !== "billing_line2"; });
    persistDraft();
    if (cart) refreshSummaryWithLocation().catch(() => {});
  });
  form.elements.billing_state?.addEventListener("change", () => {
    persistDraft();
    if (cart && billingDetails.open) refreshSummaryWithLocation().catch(() => {});
  });
  form.addEventListener("input", persistDraft);
  form.addEventListener("change", persistDraft);

  postalField.addEventListener("input", () => {
    deliveryVerification = null;
    cityField.value = "";
    stateField.value = "";
    deliveryStatus.textContent = "Enter your PIN code to verify delivery charges.";
    deliveryStatus.dataset.state = "";
    clearTimeout(lookupTimer);
    if (/^[1-9][0-9]{5}$/.test(postalField.value.trim())) lookupTimer = setTimeout(verifyDelivery, 300);
  });
  postalField.addEventListener("blur", verifyDelivery);

  try {
    cart = readCart();
    const result = await validateCart(cart);
    renderSummary(summary, result, { includeItems: true });
  } catch (error) {
    summary.innerHTML = `<p class="notice notice-warning">${escapeHtml(error.message)} <a href="cart.html">Review your cart</a>.</p>`;
    form.querySelector("#place-order").disabled = true;
    return;
  }

  // Restore draft progress (e.g. after returning from expired-session login)
  const draft = readCheckoutDraft();
  const restoredAny = applyDraftToForm(form, billingDetails, billingFields, draft);

  // Detect auth state cleanly: logged-in users skip "Choose how to continue" and load saved addresses
  const sessionInfo = await resolveCheckoutSession();
  isAuthenticated = sessionInfo.authenticated;
  wasAuthenticatedInitially = sessionInfo.authenticated;
  firebaseIdToken = sessionInfo.firebaseIdToken;

  if (isAuthenticated && sessionInfo.account) {
    prefillCustomerProfile(sessionInfo.account);
    savedAddresses = Array.isArray(sessionInfo.account.saved_addresses) ? sessionInfo.account.saved_addresses : [];
    if (draft?.selectedAddressId) {
      selectedAddressId = draft.selectedAddressId;
    }
    if (draft?.useNewAddress) {
      useNewAddress = true;
    }
    renderSavedAddressesSection();

    if (!useNewAddress && savedAddresses.length) {
      const targetAddr = (selectedAddressId && savedAddresses.find(a => a.id === selectedAddressId))
        || (!form.elements.line1.value.trim() ? (savedAddresses.find(a => a.is_default) || savedAddresses[0]) : null);
      if (targetAddr) {
        await selectAndValidateSavedAddress(targetAddr);
      }
    }
  } else {
    renderGuestAccountChoice();
  }

  if (restoredAny && postalField.value.trim() && !deliveryVerification) {
    await verifyDelivery();
  }
  if (restoredAny && new URLSearchParams(document.referrer ? new URL(document.referrer).search : "").get("reason") === "expired" && status) {
    status.textContent = "Welcome back — your cart and checkout details have been restored.";
    status.dataset.state = "success";
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;

    // Detect mid-checkout session expiry for previously authenticated customer
    if (wasAuthenticatedInitially && API_BASE_URL) {
      const probe = await fetch(`${API_BASE_URL}/customer/session`, { credentials: "include" })
        .then(r => r.ok ? r.json() : { authenticated: false })
        .catch(() => null);
      if (probe && !probe.authenticated) {
        redirectExpiredSession("Your session expired before placing the order. Redirecting to login…");
        return;
      }
    }

    const postalCode = postalField.value.trim();
    if (!deliveryVerification || deliveryVerification.postal_code !== postalCode) {
      setDeliveryError("Verify the delivery PIN code before placing your order.");
      postalField.focus();
      return;
    }

    const button = byId("place-order");
    button.disabled = true;
    status.textContent = "Rechecking price and stock before creating your order…";
    status.dataset.state = "";
    try {
      await refreshSummaryWithLocation();
      const billing = billingDetails.open ? {
        line1: form.elements.billing_line1.value.trim(),
        line2: form.elements.billing_line2.value.trim(),
        city: form.elements.billing_city.value.trim(),
        state: form.elements.billing_state.value.trim(),
        postal_code: form.elements.billing_postal_code.value.trim()
      } : null;
      const customerGstin = (form.elements.customer_gstin?.value || "").trim().toUpperCase() || null;
      const customer = {
        full_name: form.elements.full_name.value.trim(),
        phone: form.elements.phone.value.trim(),
        email: form.elements.email.value.trim()
      };
      const saveAddressChecked = Boolean(isAuthenticated && byId("checkout-save-address")?.checked);
      const makeDefaultChecked = Boolean(isAuthenticated && byId("checkout-make-default-address")?.checked);
      const addressLabel = byId("checkout-address-label")?.value.trim() || "Home";

      let idempotencyKey = sessionStorage.getItem("aigCheckoutIdempotencyKey");
      if (!idempotencyKey) {
        idempotencyKey = crypto.randomUUID();
        sessionStorage.setItem("aigCheckoutIdempotencyKey", idempotencyKey);
      }
      const order = await backendRequest("/orders/create", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey, ...(firebaseIdToken ? { Authorization: `Bearer ${firebaseIdToken}` } : {}) },
        body: JSON.stringify({
          customer,
          address: addressFrom(form),
          billing_address: billing,
          customer_gstin: customerGstin,
          items: cart.map(({ sku, quantity, configuration }) => ({ sku, quantity, configuration: configuration || {} })),
          terms_accepted: form.elements.terms_accepted.checked,
          save_address: saveAddressChecked,
          address_label: addressLabel,
          make_default_address: makeDefaultChecked
        })
      });
      storeOrderAccess(order);
      sessionStorage.removeItem("aigCheckoutIdempotencyKey");
      form.hidden = true;
      status.textContent = "";
      try {
        await startPayment(order, customer, paymentPanel);
      } catch (error) {
        showPaymentMessage(paymentPanel, `Your order ${order.order_id} was created, but payment could not be started: ${error.message}`, true);
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "button button-secondary";
        retry.textContent = "Retry payment setup";
        retry.addEventListener("click", () => startPayment(order, customer, paymentPanel).catch(failure => showPaymentMessage(paymentPanel, failure.message, true)));
        paymentPanel.append(retry);
      }
    } catch (error) {
      status.textContent = error.message;
      status.dataset.state = "error";
      button.disabled = false;
    }
  });
}

async function initConfirmationPage() {
  const target = byId("order-details");
  if (!target) return;
  const orderId = new URLSearchParams(location.search).get("id");
  const lookupToken = orderId ? sessionStorage.getItem(orderKey(orderId)) : null;
  if (!orderId || !lookupToken) {
    target.innerHTML = `<div class="empty-state">This order cannot be opened in this browser session. Order details are protected by a private access token. <a href="products.html">Return to products</a>.</div>`;
    return;
  }
  try {
    const order = await backendRequest(`/orders/${encodeURIComponent(orderId)}`, {
      headers: { "X-Order-Access-Token": lookupToken }
    });
    const payment = order.payment_reference || "Not available";
    const confirmedPayment = order.payment_status === "Captured" && order.status !== "Cancelled";
    const refundDetails = Array.isArray(order.refunds) ? order.refunds.map(refund => `${refund.status}: ${money(refund.amount)}`).join(", ") : "";
    const isIntraState = order.tax_regime === "CGST_SGST";
    const billingAddr = order.billing_address || order.shipping_address || {};
    const taxRowHtml = isIntraState
      ? `<div><span>CGST</span><strong>${money(order.cgst_amount ?? 0)}</strong></div><div><span>SGST</span><strong>${money(order.sgst_amount ?? 0)}</strong></div>`
      : `<div><span>IGST</span><strong>${money(order.igst_amount ?? 0)}</strong></div>`;
    target.innerHTML = `<section class="panel order-confirmation tax-invoice">
      <div class="tax-invoice__header">
        <div>
          <p class="eyebrow">${order.payment_status === "Captured" ? "Tax Invoice · Payment confirmed" : "Order &amp; Tax Summary"}</p>
          <h2>${escapeHtml(order.invoice_number || order.order_id)}</h2>
          <p class="muted">Order ID: ${escapeHtml(order.order_id)} · Date: ${escapeHtml(order.order_date ? new Date(order.order_date).toLocaleString("en-IN") : "—")}</p>
        </div>
        <button class="button button-secondary button-small no-print" type="button" id="print-tax-invoice">Print Tax Invoice</button>
      </div>
      <p><strong>Payment:</strong> ${escapeHtml(order.payment_status)} · <strong>Fulfilment:</strong> ${escapeHtml(order.status)} · <strong>Reference:</strong> ${escapeHtml(payment)}</p>
      ${confirmedPayment ? `<p><strong>Total paid:</strong> ${money(order.total_amount)}</p>` : order.payment_status === "Refunded" || order.payment_status === "Partially Refunded" ? `<p><strong>Refund status:</strong> ${escapeHtml(refundDetails || order.payment_status)}</p>` : order.payment_status === "Captured" && order.status === "Cancelled" ? `<p>Payment was captured, but this order was cancelled and is not confirmed. Refund status: ${escapeHtml(refundDetails || "being checked")}.</p>` : `<p>Payment is not confirmed. The order total is ${money(order.total_amount)}; do not treat it as paid.</p>`}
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
      <h3>Tax Breakdown by Product</h3>
      <div class="table-wrap">
        <table class="invoice-table">
          <thead>
            <tr>
              <th>Product / SKU</th>
              <th>Qty</th>
              <th>Base Price</th>
              <th>Taxable Value</th>
              <th>GST</th>
              <th>Final Price</th>
            </tr>
          </thead>
          <tbody>
            ${order.items.map(item => {
              const itemSpecs = [item.selected_processor, item.selected_ram, item.selected_storage].filter(Boolean).join(" · ");
              return `<tr>
              <td><strong>${escapeHtml(item.name)}</strong><br><small>SKU: ${escapeHtml(item.purchased_sku || item.sku)}${itemSpecs ? ` · ${escapeHtml(itemSpecs)}` : ""}${item.hsn_code ? ` · HSN: ${escapeHtml(item.hsn_code)}` : ""}${item.product_order_reference ? ` · Ref: ${escapeHtml(item.product_order_reference)}` : ""}</small></td>
              <td>${escapeHtml(item.quantity)}</td>
              <td>${money(item.base_price ?? item.base_unit_price ?? item.unit_price)}</td>
              <td>${money(item.taxable_value ?? item.subtotal)}</td>
              <td>${escapeHtml(String(Number(item.gst_rate ?? 0)))}% (${money(item.gst_amount ?? 0)})<br><small>${isIntraState ? `CGST ${money(item.cgst_amount ?? 0)} + SGST ${money(item.sgst_amount ?? 0)}` : `IGST ${money(item.igst_amount ?? 0)}`}</small></td>
              <td><strong>${money(item.subtotal)}</strong></td>
            </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
      <div class="price-breakdown tax-invoice__totals">
        <div><span>Product Base Price (Taxable Value)</span><strong>${money(order.base_subtotal ?? order.subtotal)}</strong></div>
        <div><span>Total GST</span><strong>${money(order.gst_amount ?? 0)}</strong></div>
        ${Number(order.gst_amount ?? 0) > 0 ? taxRowHtml : ""}
        <div><span>Subtotal Including GST</span><strong>${money(order.subtotal)}</strong></div>
        <div><span>Shipping Charges</span><strong>${money(order.delivery_charge ?? 0)}</strong></div>
        <div class="price-breakdown__total"><span>Grand Total</span><strong>${money(order.total_amount)}</strong></div>
      </div>
      <h3>Delivery address</h3><address>${escapeHtml(order.shipping_address.line1)}${order.shipping_address.line2 ? `<br>${escapeHtml(order.shipping_address.line2)}` : ""}<br>${escapeHtml(order.shipping_address.city)}, ${escapeHtml(order.shipping_address.state)} ${escapeHtml(order.shipping_address.postal_code)}</address>
      <p><strong>Expected dispatch date:</strong> ${escapeHtml(order.dispatch_date || "To be confirmed")}</p>
      ${order.tracking_number ? `<p><strong>Tracking ID:</strong> ${escapeHtml(order.tracking_number)}${order.carrier ? ` · <strong>Carrier:</strong> ${escapeHtml(order.carrier)}` : ""}</p>` : ""}
      ${Array.isArray(order.status_history) && order.status_history.length ? `<h3>Status history</h3><ul>${order.status_history.map(item => `<li>${escapeHtml(item.new_status)} — ${escapeHtml(item.created_at ? new Date(item.created_at).toLocaleString() : "")}</li>`).join("")}</ul>` : ""}
      ${order.whatsapp_fallback_url ? `<p class="no-print"><a class="button button-whatsapp" href="${escapeHtml(order.whatsapp_fallback_url)}" target="_blank" rel="noopener noreferrer">Contact AIG on WhatsApp</a></p>` : ""}
    </section>`;
    byId("print-tax-invoice")?.addEventListener("click", () => window.print());
  } catch (error) {
    target.innerHTML = `<div class="empty-state" role="alert">${escapeHtml(error.message)}</div>`;
  }
}

initCartPage().catch(error => {
  const status = byId("cart-status");
  if (status) status.textContent = error.message;
});
initCheckoutPage().catch(error => {
  const status = byId("checkout-status");
  if (status) status.textContent = error.message;
});
initConfirmationPage().catch(error => {
  const target = byId("order-details");
  if (target) target.innerHTML = `<div class="empty-state" role="alert">${escapeHtml(error.message)}</div>`;
});
