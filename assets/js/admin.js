import { login, logout, watchAdmin } from "./auth.js";
import { auth } from "./firebase-client.js";
import { archiveCatalogProduct, generateCatalogSku, saveCatalogProduct } from "./backend-api.js?v=20261127-sku";
import { validateCatalogImport } from "./catalog-import.js?v=20261107-safe-catalog";
import {
  adminListCatalogProductsForImport, adminListEnquiries, adminListProducts, readAdminSettings, removeEnquiry,
  removeProduct, saveProduct, savePublicSettings, updateEnquiry, updateProductCheckoutFields
} from "./firestore.js?v=20261107-safe-catalog";
import { formatInr, resolveProductGst, round2 } from "./gst-pricing.js?v=20261127-gst";
import { generateProductSku, resolveConfigurationSku } from "./sku-generator.js?v=20261127-sku";
import { uploadHomepageMedia, uploadProductImage } from "./cloudinary.js";

const $ = selector => document.querySelector(selector);
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const dateText = value => value?.toDate ? value.toDate().toLocaleString() : "—";
const statusMessage = (node, text, error = false) => { node.textContent = text; node.dataset.state = error ? "error" : "success"; };
const show = (node, text) => { node.textContent = text; };
const defaultProductCategories = [
  "Desktop Computers", "Mini PCs", "Keyboards and Mice",
  "SSDs and Storage", "RAM and Components", "Computer Accessories"
];
let pendingCatalogImport = null;

function goLogin() { location.href = "login.html"; }

function loginPage() {
  const form = $("#login-form");
  if (!form) return;
  const status = $("#login-status");
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    status.textContent = "Signing in…";
    try {
      await login(form.elements.email.value.trim(), form.elements.password.value);
      location.href = "index.html";
    } catch (error) {
      statusMessage(status, `Sign-in failed: ${error.message}`, true);
    } finally { button.disabled = false; }
  });
  watchAdmin(({ user, isAdmin, error }) => {
    if (error) statusMessage(status, error, true);
    else if (user && isAdmin) location.href = "index.html";
    else if (user) statusMessage(status, "This account does not have administrator access.", true);
  });
}

function requireAdmin() {
  const app = $("#admin-app");
  const status = $("#admin-auth-status");
  watchAdmin(({ user, isAdmin, error }) => {
    if (error) { show(status, error); return; }
    if (!user) { goLogin(); return; }
    if (!isAdmin) { show(status, "This account does not have administrator access. Sign out and use an authorized administrator account."); return; }
    status.hidden = true;
    app.hidden = false;
    document.querySelectorAll("[data-admin-email]").forEach(el => { el.textContent = user.email || "Administrator"; });
    const signout = $("#sign-out");
    signout?.addEventListener("click", async () => { await logout(); goLogin(); });
    loadAdminPage().catch(error => {
      console.error("Admin page failed to load:", error);
      const message = $("#admin-message");
      if (message) statusMessage(message, error.message || "Could not load admin data.", true);
    });
  });
}

function navActive() {
  const current = location.pathname.split("/").pop() || "index.html";
  document.querySelectorAll(".admin-nav a").forEach(link => {
    if (link.getAttribute("href") === current) link.setAttribute("aria-current", "page");
    if (link.getAttribute("href") === "operations.html") link.textContent = "Flipkart & Website Orders";
  });
  document.querySelectorAll(".admin-nav").forEach(nav => {
    if (![...nav.querySelectorAll("a")].some(link => link.getAttribute("href") === "operations.html")) {
      const link = document.createElement("a");
      link.href = "operations.html";
      link.textContent = "Flipkart & Website Orders";
      nav.append(link);
    }
  });
}

async function loadAdminPage() {
  navActive();
  const app = $("#admin-app");
  const message = $("#admin-message");
  app.setAttribute("aria-busy", "true");
  if (message) {
    message.textContent = "Loading admin data…";
    message.dataset.state = "";
  }
  try {
    if (document.body.dataset.adminPage === "dashboard") await loadDashboard();
    if (document.body.dataset.adminPage === "products") await loadProducts();
    if (document.body.dataset.adminPage === "enquiries") await loadEnquiries();
    if (document.body.dataset.adminPage === "settings") await loadSettings();
    if (message) message.textContent = "";
  } finally {
    app.setAttribute("aria-busy", "false");
  }
}

async function loadDashboard() {
  const [products, enquiries] = await Promise.all([adminListProducts(), adminListEnquiries()]);
  $("#product-count").textContent = String(products.length);
  $("#enquiry-count").textContent = String(enquiries.length);
  $("#new-enquiry-count").textContent = String(enquiries.filter(item => item.status === "New").length);
  const recent = $("#recent-enquiries");
  recent.innerHTML = enquiries.slice(0, 5).map(item => `<tr><td>${escapeHtml(item.name)}</td><td>${escapeHtml(item.productName || "General enquiry")}</td><td>${escapeHtml(item.status)}</td><td>${escapeHtml(dateText(item.createdAt))}</td></tr>`).join("") || `<tr><td colspan="4">No enquiries have been received.</td></tr>`;
}

function productFormData(form) {
  const value = name => form.elements[name].value.trim();
  const parseSpecs = raw => {
    const result = {};
    for (const line of raw.split("\n").filter(Boolean)) {
      const split = line.indexOf(":");
      if (split < 1) throw new Error("Enter specifications one per line as Label: Value.");
      result[line.slice(0, split).trim()] = line.slice(split + 1).trim();
    }
    return result;
  };
  const images = value("images").split("\n").map(line => line.trim()).filter(Boolean).map(line => {
    const [url, alt = "", publicId = ""] = line.split("|").map(part => part.trim());
    let parsedUrl;
    try { parsedUrl = new URL(url); } catch { throw new Error("Enter a valid HTTPS product image URL."); }
    if (parsedUrl.protocol !== "https:" || !parsedUrl.hostname) throw new Error("Product image URLs must use HTTPS.");
    if (alt.length > 120 || publicId.length > 255) throw new Error("Image alt text or public ID is too long.");
    return { url: parsedUrl.href, alt: (alt || value("name")).slice(0, 120), ...(publicId ? { publicId } : {}) };
  });
  const readUpgradeOptions = (type, combined = false) => [...form.querySelectorAll(`[data-upgrade-editor="${type}"] [data-upgrade-row]`)].map(row => {
    const get = name => row.querySelector(`[data-upgrade-field="${name}"]`)?.value.trim() || "";
    const amount = Number(get("price"));
    const first = get(combined ? "ram" : "label");
    const second = combined ? get("ssd") : "";
    if (!first || (combined && !second) || !Number.isFinite(amount) || amount < 0) throw new Error(`Complete every ${combined ? "package" : type.toUpperCase()} upgrade row or remove it.`);
    const id = get("id") || `${type}-${first}-${second}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const stockValue = get("stock");
    if (stockValue && (!Number.isInteger(Number(stockValue)) || Number(stockValue) < 0)) throw new Error(`${type.toUpperCase()} stock must be a whole number of zero or more.`);
    const stock = stockValue ? { stock: Number(stockValue) } : {};
    return combined
      ? { id, ram: first, ssd: second, label: `${first} + ${second}`, price: amount, ...stock, included: row.querySelector('[data-upgrade-field="included"]')?.checked === true, available: row.querySelector('[data-upgrade-field="available"]')?.checked !== false }
      : { id, label: first, price: amount, ...stock, included: row.querySelector('[data-upgrade-field="included"]')?.checked === true, available: row.querySelector('[data-upgrade-field="available"]')?.checked !== false };
  });
  const readColourOptions = () => [...form.querySelectorAll('[data-upgrade-editor="colour"] [data-upgrade-row]')].map(row => {
    const get = name => row.querySelector(`[data-upgrade-field="${name}"]`)?.value.trim() || "";
    const label = get("label");
    const price = Number(get("price"));
    if (!label || !Number.isFinite(price) || price < 0) throw new Error("Complete every colour option or remove it.");
    const stockValue = get("stock");
    if (stockValue && (!Number.isInteger(Number(stockValue)) || Number(stockValue) < 0)) throw new Error("Colour stock must be a whole number of zero or more.");
    const id = get("id") || `colour-${label}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const image = get("image");
    if (image) { let parsed; try { parsed = new URL(image); } catch { throw new Error("Colour image URLs must use HTTPS."); } if (parsed.protocol !== "https:") throw new Error("Colour image URLs must use HTTPS."); }
    return { id, label, colour: get("colour") || "#d9e2ec", image, price, ...(stockValue ? { stock: Number(stockValue) } : {}), default: row.querySelector('[data-upgrade-field="default"]')?.checked === true, available: row.querySelector('[data-upgrade-field="available"]')?.checked !== false };
  });
  const specifications = parseSpecs(value("specifications"));
  [["Processor", "processorSpec"], ["RAM", "ramSpec"], ["HDD", "hddSpec"], ["SSD", "ssdSpec"]].forEach(([label, field]) => { if (value(field)) specifications[label] = value(field); });
  const gstEnabled = form.elements.gstEnabled ? form.elements.gstEnabled.checked : true;
  const gstType = form.elements.gstType ? form.elements.gstType.value : "include";
  const gstRateRaw = form.elements.gstRate ? form.elements.gstRate.value.trim() : "18";
  const gstRate = gstRateRaw === "" ? 18 : Number(gstRateRaw);
  if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100) throw new Error("GST rate must be between 0% and 100%.");
  const basePriceRaw = form.elements.basePrice ? form.elements.basePrice.value.trim() : "";
  const priceRaw = value("price");
  const hsnCode = form.elements.hsnCode ? form.elements.hsnCode.value.trim() : "";
  const hasAnyPrice = gstType === "exclude" ? (basePriceRaw !== "" || priceRaw !== "") : (priceRaw !== "" || basePriceRaw !== "");
  let computed = null;
  if (hasAnyPrice) {
    computed = resolveProductGst({
      price: priceRaw !== "" ? Number(priceRaw) : null,
      basePrice: basePriceRaw !== "" ? Number(basePriceRaw) : null,
      gstEnabled,
      gstType,
      gstRate
    });
  }
  return {
    name: value("name"), slug: value("slug"), brand: value("brand"), model: value("model"),
    category: value("category"), sku: value("sku"), description: value("description"),
    specifications, upgradeOptions: { processor: readUpgradeOptions("processor"), ram: readUpgradeOptions("ram"), hdd: readUpgradeOptions("hdd"), ssd: readUpgradeOptions("ssd"), combined: readUpgradeOptions("combined", true), colour: readColourOptions() }, condition: value("condition"),
    price: computed ? computed.finalPrice : null,
    finalPrice: computed ? computed.finalPrice : null,
    basePrice: computed ? computed.basePrice : null,
    gstAmount: computed ? computed.gstAmount : null,
    gstRate: round2(gstRate),
    gstType,
    gstEnabled,
    hsnCode,
    availability: value("availability"),
    stockQuantity: value("stockQuantity") ? Number(value("stockQuantity")) : null,
    warranty: value("warranty"), images, featured: form.elements.featured.checked,
    published: form.elements.published.checked,
    searchKeywords: [value("name"), value("brand"), value("model"), value("category"), value("sku")].join(" ").toLowerCase()
  };
}

function setupProductGstForm(form) {
  if (!form || form._syncGstPreview) return;
  const enabledInput = form.elements.gstEnabled;
  const typeSelect = form.elements.gstType;
  const presetSelect = form.querySelector("#p-gst-rate-preset");
  const rateInput = form.elements.gstRate;
  const baseInput = form.elements.basePrice;
  const priceInput = form.elements.price;
  const preview = form.querySelector("#p-gst-preview");
  if (!enabledInput || !typeSelect || !rateInput || !baseInput || !priceInput || !preview) return;

  const syncPresetFromRate = () => {
    const val = String(round2(rateInput.value || 0));
    const match = [...(presetSelect?.options || [])].find(opt => opt.value === val);
    if (presetSelect) presetSelect.value = match ? val : "custom";
  };

  const updatePreview = (sourceChanged = "") => {
    const gstEnabled = enabledInput.checked;
    const gstType = typeSelect.value === "exclude" ? "exclude" : "include";
    const gstRate = rateInput.value === "" ? 18 : Number(rateInput.value);
    rateInput.disabled = !gstEnabled;
    if (presetSelect) presetSelect.disabled = !gstEnabled;

    baseInput.readOnly = gstType === "include";
    priceInput.readOnly = gstType === "exclude";
    baseInput.classList.toggle("is-calculated-field", gstType === "include");
    priceInput.classList.toggle("is-calculated-field", gstType === "exclude");

    if (sourceChanged === "type") {
      if (gstType === "exclude" && baseInput.value === "" && priceInput.value !== "") {
        baseInput.value = priceInput.value;
      } else if (gstType === "include" && priceInput.value === "" && baseInput.value !== "") {
        priceInput.value = baseInput.value;
      }
    }

    const activeRaw = gstType === "exclude" ? baseInput.value.trim() : priceInput.value.trim();
    if (!activeRaw || !Number.isFinite(Number(activeRaw)) || Number(activeRaw) < 0) {
      if (gstType === "exclude") priceInput.value = "";
      else baseInput.value = "";
      preview.textContent = "Enter a valid price to preview the Base Price, GST amount, and Final Selling Price.";
      return;
    }

    const calc = resolveProductGst({
      price: gstType === "include" ? Number(priceInput.value) : null,
      basePrice: gstType === "exclude" ? Number(baseInput.value) : null,
      gstEnabled,
      gstType,
      gstRate: Number.isFinite(gstRate) ? gstRate : 18
    });

    if (gstType === "exclude") priceInput.value = String(calc.finalPrice);
    else baseInput.value = String(calc.basePrice);

    preview.innerHTML = calc.gstRate > 0
      ? `<strong>Base Price:</strong> ${escapeHtml(formatInr(calc.basePrice, { exactDecimals: true }))} + <strong>GST (${escapeHtml(String(calc.gstRate))}%):</strong> ${escapeHtml(formatInr(calc.gstAmount, { exactDecimals: true }))} = <strong>Final Selling Price:</strong> ${escapeHtml(formatInr(calc.finalPrice, { exactDecimals: true }))}`
      : `<strong>GST disabled / 0%</strong> · <strong>Base Price = Final Selling Price:</strong> ${escapeHtml(formatInr(calc.finalPrice, { exactDecimals: true }))}`;
  };

  presetSelect?.addEventListener("change", () => {
    if (presetSelect.value !== "custom") {
      rateInput.value = presetSelect.value;
      updatePreview("rate");
    } else {
      rateInput.focus();
    }
  });
  rateInput.addEventListener("input", () => { syncPresetFromRate(); updatePreview("rate"); });
  enabledInput.addEventListener("change", () => updatePreview("enabled"));
  typeSelect.addEventListener("change", () => updatePreview("type"));
  baseInput.addEventListener("input", () => updatePreview("base"));
  priceInput.addEventListener("input", () => updatePreview("price"));

  form._syncGstPreview = () => {
    syncPresetFromRate();
    updatePreview();
  };
  form._syncGstPreview();
}

function ensureUpgradeFields(form) {
  if (form.querySelector("[data-upgrade-fields]")) return;
  const panel = document.createElement("div");
  panel.dataset.upgradeFields = "true";
  panel.className = "field full";
  panel.innerHTML = `<h3>Specifications and hardware upgrades</h3><p><small>Choose the product specifications, then use Add option to create customer-facing upgrade dropdowns. Prices are additional to the base product price.</small></p><div class="form-grid"><div class="field"><label>Processor</label><input name="processorSpec" list="processor-values"><datalist id="processor-values"><option>Intel Core i5 6th Gen</option><option>Intel Core i7 8th Gen</option><option>AMD Ryzen 5</option><option>AMD A8</option></datalist></div><div class="field"><label>RAM</label><select name="ramSpec"><option value="">Not specified</option><option>4GB DDR3</option><option>8GB DDR3</option><option>8GB DDR4</option><option>16GB DDR4</option><option>32GB DDR4</option></select></div><div class="field"><label>HDD</label><select name="hddSpec"><option value="">Not specified</option><option>250GB HDD</option><option>320GB HDD</option><option>500GB HDD</option><option>1TB HDD</option><option>2TB HDD</option></select></div><div class="field"><label>SSD</label><select name="ssdSpec"><option value="">Not specified</option><option>128GB SSD</option><option>256GB SSD</option><option>512GB SSD</option><option>1TB SSD</option></select></div></div><div class="upgrade-editor-grid"><div data-upgrade-editor="processor"><h4>Processor upgrade options</h4><div data-upgrade-rows></div><button class="button button-secondary button-small" type="button" data-add-upgrade="processor">+ Add Processor option</button></div><div data-upgrade-editor="ram"><h4>RAM upgrade options</h4><div data-upgrade-rows></div><button class="button button-secondary button-small" type="button" data-add-upgrade="ram">+ Add RAM option</button></div><div data-upgrade-editor="hdd"><h4>HDD upgrade options</h4><div data-upgrade-rows></div><button class="button button-secondary button-small" type="button" data-add-upgrade="hdd">+ Add HDD option</button></div><div data-upgrade-editor="ssd"><h4>SSD upgrade options</h4><div data-upgrade-rows></div><button class="button button-secondary button-small" type="button" data-add-upgrade="ssd">+ Add SSD option</button></div><div data-upgrade-editor="combined"><h4>RAM + SSD packages</h4><div data-upgrade-rows></div><button class="button button-secondary button-small" type="button" data-add-upgrade="combined">+ Add package</button></div><div data-upgrade-editor="colour"><h4>Product colour options</h4><p><small>Optional. Upload a separate Cloudinary image for each colour when needed.</small></p><div data-upgrade-rows></div><button class="button button-secondary button-small" type="button" data-add-upgrade="colour">+ Add colour</button></div></div><div id="admin-variant-preview" class="admin-variant-preview" hidden></div>`;
  form.querySelector("[name=specifications]")?.closest(".field")?.insertAdjacentElement("beforebegin", panel);
  panel.querySelector("h3").textContent = "Default installed specifications";
  panel.querySelector("h3")?.insertAdjacentHTML("afterend", "<p><small>These fields describe what is already installed. They do not add an upgrade charge.</small></p>");
  panel.querySelector(".upgrade-editor-grid")?.insertAdjacentHTML("beforebegin", "<h3 class=\"upgrade-section-heading\">Customer upgrade options</h3>");
  const choices = { processor: ["Intel Core i3", "Intel Core i5", "Intel Core i7", "AMD Ryzen 5", "AMD Ryzen 7"], ram: ["4GB DDR3", "8GB DDR3", "8GB DDR4", "16GB DDR4", "32GB DDR4"], hdd: ["250GB HDD", "320GB HDD", "500GB HDD", "1TB HDD", "2TB HDD"], ssd: ["128GB SSD", "256GB SSD", "512GB SSD", "1TB SSD"] };
  panel.insertAdjacentHTML("beforeend", Object.entries(choices).map(([type, values]) => `<datalist id="upgrade-${type}-values">${values.map(value => `<option value="${escapeHtml(value)}">`).join("")}</datalist>`).join(""));
  const addRow = (type, data = {}) => {
    const combined = type === "combined";
    const row = document.createElement("div");
    row.dataset.upgradeRow = "true";
    const options = list => list.map(item => `<option value="${escapeHtml(item)}"${item === data.label ? " selected" : ""}>${escapeHtml(item)}</option>`).join("");
    if (type === "colour") row.innerHTML = `<input data-upgrade-field="label" aria-label="Colour name" placeholder="Colour name" value="${escapeHtml(data.label || "")}"><input data-upgrade-field="colour" type="color" aria-label="Colour swatch" value="${escapeHtml(data.colour || "#d9e2ec")}"><input data-upgrade-field="image" placeholder="Cloudinary image URL" value="${escapeHtml(data.image || "")}" maxlength="500"><input type="file" accept="image/jpeg,image/png,image/webp" data-colour-upload title="Upload colour image"><input type="number" min="0" step="0.01" data-upgrade-field="price" value="${escapeHtml(data.price ?? 0)}" placeholder="Extra price"><input type="number" min="0" step="1" data-upgrade-field="stock" value="${escapeHtml(data.stock ?? "")}" placeholder="Stock (optional)"><input type="hidden" data-upgrade-field="id" value="${escapeHtml(data.id || "")}"><label class="upgrade-check"><input type="checkbox" data-upgrade-field="default"${data.default ? " checked" : ""}> Default</label><label class="upgrade-check"><input type="checkbox" data-upgrade-field="available"${data.available !== false ? " checked" : ""}> Available</label><button class="button button-small button-danger" type="button" data-remove-upgrade>Remove</button>`;
    else row.innerHTML = combined
      ? `<input data-upgrade-field="ram" list="upgrade-ram-values" aria-label="Package RAM" placeholder="RAM configuration" value="${escapeHtml(data.ram || "")}"><input data-upgrade-field="ssd" list="upgrade-ssd-values" aria-label="Package SSD" placeholder="SSD configuration" value="${escapeHtml(data.ssd || "")}">`
      : `<input data-upgrade-field="label" list="upgrade-${type}-values" aria-label="${type.toUpperCase()} configuration" placeholder="Enter or select ${type.toUpperCase()} configuration" value="${escapeHtml(data.label || "")}">`;
    if (combined) { row.querySelector('[data-upgrade-field="ram"]').value = data.ram || ""; row.querySelector('[data-upgrade-field="ssd"]').value = data.ssd || ""; }
    row.insertAdjacentHTML("beforeend", `<input type="hidden" data-upgrade-field="id" value="${escapeHtml(data.id || "")}"><input type="number" min="0" step="0.01" data-upgrade-field="price" value="${escapeHtml(data.price ?? 0)}" placeholder="Extra price (₹)"><label class="upgrade-check"><input type="checkbox" data-upgrade-field="included"${data.included ? " checked" : ""}> Included</label><label class="upgrade-check"><input type="checkbox" data-upgrade-field="available"${data.available !== false ? " checked" : ""}> Available</label><button class="button button-small button-danger" type="button" data-remove-upgrade>Remove</button>`);
    if (type !== "colour") row.querySelector('[data-upgrade-field="price"]')?.insertAdjacentHTML("afterend", `<input type="number" min="0" step="1" data-upgrade-field="stock" value="${escapeHtml(data.stock ?? "")}" placeholder="Stock (optional)">`);
    row.querySelector("[data-remove-upgrade]").addEventListener("click", () => row.remove());
    panel.querySelector(`[data-upgrade-editor="${type}"] [data-upgrade-rows]`).append(row);
  };
  panel.querySelectorAll("[data-add-upgrade]").forEach(button => button.addEventListener("click", () => addRow(button.dataset.addUpgrade)));
  panel.addEventListener("change", async event => {
    const defaultInput = event.target.closest('[data-upgrade-field="default"]');
    if (defaultInput?.checked) panel.querySelectorAll('[data-upgrade-editor="colour"] [data-upgrade-field="default"]').forEach(input => { if (input !== defaultInput) input.checked = false; });
    const input = event.target.closest("[data-colour-upload]");
    if (!input || !input.files?.[0]) return;
    const row = input.closest("[data-upgrade-row]");
    try { input.disabled = true; const image = await uploadProductImage(input.files[0]); row.querySelector('[data-upgrade-field="image"]').value = image.url; }
    catch (error) { statusMessage($("#admin-message"), `Colour image upload failed: ${error.message}`, true); }
    finally { input.disabled = false; input.value = ""; }
  });
  panel._addUpgradeRow = addRow;
}

function fillUpgradeFields(form, product) {
  const specs = product.specifications || {};
  for (const [label, field] of [["Processor", "processorSpec"], ["RAM", "ramSpec"], ["HDD", "hddSpec"], ["SSD", "ssdSpec"]]) if (form.elements[field]) form.elements[field].value = specs[label] || "";
  form.querySelectorAll("[data-upgrade-rows]").forEach(rows => { rows.innerHTML = ""; });
  for (const type of ["processor", "ram", "hdd", "ssd", "combined", "colour"]) for (const option of (product.upgradeOptions?.[type] || [])) form.querySelector("[data-upgrade-fields]")._addUpgradeRow(type, option);
  form._renderVariantPreview?.();
}

function setupAdminImagePreview(form) {
  if (!form || form._renderImagePreview) return;
  const preview = $("#product-image-preview");
  const fileInput = $("#product-image-file");
  const urlsField = form.elements.images;
  if (!preview || !urlsField) return;
  let objectUrls = [];

  const render = () => {
    objectUrls.forEach(url => URL.revokeObjectURL(url));
    objectUrls = [];
    const cards = [];
    const lines = urlsField.value.split("\n").map(line => line.trim()).filter(Boolean);
    for (const line of lines) {
      const [url, alt = "Saved product image"] = line.split("|").map(part => part.trim());
      if (/^https:\/\//i.test(url)) {
        cards.push(`<div class="admin-image-preview-card"><div class="admin-image-preview-frame"><img class="product-image" src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" loading="lazy"></div><small title="${escapeHtml(alt)}">${escapeHtml(alt || "Saved image")}</small></div>`);
      }
    }
    const files = [...(fileInput?.files || [])];
    for (const file of files) {
      const blobUrl = URL.createObjectURL(file);
      objectUrls.push(blobUrl);
      cards.push(`<div class="admin-image-preview-card"><div class="admin-image-preview-frame"><img class="product-image" src="${escapeHtml(blobUrl)}" alt="${escapeHtml(file.name)}"></div><small title="${escapeHtml(file.name)}">Pending upload: ${escapeHtml(file.name)}</small></div>`);
    }
    preview.innerHTML = cards.join("");
  };

  urlsField.addEventListener("input", render);
  fileInput?.addEventListener("change", render);
  form._renderImagePreview = render;
  render();
}

function setupAdminSkuAndVariants(form, getProductsList) {
  if (!form || form._syncSkuPreview) return;
  const skuInput = form.elements.sku;
  const generateBtn = $("#generate-sku-btn");
  const copyBtn = $("#copy-sku-btn");
  const variantBox = $("#admin-variant-preview");
  if (!skuInput) return;

  const currentExistingSkus = () => {
    const editingId = form.elements.productId?.value || "";
    return (getProductsList() || [])
      .filter(p => p.id !== editingId && p.sku)
      .map(p => p.sku);
  };

  const buildLocalSku = () => generateProductSku({
    name: form.elements.name?.value.trim() || "",
    category: form.elements.category?.value.trim() || "",
    brand: form.elements.brand?.value.trim() || "",
    model: form.elements.model?.value.trim() || "",
    processor: form.elements.processorSpec?.value.trim() || "",
    ram: form.elements.ramSpec?.value.trim() || "",
    ssd: form.elements.ssdSpec?.value.trim() || "",
    hdd: form.elements.hddSpec?.value.trim() || ""
  }, currentExistingSkus());

  const renderVariantPreview = () => {
    if (!variantBox) return;
    const baseSku = skuInput.value.trim() || buildLocalSku();
    const productSnap = {
      name: form.elements.name?.value.trim() || "",
      category: form.elements.category?.value.trim() || "",
      brand: form.elements.brand?.value.trim() || "",
      model: form.elements.model?.value.trim() || "",
      sku: baseSku,
      price: form.elements.price?.value ? Number(form.elements.price.value) : 0,
      basePrice: form.elements.basePrice?.value ? Number(form.elements.basePrice.value) : null,
      gstEnabled: form.elements.gstEnabled?.checked !== false,
      gstType: form.elements.gstType?.value || "include",
      gstRate: form.elements.gstRate?.value ? Number(form.elements.gstRate.value) : 18,
      specifications: {
        Processor: form.elements.processorSpec?.value.trim() || "",
        RAM: form.elements.ramSpec?.value.trim() || "",
        SSD: form.elements.ssdSpec?.value.trim() || "",
        HDD: form.elements.hddSpec?.value.trim() || ""
      },
      upgradeOptions: {}
    };
    const rows = [];
    for (const type of ["processor", "ram", "hdd", "ssd", "combined", "colour"]) {
      const entries = [...form.querySelectorAll(`[data-upgrade-editor="${type}"] [data-upgrade-row]`)].map((row, idx) => {
        const get = name => row.querySelector(`[data-upgrade-field="${name}"]`)?.value.trim() || "";
        const label = type === "combined" ? `${get("ram")} + ${get("ssd")}` : get("label");
        const id = get("id") || `${type}-${idx}`;
        const price = Number(get("price") || 0);
        return label ? { id, label, ram: get("ram"), ssd: get("ssd"), price } : null;
      }).filter(Boolean);
      productSnap.upgradeOptions[type] = entries;
      for (const opt of entries) {
        const cfg = { [type]: opt.id };
        const variantSku = resolveConfigurationSku(productSnap, cfg);
        const gst = resolveProductGst(productSnap, opt.price);
        rows.push(`<tr><td>${escapeHtml(type.toUpperCase())}: ${escapeHtml(opt.label)}</td><td><span class="sku-badge">${escapeHtml(variantSku)}</span></td><td>${escapeHtml(formatInr(gst.finalPrice, { exactDecimals: true }))}</td></tr>`);
      }
    }
    if (!rows.length) {
      variantBox.hidden = true;
      variantBox.innerHTML = "";
      return;
    }
    variantBox.hidden = false;
    variantBox.innerHTML = `<strong>Generated Upgrade Variant SKUs</strong><table><thead><tr><th>Upgrade Option</th><th>Dynamic Variant SKU</th><th>Final Price (incl. GST)</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
  };

  const syncSkuIfAuto = () => {
    if (!form.elements.productId?.value && skuInput.dataset.manualSku !== "true") {
      skuInput.value = buildLocalSku();
    }
    renderVariantPreview();
  };

  skuInput.addEventListener("input", () => {
    skuInput.dataset.manualSku = skuInput.value.trim() ? "true" : "false";
    renderVariantPreview();
  });

  ["name", "category", "brand", "model", "processorSpec", "ramSpec", "hddSpec", "ssdSpec", "price", "basePrice", "gstRate", "gstType", "gstEnabled"].forEach(fieldName => {
    form.elements[fieldName]?.addEventListener("input", syncSkuIfAuto);
    form.elements[fieldName]?.addEventListener("change", syncSkuIfAuto);
  });
  form.querySelector("[data-upgrade-fields]")?.addEventListener("input", renderVariantPreview);
  form.querySelector("[data-upgrade-fields]")?.addEventListener("change", renderVariantPreview);
  form.querySelector("[data-upgrade-fields]")?.addEventListener("click", event => {
    if (event.target.closest("[data-add-upgrade], [data-remove-upgrade]")) {
      window.setTimeout(renderVariantPreview, 0);
    }
  });

  generateBtn?.addEventListener("click", async () => {
    skuInput.dataset.manualSku = "false";
    const localCandidate = buildLocalSku();
    skuInput.value = localCandidate;
    renderVariantPreview();
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (idToken && form.elements.name?.value.trim()) {
        const res = await generateCatalogSku({
          catalog_id: form.elements.productId?.value || null,
          name: form.elements.name.value.trim(),
          brand: form.elements.brand?.value.trim() || null,
          model: form.elements.model?.value.trim() || null,
          category: form.elements.category?.value.trim() || null,
          processor: form.elements.processorSpec?.value.trim() || null,
          ram: form.elements.ramSpec?.value.trim() || null,
          ssd: form.elements.ssdSpec?.value.trim() || null,
          hdd: form.elements.hddSpec?.value.trim() || null
        }, idToken);
        if (res?.sku) {
          skuInput.value = res.sku;
          renderVariantPreview();
        }
      }
    } catch { /* fallback local SKU already populated */ }
  });

  copyBtn?.addEventListener("click", async () => {
    if (!skuInput.value.trim()) return;
    try {
      await navigator.clipboard.writeText(skuInput.value.trim());
      copyBtn.textContent = "Copied";
      window.setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
    } catch { /* ignore clipboard errors */ }
  });

  form._syncSkuPreview = syncSkuIfAuto;
  form._renderVariantPreview = renderVariantPreview;
  syncSkuIfAuto();
}

function attachCatalogImport() {
  let fileInput = $("#catalog-mapping-file");
  if (!fileInput && $("#sync-catalog")) {
    const panel = document.createElement("section");
    panel.className = "panel";
    panel.innerHTML = `<h2 style="font-size:1.35rem">Controlled Firebase catalog import</h2><p>Download the mapping template, enter an approved SKU and actual numeric stock for each product, then run a read-only dry run. Existing prices and publish status are never changed by this import.</p><p><a href="../FIREBASE_PRODUCT_MAPPING_IMPORT_TEMPLATE.csv" download>Download the CSV template</a></p><div class="field"><label for="catalog-mapping-file">Completed mapping CSV</label><input id="catalog-mapping-file" type="file" accept=".csv,text/csv"></div><button id="catalog-import-dry-run" class="button button-secondary" type="button">Run dry run</button> <button id="catalog-import-apply" class="button" type="button" disabled>Apply reviewed mapping</button><a id="catalog-import-audit" hidden>Download import audit log</a><pre id="catalog-import-preview" role="status" style="white-space:pre-wrap;overflow-wrap:anywhere"></pre>`;
    $("#sync-catalog").closest(".panel").insertAdjacentElement("afterend", panel);
    fileInput = $("#catalog-mapping-file");
  }
  const dryRunButton = $("#catalog-import-dry-run");
  const applyButton = $("#catalog-import-apply");
  const output = $("#catalog-import-preview");
  if (!fileInput || !dryRunButton || !applyButton || dryRunButton.dataset.bound === "true") return;
  dryRunButton.dataset.bound = "true";
  fileInput.addEventListener("change", () => {
    pendingCatalogImport = null;
    applyButton.disabled = true;
    output.textContent = "";
  });
  dryRunButton.addEventListener("click", async () => {
    const file = fileInput.files?.[0];
    if (!file) return statusMessage($("#admin-message"), "Choose the completed catalog mapping CSV first.", true);
    dryRunButton.disabled = true;
    applyButton.disabled = true;
    fileInput.disabled = true;
    output.textContent = "Validating the mapping against the current Firebase catalog…";
    try {
      const products = await adminListCatalogProductsForImport();
      if (products.length === 1000) throw new Error("The catalog reached the 1,000-product safety limit. No import was run.");
      const result = validateCatalogImport(await file.text(), products);
      pendingCatalogImport = result.valid ? result.rows : null;
      output.textContent = result.rows.map(row =>
        `Line ${row.line}: ${row.id || "(missing ID)"} — ${row.product?.name || "unknown product"}; SKU ${row.sku || "(missing)"}; stock ${row.stockQuantity}${row.errors.length ? `; INVALID: ${row.errors.join(" ")}` : "; valid"}`
      ).join("\n");
      if (result.valid) {
        applyButton.disabled = false;
        statusMessage($("#admin-message"), `Dry run passed for ${result.rows.length} products. No data has been changed.`);
      } else {
        statusMessage($("#admin-message"), "Dry run failed. Correct every reported issue; no data has been changed.", true);
      }
    } catch (error) {
      pendingCatalogImport = null;
      output.textContent = error.message;
      statusMessage($("#admin-message"), `Catalog dry run failed: ${error.message}`, true);
    } finally {
      dryRunButton.disabled = false;
      fileInput.disabled = false;
    }
  });
  applyButton.addEventListener("click", async () => {
    if (!pendingCatalogImport?.length) return;
    const rows = pendingCatalogImport;
    if (!confirm(`Apply the reviewed SKU and numeric stock values to ${rows.length} Firebase products, then sync them to the checkout backend? This will not change prices, images, or publish status.`)) return;
    applyButton.disabled = true;
    fileInput.disabled = true;
    const audit = [];
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Sign in again before applying catalog mappings.");
      for (const row of rows) {
        const record = {
          firebase_document_id: row.id,
          product_name: row.product.name,
          previous_sku: row.product.sku || "",
          proposed_sku: row.sku,
          previous_stock: row.product.stockQuantity ?? "",
          stock_quantity: row.stockQuantity,
          firebase_status: "not written",
          backend_status: "not attempted"
        };
        try {
          await updateProductCheckoutFields(row.id, { sku: row.sku, stockQuantity: row.stockQuantity });
          record.firebase_status = "written";
          try {
            const synced = await saveCatalogProduct(row.id, {
              ...row.product,
              sku: row.sku,
              stockQuantity: row.stockQuantity
            }, idToken);
            record.backend_status = synced.synced ? "synced" : `skipped: ${synced.reason || "backend rejected product"}`;
          } catch (error) {
            record.backend_status = `failed: ${error.message}`;
          }
        } catch (error) {
          record.firebase_status = `failed: ${error.message}`;
        }
        audit.push(record);
      }
      const completed = audit.filter(row => row.firebase_status === "written" && row.backend_status === "synced").length;
      output.textContent = JSON.stringify({ completed_at: new Date().toISOString(), results: audit }, null, 2);
      const failures = audit.length - completed;
      statusMessage($("#admin-message"), `Catalog mapping completed: ${completed}/${audit.length} written to Firebase and synced to backend; ${failures} need review. Download the audit log below.`, failures > 0);
      const blob = new Blob([JSON.stringify({ completed_at: new Date().toISOString(), results: audit }, null, 2)], { type: "application/json" });
      const download = $("#catalog-import-audit");
      download.href = URL.createObjectURL(blob);
      download.hidden = false;
      download.download = `catalog-sync-audit-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
      pendingCatalogImport = null;
      await loadProducts();
    } catch (error) {
      statusMessage($("#admin-message"), `Catalog import stopped: ${error.message}`, true);
    } finally {
      applyButton.disabled = true;
      fileInput.disabled = false;
    }
  });
}

let adminProductsCache = [];

async function loadProducts() {
  const form = $("#product-form");
  ensureUpgradeFields(form);
  setupProductGstForm(form);
  setupAdminImagePreview(form);
  setupAdminSkuAndVariants(form, () => adminProductsCache);
  const status = $("#admin-message");
  const list = $("#product-list");
  const [products, settings] = await Promise.all([adminListProducts(), readAdminSettings()]);
  adminProductsCache = products;
  const hasConfiguredCategories = Array.isArray(settings.categories) && settings.categories.length > 0;
  const configuredCategories = hasConfiguredCategories ? settings.categories : defaultProductCategories;
  const categories = [...new Map([...configuredCategories, ...products.map(product => product.category)]
    .map(category => String(category || "").trim())
    .filter(Boolean)
    .map(category => [category.toLowerCase(), category])).values()].sort((a, b) => a.localeCompare(b));
  const categorySelect = form.elements.category;
  const selectedCategory = categorySelect.value;
  categorySelect.innerHTML = `<option value="">Select category</option>${categories.map(category => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("")}`;
  if (categories.includes(selectedCategory)) categorySelect.value = selectedCategory;
  list.innerHTML = products.map(product => {
    const pricing = resolveProductGst(product);
    const priceCell = pricing.hasPrice
      ? `<strong>${escapeHtml(formatInr(pricing.finalPrice))}</strong><br><small>Base ${escapeHtml(formatInr(pricing.basePrice))} + ${pricing.gstRate > 0 ? `GST ${escapeHtml(String(pricing.gstRate))}% (${pricing.gstType === "exclude" ? "Excl." : "Incl."})` : "GST Off"}</small>`
      : "On enquiry";
    const skuCell = product.sku
      ? `<span class="sku-badge">${escapeHtml(product.sku)}</span> <button class="button button-secondary button-small" type="button" data-copy-sku="${escapeHtml(product.sku)}">Copy</button>`
      : `<span class="muted">—</span>`;
    return `<tr><td>${escapeHtml(product.name)}</td><td>${skuCell}</td><td>${escapeHtml(product.category)}</td><td>${priceCell}</td><td>${product.published ? "Published" : "Draft"}</td><td><div class="admin-actions"><button class="button button-secondary button-small" type="button" data-edit="${escapeHtml(product.id)}">Edit</button><button class="button button-small" type="button" data-delete="${escapeHtml(product.id)}">Delete</button></div></td></tr>`;
  }).join("") || `<tr><td colspan="6">No products yet. Add a product using the form.</td></tr>`;
  list.querySelectorAll("[data-copy-sku]").forEach(btn => btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(btn.dataset.copySku);
      btn.textContent = "Copied";
      window.setTimeout(() => { btn.textContent = "Copy"; }, 1200);
    } catch { /* ignore clipboard errors */ }
  }));
  const syncCatalogButton = $("#sync-catalog");
  if (syncCatalogButton && syncCatalogButton.dataset.bound !== "true") {
    syncCatalogButton.dataset.bound = "true";
    syncCatalogButton.addEventListener("click", async () => {
      if (!confirm("Sync the current Firebase catalog to the checkout backend? This does not change Firebase data.")) return;
      syncCatalogButton.disabled = true;
      const failures = [];
      let synced = 0;
      let checkoutEnabled = 0;
      try {
        const currentProducts = await adminListProducts();
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) throw new Error("Sign in again before syncing the catalog.");
        for (const product of currentProducts) {
          try {
            const result = await saveCatalogProduct(product.id, product, idToken);
            if (result.synced) synced += 1;
            if (result.checkout_enabled) checkoutEnabled += 1;
            else if (!result.synced) failures.push(`${product.name}: ${result.reason}`);
          } catch (error) {
            failures.push(`${product.name}: ${error.message}`);
          }
          attachCatalogImport();
        }
        statusMessage(status, `Catalog sync finished: ${synced} synced, ${checkoutEnabled} ready for online checkout, ${failures.length} skipped or failed.${failures.length ? ` ${failures.join(" | ")}` : ""}`, failures.length > 0);
      } catch (error) {
        statusMessage(status, `Catalog sync failed: ${error.message}`, true);
      } finally {
        syncCatalogButton.disabled = false;
      }
    });
  }
  list.querySelectorAll("[data-edit]").forEach(button => button.addEventListener("click", () => {
    const product = products.find(item => item.id === button.dataset.edit);
    if (!product) return;
    for (const key of ["name", "slug", "brand", "model", "sku", "description", "condition", "price", "availability", "stockQuantity", "warranty"]) form.elements[key].value = product[key] ?? "";
    if (form.elements.gstEnabled) form.elements.gstEnabled.checked = product.gstEnabled !== false;
    if (form.elements.gstType) form.elements.gstType.value = product.gstType === "exclude" ? "exclude" : "include";
    if (form.elements.gstRate) form.elements.gstRate.value = product.gstRate ?? 18;
    if (form.elements.basePrice) form.elements.basePrice.value = product.basePrice ?? "";
    if (form.elements.hsnCode) form.elements.hsnCode.value = product.hsnCode ?? "";
    categorySelect.value = categories.find(category => category.toLowerCase() === String(product.category || "").trim().toLowerCase()) || "";
    form.elements.specifications.value = Object.entries(product.specifications || {}).map(([key, value]) => `${key}: ${value}`).join("\n");
    fillUpgradeFields(form, product);
    form.elements.images.value = (product.images || []).map(image => `${image.url || image}${image.alt ? ` | ${image.alt}` : ""}${image.publicId ? ` | ${image.publicId}` : ""}`).join("\n");
    form.elements.featured.checked = Boolean(product.featured);
    form.elements.published.checked = Boolean(product.published);
    form.elements.productId.value = product.id;
    form.elements.sku.dataset.manualSku = product.sku ? "true" : "false";
    form._syncGstPreview?.();
    form._renderImagePreview?.();
    form._renderVariantPreview?.();
    $("#product-form-title").textContent = "Edit product";
    form.scrollIntoView({ behavior: "smooth" });
  }));
  list.querySelectorAll("[data-delete]").forEach(button => button.addEventListener("click", async () => {
    if (!confirm("Delete this product? This cannot be undone.")) return;
    button.disabled = true;
    try {
      const idToken = await auth.currentUser.getIdToken();
      await archiveCatalogProduct(button.dataset.delete, idToken);
      await removeProduct(button.dataset.delete);
      await loadProducts();
    }
    catch (error) { statusMessage(status, `Could not delete product: ${error.message}`, true); }
  }));
  if (form.dataset.bound !== "true") {
    form.dataset.bound = "true";
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      try {
        const data = productFormData(form);
        if (!data.name || !data.slug || !data.category || !data.condition) throw new Error("Name, slug, category, and condition are required.");
        if (![...categorySelect.options].some(option => option.value.toLowerCase() === data.category.toLowerCase())) throw new Error("Choose a category from the category list.");
        if (data.price !== null && (!Number.isFinite(data.price) || data.price < 0)) throw new Error("Enter a valid non-negative price.");
        if (data.stockQuantity !== null && (!Number.isInteger(data.stockQuantity) || data.stockQuantity < 0)) throw new Error("Stock quantity must be a non-negative whole number.");
        const id = form.elements.productId.value;
        if (!data.sku) {
          data.sku = generateProductSku({
            name: data.name,
            category: data.category,
            brand: data.brand,
            model: data.model,
            processor: data.specifications?.Processor || "",
            ram: data.specifications?.RAM || "",
            ssd: data.specifications?.SSD || "",
            hdd: data.specifications?.HDD || ""
          }, adminProductsCache.filter(p => p.id !== id && p.sku).map(p => p.sku));
          form.elements.sku.value = data.sku;
        }
        const duplicate = adminProductsCache.find(p => p.id !== id && p.sku && p.sku.toLowerCase() === data.sku.toLowerCase());
        if (duplicate) throw new Error(`SKU "${data.sku}" is already assigned to "${duplicate.name}". Click Generate for a unique SKU.`);
        const saved = await saveProduct(id, data);
        const catalogId = id || saved.id;
        try {
          const idToken = await auth.currentUser.getIdToken();
          const result = await saveCatalogProduct(catalogId, data, idToken);
          statusMessage(status, !result.synced
            ? `Product saved, but it could not be synced: ${result.reason}.`
            : result.checkout_enabled
            ? `Product saved and synced (SKU: ${result.sku || data.sku}). It is available for online checkout.`
            : `Product saved and synced (SKU: ${result.sku || data.sku}). Online checkout needs a published product with a SKU and price; stock may also be required.`);
        } catch (syncError) {
          statusMessage(status, `Product was saved to Firebase, but checkout catalog sync failed: ${syncError.message}. Save again after the backend is available.`, true);
          await loadProducts();
          return;
        }
        form.reset();
        form.elements.productId.value = "";
        form.elements.sku.dataset.manualSku = "false";
        if (form.elements.gstEnabled) form.elements.gstEnabled.checked = true;
        if (form.elements.gstType) form.elements.gstType.value = "include";
        if (form.elements.gstRate) form.elements.gstRate.value = "18";
        form._syncGstPreview?.();
        form._renderImagePreview?.();
        form._syncSkuPreview?.();
        $("#product-form-title").textContent = "Add product";
        await loadProducts();
      } catch (error) { statusMessage(status, error.message, true); }
      finally { button.disabled = false; }
    });
    $("#clear-product-form").addEventListener("click", () => {
      form.reset();
      form.elements.productId.value = "";
      form.elements.sku.dataset.manualSku = "false";
      if (form.elements.gstEnabled) form.elements.gstEnabled.checked = true;
      if (form.elements.gstType) form.elements.gstType.value = "include";
      if (form.elements.gstRate) form.elements.gstRate.value = "18";
      form._syncGstPreview?.();
      form._renderImagePreview?.();
      form._syncSkuPreview?.();
      $("#product-form-title").textContent = "Add product";
    });
    $("#add-category").addEventListener("click", async () => {
      const input = $("#new-category");
      const category = input.value.trim();
      if (!category) return statusMessage(status, "Enter a category name.", true);
      if (category.length > 80) return statusMessage(status, "Category names must be 80 characters or fewer.", true);
      const existing = [...categorySelect.options].map(option => option.value).filter(Boolean);
      if (existing.some(item => item.toLowerCase() === category.toLowerCase())) {
        categorySelect.value = existing.find(item => item.toLowerCase() === category.toLowerCase());
        return statusMessage(status, "That category already exists.");
      }
      if (existing.length >= 30) return statusMessage(status, "You can add up to 30 product categories.", true);
      const button = $("#add-category");
      button.disabled = true;
      try {
        await savePublicSettings({ categories: [...existing, category] });
        const option = document.createElement("option");
        option.value = category;
        option.textContent = category;
        categorySelect.append(option);
        categorySelect.value = category;
        input.value = "";
        statusMessage(status, "Category added. It is now available in the website navigation and catalogue filters.");
      } catch (error) {
        statusMessage(status, `Could not add category: ${error.message}`, true);
      } finally {
        button.disabled = false;
      }
    });
    $("#upload-image").addEventListener("click", async () => {
      const input = $("#product-image-file");
      const files = Array.from(input.files);
      if (!files.length) return statusMessage(status, "Choose at least one image first.", true);
      const button = $("#upload-image");
      button.disabled = true;
      button.textContent = "Uploading…";
      status.textContent = `Preparing to upload ${files.length} image${files.length === 1 ? "" : "s"}…`;
      status.dataset.state = "";
      let uploaded = 0;
      try {
        for (const file of files) {
          const image = await uploadProductImage(file, progress => {
            status.textContent = `Uploading ${uploaded + 1} of ${files.length}: ${file.name} (${progress}%)`;
            status.dataset.state = "";
          });
          form.elements.images.value += `${form.elements.images.value ? "\n" : ""}${image.url} | ${image.alt} | ${image.publicId}`;
          uploaded += 1;
        }
        input.value = "";
        form._renderImagePreview?.();
        statusMessage(status, `${uploaded} image${uploaded === 1 ? "" : "s"} uploaded. Save the product to store the image references.`);
      } catch (error) {
        statusMessage(status, `Uploaded ${uploaded} of ${files.length} images. Upload failed for ${files[uploaded].name}: ${error.message}`, true);
      } finally {
        button.disabled = false;
        button.textContent = "Upload selected images";
      }
    });
  }
}

async function loadEnquiries() {
  const table = $("#enquiry-list");
  const status = $("#admin-message");
  async function render() {
    const records = await adminListEnquiries($("#status-filter").value);
    table.innerHTML = records.map(item => {
      const phone = String(item.phone || "").replace(/[^\d+]/g, "");
      const whatsapp = phone.replace(/\D/g, "");
      const contactLinks = `<div class="admin-contact-actions">${phone ? `<a class="button button-secondary button-small" href="tel:${escapeHtml(phone)}">Call</a>` : ""}${item.email ? `<a class="button button-secondary button-small" href="mailto:${encodeURIComponent(item.email)}">Email</a>` : ""}${whatsapp.length >= 8 && whatsapp.length <= 15 ? `<a class="button button-secondary button-small" href="https://wa.me/${whatsapp}" target="_blank" rel="noopener noreferrer">WhatsApp</a>` : ""}</div>`;
      const enquiryType = item.serviceCategory ? `Service: ${item.serviceCategory}` : item.productName || "General enquiry";
      return `<tr><td>${escapeHtml(item.name)}<br><small>${escapeHtml(item.phone)} ${escapeHtml(item.email)}</small>${contactLinks}</td><td>${escapeHtml(enquiryType)}<br><small>${escapeHtml(item.productId || "")}</small></td><td><select data-status="${escapeHtml(item.id)}" aria-label="Status for ${escapeHtml(item.name)}">${["New","Contacted","In Progress","Resolved"].map(value => `<option ${item.status === value ? "selected" : ""}>${value}</option>`).join("")}</select><textarea data-notes="${escapeHtml(item.id)}" aria-label="Internal notes for ${escapeHtml(item.name)}" placeholder="Private internal notes">${escapeHtml(item.internalNotes || "")}</textarea></td><td><div class="admin-enquiry-message">${escapeHtml(item.message)}</div></td><td>${escapeHtml(dateText(item.createdAt))}</td><td><button class="button button-small" data-save-enquiry="${escapeHtml(item.id)}" type="button">Save</button> <button class="button button-secondary button-small" data-delete-enquiry="${escapeHtml(item.id)}" type="button">Delete</button></td></tr>`;
    }).join("") || `<tr><td colspan="6">No enquiries in this view.</td></tr>`;
    table.querySelectorAll("[data-save-enquiry]").forEach(button => button.addEventListener("click", async () => {
      const id = button.dataset.saveEnquiry;
      button.disabled = true;
      try {
        await updateEnquiry(id, {
          status: table.querySelector(`[data-status="${CSS.escape(id)}"]`).value,
          internalNotes: table.querySelector(`[data-notes="${CSS.escape(id)}"]`).value.slice(0, 3000)
        });
        statusMessage(status, "Enquiry updated.");
      } catch (error) { statusMessage(status, `Could not update enquiry: ${error.message}`, true); }
      finally { button.disabled = false; }
    }));
    table.querySelectorAll("[data-delete-enquiry]").forEach(button => button.addEventListener("click", async () => {
      if (!confirm("Delete this enquiry? This cannot be undone.")) return;
      try { await removeEnquiry(button.dataset.deleteEnquiry); await render(); }
      catch (error) { statusMessage(status, `Could not delete enquiry: ${error.message}`, true); }
    }));
  }
  $("#status-filter").addEventListener("change", render);
  await render();
}

async function loadSettings() {
  const form = $("#settings-form");
  const status = $("#admin-message");
  const data = await readAdminSettings();
  for (const key of ["publicPhone", "publicEmail", "whatsappNumber", "address", "businessHours", "footerText", "homepageHeadline", "announcementText"]) {
    form.elements[key].value = data[key] || "";
  }
  form.elements.announcementEnabled.checked = data.announcementEnabled !== false;
  renderHomepageContent(data);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    values.publicEmail = String(values.publicEmail || "").trim();
    values.publicPhone = String(values.publicPhone || "").trim();
    values.whatsappNumber = String(values.whatsappNumber || "").replace(/[^\d]/g, "");
    values.announcementEnabled = form.elements.announcementEnabled.checked;
    if (values.publicEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.publicEmail)) return statusMessage(status, "Enter a valid public email address.", true);
    if (values.whatsappNumber && (values.whatsappNumber.length < 8 || values.whatsappNumber.length > 15)) return statusMessage(status, "Enter a valid WhatsApp number including country code.", true);
    if (String(values.announcementText || "").length > 240) return statusMessage(status, "Announcement text must be 240 characters or fewer.", true);
    for (const key of Object.keys(values)) {
      if (typeof values[key] === "string") values[key] = values[key].trim().slice(0, 500);
    }
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    try { await savePublicSettings(values); statusMessage(status, "Public settings saved."); }
    catch (error) { statusMessage(status, `Could not save settings: ${error.message}`, true); }
    finally { button.disabled = false; }
  });
  const homepageButton = $("#save-homepage-content");
  homepageButton?.addEventListener("click", async () => {
    const homepageStatus = $("#homepage-content-status");
    homepageButton.disabled = true;
    try {
      await savePublicSettings(collectHomepageContent());
      statusMessage(homepageStatus, "Homepage banners and videos saved.");
    } catch (error) { statusMessage(homepageStatus, `Could not save homepage content: ${error.message}`, true); }
    finally { homepageButton.disabled = false; }
  });
}

function renderHomepageContent(settings = {}) {
  const editor = $("#homepage-content-editor");
  if (!editor) return;
  const banners = Array.isArray(settings.homepageBanners) ? settings.homepageBanners : [];
  const videos = Array.isArray(settings.homepageVideos) ? settings.homepageVideos : [];
  editor.innerHTML = `<div class="homepage-content-columns"><div><div class="content-editor-heading"><h3>Offer banners</h3><button class="button button-secondary button-small" type="button" data-add-home-content="banner">+ Add banner</button></div><div data-home-content-list="banner"></div></div><div><div class="content-editor-heading"><h3>Video slides</h3><button class="button button-secondary button-small" type="button" data-add-home-content="video">+ Add video</button></div><div data-home-content-list="video"></div></div></div>`;
  const add = (type, item = {}) => {
    const row = document.createElement("article");
    row.className = "home-content-row";
    row.dataset.homeContentRow = type;
    if (type === "banner") row.innerHTML = `<div class="form-grid"><div class="field"><label>Banner title</label><input data-content-field="title" maxlength="120" value="${escapeHtml(item.title || "")}"></div><div class="field"><label>Link (optional)</label><input data-content-field="href" maxlength="300" placeholder="products.html" value="${escapeHtml(item.href || "")}"></div><div class="field full"><label>Supporting text</label><input data-content-field="text" maxlength="240" value="${escapeHtml(item.text || "")}"></div><div class="field full"><label>Cloudinary image URL</label><input data-content-field="image" maxlength="500" value="${escapeHtml(item.image || "")}"><input type="file" accept="image/jpeg,image/png,image/webp" data-media-upload="banner-image"><small>Upload an image or paste an HTTPS Cloudinary URL.</small></div></div><label class="content-active"><input type="checkbox" data-content-field="active"${item.active !== false ? " checked" : ""}> Active</label> <button class="button button-small button-danger" type="button" data-remove-home-content>Remove</button>`;
    else row.innerHTML = `<div class="form-grid"><div class="field"><label>Video title</label><input data-content-field="title" maxlength="120" value="${escapeHtml(item.title || "")}"></div><div class="field"><label>Click destination (optional)</label><input data-content-field="href" maxlength="300" placeholder="product.html?id=... or https://..." value="${escapeHtml(item.href || "")}"></div><div class="field"><label>Poster image URL</label><input data-content-field="poster" maxlength="500" value="${escapeHtml(item.poster || "")}"><input type="file" accept="image/jpeg,image/png,image/webp" data-media-upload="video-poster"><small>Optional fallback image.</small></div><div class="field full"><label>Cloudinary video URL</label><input data-content-field="video" maxlength="500" value="${escapeHtml(item.video || "")}"><input type="file" accept="video/mp4,video/webm,video/quicktime" data-media-upload="video"><small>Upload an MP4/WebM/MOV video or paste an HTTPS Cloudinary video URL.</small></div></div><label class="content-active"><input type="checkbox" data-content-field="active"${item.active !== false ? " checked" : ""}> Active</label> <button class="button button-small button-danger" type="button" data-remove-home-content>Remove</button>`;
    row.querySelector("[data-remove-home-content]").addEventListener("click", () => row.remove());
    row.querySelectorAll("[data-media-upload]").forEach(input => input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      const status = document.querySelector("#homepage-content-status");
      input.disabled = true;
      try {
        const kind = input.dataset.mediaUpload === "video" ? "video" : "image";
        const uploaded = await uploadHomepageMedia(file, kind, progress => { status.textContent = `Uploading ${kind}: ${progress}%`; });
        row.querySelector(`[data-content-field="${input.dataset.mediaUpload === "video" ? "video" : input.dataset.mediaUpload === "video-poster" ? "poster" : "image"}"]`).value = uploaded.url;
        status.textContent = `${kind === "video" ? "Video" : "Image"} uploaded to Cloudinary.`;
      } catch (error) { statusMessage(status, error.message, true); }
      finally { input.disabled = false; input.value = ""; }
    }));
    editor.querySelector(`[data-home-content-list="${type}"]`).append(row);
  };
  banners.forEach(item => add("banner", item));
  videos.forEach(item => add("video", item));
  editor.querySelectorAll("[data-add-home-content]").forEach(button => button.addEventListener("click", () => add(button.dataset.addHomeContent)));
  editor.dataset.ready = "true";
}

function collectHomepageContent() {
  const editor = $("#homepage-content-editor");
  const readUrl = value => { const text = String(value || "").trim(); if (text && !/^https:\/\//i.test(text) && !/^[a-z0-9/_?=&.#-]+$/i.test(text)) throw new Error("Media URLs must be HTTPS Cloudinary URLs or safe site links."); return text; };
  const rows = type => [...editor.querySelectorAll(`[data-home-content-row="${type}"]`)].map(row => {
    const value = name => row.querySelector(`[data-content-field="${name}"]`)?.value.trim() || "";
    const active = row.querySelector('[data-content-field="active"]')?.checked !== false;
    if (type === "banner") { const title = value("title"); const image = readUrl(value("image")); if (!title && !image) throw new Error("Each banner needs a title or image."); return { title, text: value("text"), image, href: readUrl(value("href")), active }; }
    const title = value("title"); const video = readUrl(value("video")); if (!video) throw new Error("Each video slide needs a Cloudinary video URL."); return { title, video, poster: readUrl(value("poster")), href: readUrl(value("href")), active };
  });
  return { homepageBanners: rows("banner"), homepageVideos: rows("video") };
}

if (document.body.dataset.adminPage === "login") loginPage();
else requireAdmin();
