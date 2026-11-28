import {
  MOBILE_PATTERN,
  fetchCustomerSessionStatus,
  fillCopyrightYear,
  normalizeMobile,
  resolveSafeReturnUrl,
  saveVerifiedPurchase,
  verifyPurchase
} from "./purchase-verification.js?v=20261127-mobile-ui";
import { GoogleAuthProvider, signInWithPopup } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { API_BASE_URL } from "./api-config.js?v=20261116-live";
import { auth, isFirebaseConfigured } from "./firebase-client.js";
import { initMobileBottomNav } from "./mobile-nav.js?v=20261127-mobile-ui";

const form = document.querySelector("#purchase-verify-form");
const status = document.querySelector("#purchase-verify-status");
const googleButton = document.querySelector("#google-login-button");
const submitButton = document.querySelector("#verify-submit-button");
const backButton = document.querySelector("#login-back-btn");
const alreadyBanner = document.querySelector("#already-logged-in-banner");
const continueAccountLink = document.querySelector("#continue-account-link");

const params = new URLSearchParams(location.search);
const returnUrl = resolveSafeReturnUrl(params.get("return"), "customer-account.html");

function setStatus(text, state = "") {
  if (!status) return;
  status.textContent = text;
  status.dataset.state = state;
}

function readField(name) {
  return String(form?.elements?.[name]?.value ?? "").trim();
}

function setLoading(isLoading) {
  if (!submitButton) return;
  submitButton.disabled = isLoading;
  submitButton.classList.toggle("is-loading", isLoading);
  const label = submitButton.querySelector(".login-card__btn-label");
  if (label) label.textContent = isLoading ? "Verifying purchase…" : "Verify & Open Account";
}

async function handleSubmit(event) {
  event.preventDefault();
  if (!form) return;

  const invoiceType = readField("invoiceType") || null;
  const invoiceNumber = readField("invoiceNumber");
  const mobile = normalizeMobile(readField("mobile"));

  if (!invoiceNumber) {
    setStatus("Enter the invoice or order number printed on your bill.", "error");
    form.elements.invoiceNumber?.focus();
    return;
  }
  if (!MOBILE_PATTERN.test(mobile)) {
    setStatus("Enter a valid 10-digit mobile number registered with that purchase.", "error");
    form.elements.mobile?.focus();
    return;
  }

  setLoading(true);
  setStatus("Checking your purchase records…");

  try {
    const purchase = await verifyPurchase({ invoiceType, invoiceNumber, mobile });
    saveVerifiedPurchase(purchase);
    setStatus("Purchase verified. Opening your account…", "success");
    window.location.href = returnUrl;
  } catch (error) {
    setStatus(error.message || "We could not verify that purchase.", "error");
  } finally {
    setLoading(false);
  }
}

async function handleGoogleLogin() {
  if (!isFirebaseConfigured || !auth) {
    setStatus("Google login is not configured yet. Verify a purchase above to continue.", "error");
    return;
  }
  if (!API_BASE_URL) {
    setStatus("API endpoint is not configured.", "error");
    return;
  }

  googleButton.disabled = true;
  setStatus("Opening Google sign-in…");

  const invoiceNumber = readField("invoiceNumber");
  const mobile = normalizeMobile(readField("mobile"));
  const linkPayload = invoiceNumber && MOBILE_PATTERN.test(mobile)
    ? { invoice_number: invoiceNumber, mobile }
    : {};

  try {
    const result = await signInWithPopup(auth, new GoogleAuthProvider());
    const token = await result.user.getIdToken();
    const response = await fetch(`${API_BASE_URL}/customer/firebase-session`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(linkPayload)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.detail || "Google login failed");
    if (payload.authenticated) {
      setStatus("Google account verified. Opening your account…", "success");
      window.location.href = returnUrl;
      return;
    }
    setStatus(
      payload.message || "Google verified. Enter one invoice/order number and mobile number above, then tap Verify & Open Account to link your account.",
      "warning"
    );
  } catch (error) {
    setStatus(
      error.code === "auth/popup-closed-by-user"
        ? "Google sign-in was cancelled."
        : (error.message || "Google login failed."),
      "error"
    );
  } finally {
    googleButton.disabled = false;
  }
}

if (backButton) {
  backButton.addEventListener("click", () => {
    const sameOriginReferrer = document.referrer && new URL(document.referrer).origin === location.origin;
    const referrerIsLogin = sameOriginReferrer && document.referrer.includes("customer-login.html");
    if (sameOriginReferrer && !referrerIsLogin && history.length > 1) {
      history.back();
    } else {
      window.location.href = "index.html";
    }
  });
}

if (params.get("reason") === "expired") {
  setStatus(
    returnUrl.includes("checkout.html")
      ? "Your session expired during checkout. Sign in below to restore your cart and checkout progress."
      : "Your session has expired. Please verify your purchase or sign in with Google to continue.",
    "warning"
  );
}

if (continueAccountLink) {
  continueAccountLink.href = returnUrl;
}

if (params.get("verify") !== "new") {
  fetchCustomerSessionStatus().then(session => {
    if (session?.authenticated && alreadyBanner) {
      alreadyBanner.hidden = false;
    }
  });
}

if (form) form.addEventListener("submit", handleSubmit);
if (googleButton) googleButton.addEventListener("click", handleGoogleLogin);

fillCopyrightYear();
initMobileBottomNav();
