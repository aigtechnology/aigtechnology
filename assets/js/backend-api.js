import { API_BASE_URL } from "./api-config.js?v=20261116-live";

export async function backendRequest(path, { headers = {}, ...options } = {}) {
  if (!API_BASE_URL) throw new Error("The production API URL has not been configured.");
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    credentials: options.credentials || "include",
    headers: { "Content-Type": "application/json", ...headers }
  });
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

export function saveCatalogProduct(catalogId, product, idToken) {
  const firstImage = Array.isArray(product.images) ? product.images[0] : null;
  const specs = product.specifications && typeof product.specifications === "object" ? product.specifications : {};
  const byLower = Object.fromEntries(Object.entries(specs).map(([k, v]) => [String(k).toLowerCase(), String(v || "")]));
  const storage = [byLower.ssd, byLower.hdd].filter(Boolean).join(" + ") || byLower.storage || null;
  return backendRequest("/catalog/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({
      catalog_id: catalogId,
      sku: product.sku || "",
      name: product.name,
      brand: product.brand || null,
      model: product.model || null,
      category: product.category || null,
      processor: product.processor || byLower.processor || null,
      ram: product.ram || byLower.ram || null,
      storage: product.storage || storage,
      price: product.price,
      base_price: product.basePrice ?? null,
      gst_enabled: product.gstEnabled !== false,
      gst_type: product.gstType === "exclude" ? "exclude" : "include",
      gst_rate: product.gstRate ?? 18,
      hsn_code: product.hsnCode || null,
      stock_quantity: product.stockQuantity,
      published: product.published,
      image_url: typeof firstImage === "string" ? firstImage : firstImage?.url || null,
      specifications: specs,
      upgrade_options: product.upgradeOptions || {}
    })
  });
}

export function generateCatalogSku(payload, idToken) {
  return backendRequest("/catalog/generate-sku", {
    method: "POST",
    headers: { Authorization: `Bearer ${idToken}` },
    body: JSON.stringify(payload)
  });
}

export function fetchBackendProducts() {
  return backendRequest("/products", { method: "GET" });
}

export function fetchBackendProduct(productRef) {
  return backendRequest(`/products/${encodeURIComponent(productRef)}`, { method: "GET" });
}

export function archiveCatalogProduct(catalogId, idToken) {
  return backendRequest(`/catalog/${encodeURIComponent(catalogId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${idToken}` }
  });
}
