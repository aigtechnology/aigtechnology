import { API_BASE_URL } from "./api-config.js?v=20261116-purchase-audit";
import { auth } from "./firebase-client.js";

export const PURCHASE_STORAGE_KEY = "aig_purchase_verification";
export const MOBILE_PATTERN = /^[6-9]\d{9}$/;

export function normalizeMobile(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

export function getSitePrefix() {
  return /\/(privacy-policy|terms-and-conditions)(\/|$)/.test(location.pathname) ? "../" : "";
}

export function resolveSafeReturnUrl(candidate, fallback = "customer-account.html") {
  const raw = String(candidate ?? "").trim();
  if (!raw || /^(https?:|javascript:|data:|\/\/)/i.test(raw)) return fallback;
  const cleaned = raw.replace(/^\/+/, "");
  const allowed = /^(customer-account\.html|services\.html|products\.html|product\.html|cart\.html|checkout\.html|order-confirmation\.html|index\.html)([?#].*)?$/i;
  return allowed.test(cleaned) ? cleaned : fallback;
}

export async function verifyPurchase({ invoiceType = null, invoiceNumber, mobile }) {
  if (!API_BASE_URL) throw new Error("The API address is not configured for this site.");
  const headers = { "Content-Type": "application/json" };
  if (auth?.currentUser) headers.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`;
  const response = await fetch(`${API_BASE_URL}/customer/verify-purchase`, {
    method: "POST",
    credentials: "include",
    headers,
    body: JSON.stringify({
      invoice_type: invoiceType || null,
      invoice_number: invoiceNumber,
      mobile
    })
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = payload?.detail;
    if (typeof detail === "string") throw new Error(detail);
    if (response.status === 429) throw new Error("Too many attempts. Please wait a minute and try again.");
    throw new Error(`Purchase verification failed (${response.status}).`);
  }
  if (!payload?.verified) throw new Error("Purchase verification failed.");
  return payload;
}

export async function fetchCustomerSessionStatus() {
  if (!API_BASE_URL) return { authenticated: false };
  try {
    const response = await fetch(`${API_BASE_URL}/customer/session`, {
      method: "GET",
      credentials: "include"
    });
    if (!response.ok) return { authenticated: false };
    const payload = await response.json().catch(() => null);
    return payload && typeof payload === "object" ? payload : { authenticated: false };
  } catch {
    return { authenticated: false };
  }
}

export function saveVerifiedPurchase(purchase) {
  sessionStorage.setItem(PURCHASE_STORAGE_KEY, JSON.stringify(purchase));
}

export function readVerifiedPurchase() {
  try {
    return JSON.parse(sessionStorage.getItem(PURCHASE_STORAGE_KEY) || "null");
  } catch {
    return null;
  }
}

export function clearVerifiedPurchase() {
  sessionStorage.removeItem(PURCHASE_STORAGE_KEY);
}

export function fillCopyrightYear(root = document) {
  root.querySelectorAll("[data-year]").forEach(element => {
    element.textContent = String(new Date().getFullYear());
  });
}
