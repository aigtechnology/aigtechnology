import { apiRequest } from "./api.js?v=20261118-admin-repair";
import { escapeHtml, shell } from "./common.js";

const content = `
<div class="page-heading">
  <div>
    <p class="eyebrow">Configuration</p>
    <h2>Settings</h2>
  </div>
</div>

<section class="panel">
  <h3>GST &amp; Tax Invoice Settings</h3>
  <p class="muted">Configure your registered GSTIN, seller state (for CGST+SGST vs IGST calculation), and default GST rate.</p>
  <form id="gst-settings-form">
    <div class="form-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-bottom:12px;">
      <label>Seller / Business Name
        <input id="gst-seller-name" required maxlength="200" placeholder="AIG TECHNOLOGY">
      </label>
      <label>Seller GSTIN (optional, 15 chars)
        <input id="gst-seller-gstin" maxlength="20" placeholder="e.g. 24AABCU9603R1ZM" style="text-transform:uppercase">
      </label>
      <label>Registered Seller State
        <input id="gst-seller-state" required maxlength="100" placeholder="Gujarat">
      </label>
      <label>Default GST Rate (%)
        <input id="gst-default-rate" type="number" min="0" max="100" step="0.01" required value="18">
      </label>
    </div>
    <label style="display:block;margin-bottom:12px;">Registered Business Address
      <input id="gst-seller-address" required maxlength="500" style="width:100%;min-height:42px;padding:8px 11px;border:1px solid #cbd5e1;border-radius:8px;">
    </label>
    <button class="button" type="submit">Save GST settings</button>
    <p id="gst-settings-message" class="muted" role="status"></p>
  </form>
</section>

<section class="panel">
  <h3>Delivery Charges</h3>
  <p class="muted">Set separate rates for Gujarat and outside Gujarat. Rules are calculated by the backend and saved with each order.</p>
  <form id="delivery-form" class="filter-bar">
    <input id="delivery-category" required placeholder="Category">
    <select id="delivery-region">
      <option value="all">All regions</option>
      <option value="gujarat">Gujarat</option>
      <option value="outside_gujarat">Outside Gujarat</option>
    </select>
    <input id="delivery-amount" type="number" min="0" step="0.01" required placeholder="Charge">
    <select id="delivery-type">
      <option value="fixed">Fixed per category</option>
      <option value="per_item">Per item</option>
    </select>
    <label><input id="delivery-free" type="checkbox"> Free delivery</label>
    <input id="delivery-minimum" type="number" min="0" step="0.01" placeholder="Free above amount">
    <label><input id="delivery-enabled" type="checkbox" checked> Enabled</label>
    <button class="button" type="submit">Save rule</button>
  </form>
  <p id="delivery-message" role="status"></p>
  <div class="table-wrap">
    <table>
      <thead><tr><th>Category</th><th>Region</th><th>Charge</th><th>Type</th><th>Free</th><th>Enabled</th><th></th></tr></thead>
      <tbody id="delivery-table"></tbody>
    </table>
  </div>
</section>

<section class="panel">
  <h3>Dispatch date</h3>
  <form id="dispatch-form" class="filter-bar">
    <label>Working days <input id="dispatch-days" type="number" min="0" max="30" required></label>
    <button class="button" type="submit">Save dispatch setting</button>
  </form>
  <p id="dispatch-message" role="status"></p>
</section>
`;

async function load() {
  const [rules, dispatchSettings, gstSettings] = await Promise.all([
    apiRequest("/admin/delivery-charges"),
    apiRequest("/admin/dispatch-settings"),
    apiRequest("/admin/gst-settings")
  ]);

  document.querySelector("#gst-seller-name").value = gstSettings.seller_name || "AIG TECHNOLOGY";
  document.querySelector("#gst-seller-gstin").value = gstSettings.seller_gstin || "";
  document.querySelector("#gst-seller-state").value = gstSettings.seller_state || "Gujarat";
  document.querySelector("#gst-seller-address").value = gstSettings.seller_address || "";
  document.querySelector("#gst-default-rate").value = gstSettings.default_gst_rate ?? "18.00";

  document.querySelector("#delivery-table").innerHTML = rules.length
    ? rules.map(rule => `<tr>
        <td>${escapeHtml(rule.category)}</td>
        <td>${escapeHtml(rule.region || "all")}</td>
        <td>${escapeHtml(rule.charge_amount)}</td>
        <td>${escapeHtml(rule.charge_type)}</td>
        <td>${rule.free_delivery ? "Yes" : "No"}</td>
        <td>${rule.enabled ? "Yes" : "No"}</td>
        <td><button class="button danger" data-delete-rule="${escapeHtml(rule.category)}" data-delete-region="${escapeHtml(rule.region || "all")}">Delete</button></td>
      </tr>`).join("")
    : `<tr><td colspan="7" class="empty">No category rules configured.</td></tr>`;

  document.querySelectorAll("[data-delete-rule]").forEach(button => {
    button.addEventListener("click", async () => {
      if (!confirm("Delete this delivery rule?")) return;
      await apiRequest(`/admin/delivery-charges/${encodeURIComponent(button.dataset.deleteRule)}?region=${encodeURIComponent(button.dataset.deleteRegion || "all")}`, { method: "DELETE" });
      await load();
    });
  });

  document.querySelector("#dispatch-days").value = dispatchSettings.working_days;
}

try {
  await apiRequest("/auth/session");
  document.body.innerHTML = shell({ active: "settings", title: "Settings", content });

  document.querySelector("#logout-button").addEventListener("click", async () => {
    try { await apiRequest("/auth/logout", { method: "POST" }); } finally { location.href = "operations-login.html"; }
  });

  document.querySelector("#gst-settings-form").addEventListener("submit", async event => {
    event.preventDefault();
    const msg = document.querySelector("#gst-settings-message");
    msg.textContent = "Saving GST settings…";
    try {
      const saved = await apiRequest("/admin/gst-settings", {
        method: "PUT",
        body: JSON.stringify({
          seller_name: document.querySelector("#gst-seller-name").value.trim(),
          seller_gstin: document.querySelector("#gst-seller-gstin").value.trim().toUpperCase(),
          seller_state: document.querySelector("#gst-seller-state").value.trim(),
          seller_address: document.querySelector("#gst-seller-address").value.trim(),
          default_gst_rate: Number(document.querySelector("#gst-default-rate").value)
        })
      });
      document.querySelector("#gst-seller-gstin").value = saved.seller_gstin || "";
      msg.textContent = "GST settings saved.";
    } catch (error) {
      msg.textContent = error.message || "Could not save GST settings.";
    }
  });

  document.querySelector("#delivery-form").addEventListener("submit", async event => {
    event.preventDefault();
    await apiRequest("/admin/delivery-charges", {
      method: "PUT",
      body: JSON.stringify({
        category: document.querySelector("#delivery-category").value,
        region: document.querySelector("#delivery-region").value,
        charge_amount: Number(document.querySelector("#delivery-amount").value),
        charge_type: document.querySelector("#delivery-type").value,
        free_delivery: document.querySelector("#delivery-free").checked,
        free_delivery_minimum: document.querySelector("#delivery-minimum").value ? Number(document.querySelector("#delivery-minimum").value) : null,
        enabled: document.querySelector("#delivery-enabled").checked
      })
    });
    document.querySelector("#delivery-message").textContent = "Delivery rule saved.";
    event.target.reset();
    document.querySelector("#delivery-enabled").checked = true;
    await load();
  });

  document.querySelector("#dispatch-form").addEventListener("submit", async event => {
    event.preventDefault();
    await apiRequest("/admin/dispatch-settings", {
      method: "PATCH",
      body: JSON.stringify({ working_days: Number(document.querySelector("#dispatch-days").value) })
    });
    document.querySelector("#dispatch-message").textContent = "Dispatch setting saved.";
  });

  await load();
} catch {
  location.href = "operations-login.html";
}
