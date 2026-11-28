import { API_BASE_URL } from "./api-config.js?v=20261116-live";

export class SessionExpiredError extends Error {
  constructor(message = "Your customer session has expired.") {
    super(message);
    this.name = "SessionExpiredError";
    this.status = 401;
  }
}

export const PIN_PATTERN = /^[1-9][0-9]{5}$/;
export const MOBILE_PATTERN = /^[6-9][0-9]{9}$/;

async function addressRequest(path, options = {}) {
  if (!API_BASE_URL) throw new Error("The production API URL has not been configured.");
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  if (response.status === 401) {
    throw new SessionExpiredError("Your customer session expired. Please sign in again.");
  }
  let payload = null;
  if (response.status !== 204) {
    payload = await response.json().catch(() => null);
  }
  if (!response.ok) {
    const detail = payload?.detail;
    throw new Error(typeof detail === "string" ? detail : `Request failed (${response.status})`);
  }
  return payload;
}

export function validateAddressFields(address) {
  const line1 = String(address?.line1 ?? "").trim();
  const line2 = String(address?.line2 ?? "").trim();
  const city = String(address?.city ?? "").trim();
  const state = String(address?.state ?? "").trim();
  const postalCode = String(address?.postal_code ?? "").trim();
  const phone = String(address?.recipient_phone ?? "").trim();

  if (line1.length < 3 || line1.length > 250) {
    return { valid: false, reason: "Address line 1 must be at least 3 characters." };
  }
  if (city.length < 2 || city.length > 100) {
    return { valid: false, reason: "City is required." };
  }
  if (state.length < 2 || state.length > 100) {
    return { valid: false, reason: "State is required." };
  }
  if (!PIN_PATTERN.test(postalCode)) {
    return { valid: false, reason: "Enter a valid 6-digit Indian PIN code." };
  }
  if (phone && !MOBILE_PATTERN.test(phone)) {
    return { valid: false, reason: "Recipient mobile number must be 10 digits." };
  }
  return {
    valid: true,
    normalized: {
      label: String(address?.label ?? "Home").trim() || "Home",
      recipient_name: String(address?.recipient_name ?? "").trim(),
      recipient_phone: phone,
      line1,
      line2,
      city,
      state,
      postal_code: postalCode,
      is_default: Boolean(address?.is_default)
    }
  };
}

export async function validateSavedAddressForShipping(address) {
  const local = validateAddressFields(address);
  if (!local.valid) {
    return { valid: false, reason: local.reason, delivery: null };
  }
  try {
    const delivery = await addressRequest(
      `/delivery/lookup?postal_code=${encodeURIComponent(local.normalized.postal_code)}`,
      { method: "GET" }
    );
    return {
      valid: true,
      reason: "",
      delivery,
      normalized: {
        ...local.normalized,
        city: delivery.city || local.normalized.city,
        state: delivery.state || local.normalized.state
      }
    };
  } catch (error) {
    return {
      valid: false,
      reason: error.message || "Delivery is unavailable for this PIN code.",
      delivery: null
    };
  }
}

export function listSavedAddresses() {
  return addressRequest("/customer/addresses", { method: "GET" });
}

export function createSavedAddress(payload) {
  return addressRequest("/customer/addresses", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function updateSavedAddress(addressId, payload) {
  return addressRequest(`/customer/addresses/${encodeURIComponent(addressId)}`, {
    method: "PUT",
    body: JSON.stringify(payload)
  });
}

export function setDefaultSavedAddress(addressId) {
  return addressRequest(`/customer/addresses/${encodeURIComponent(addressId)}/default`, {
    method: "PATCH"
  });
}

export function deleteSavedAddress(addressId) {
  return addressRequest(`/customer/addresses/${encodeURIComponent(addressId)}`, {
    method: "DELETE"
  });
}

export function formatAddressSummary(address) {
  return [
    address?.line1,
    address?.line2,
    [address?.city, address?.state].filter(Boolean).join(", "),
    address?.postal_code
  ].filter(Boolean).join(", ");
}
