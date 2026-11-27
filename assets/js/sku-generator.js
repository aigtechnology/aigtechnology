const CATEGORY_PREFIXES = {
  "desktop computers": "DESK",
  "desktop computer": "DESK",
  desktop: "DESK",
  "only cpu": "CPU",
  cpu: "CPU",
  "mini pcs": "MINI",
  "mini pc": "MINI",
  laptops: "LAP",
  laptop: "LAP",
  "keyboards and mice": "ACC",
  "computer accessories": "ACC",
  accessories: "ACC",
  "ssds and storage": "STR",
  storage: "STR",
  "ram and components": "RAM",
  monitors: "MON",
  monitor: "MON"
};

const COLOUR_CODES = {
  black: "BLK",
  silver: "SLV",
  white: "WHT",
  grey: "GRY",
  gray: "GRY",
  blue: "BLU",
  red: "RED",
  gold: "GLD"
};

const SKIP_WORDS = new Set(["refurbished", "used", "new", "open", "box", "only", "the", "for", "with"]);

function cleanToken(value, limit = 12) {
  return String(value || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, limit);
}

export function categoryCode(category) {
  const raw = String(category || "").trim();
  if (!raw) return "PROD";
  const lowered = raw.toLowerCase().replace(/\s+/g, " ");
  if (CATEGORY_PREFIXES[lowered]) return CATEGORY_PREFIXES[lowered];
  for (const [key, code] of Object.entries(CATEGORY_PREFIXES)) {
    if (lowered.includes(key)) return code;
  }
  return cleanToken(raw, 4) || "PROD";
}

export function brandCode(brand, title) {
  if (brand && cleanToken(brand, 8)) return cleanToken(brand, 6);
  const words = String(title || "").split(/[^A-Za-z0-9]+/).filter(Boolean);
  for (const word of words) {
    if (!SKIP_WORDS.has(word.toLowerCase())) {
      const tok = cleanToken(word, 6);
      if (tok) return tok;
    }
  }
  return "AIG";
}

export function processorCode(processor, model = "", title = "") {
  for (const source of [processor, model, title]) {
    const text = String(source || "").trim();
    if (!text) continue;
    let match = text.match(/\b(i[3579])\b/i);
    if (match) return match[1].toUpperCase();
    match = text.match(/\bryzen\s*([3579])\b|\b(r[3579])\b/i);
    if (match) return `R${(match[1] || match[2]).slice(-1)}`.toUpperCase();
    match = text.match(/\b(a(?:4|6|8|10|12))\b/i);
    if (match) return match[1].toUpperCase();
    if (/\bpentium\b/i.test(text)) return "PENT";
    if (/\bceleron\b/i.test(text)) return "CEL";
    if (/\bxeon\b/i.test(text)) return "XEON";
    if (/\bathlon\b/i.test(text)) return "ATH";
    if (/\bcore\s*2\s*duo\b|\bc2d\b/i.test(text)) return "C2D";
  }
  if (model) return cleanToken(model, 6);
  if (processor) return cleanToken(processor, 6);
  return "";
}

export function capacityCode(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const match = text.match(/(\d+)\s*(TB|GB|MB)/i);
  if (match) return `${match[1]}${match[2].toUpperCase()}`;
  return cleanToken(text, 6);
}

export function storageCode({ ssd = "", hdd = "", storage = "" } = {}) {
  const parts = [];
  for (const source of [ssd, hdd]) {
    const tok = capacityCode(source);
    if (tok && !parts.includes(tok)) parts.push(tok);
  }
  if (parts.length) return parts.join("-");
  if (storage) {
    const found = [...String(storage).matchAll(/(\d+)\s*(TB|GB|MB)/gi)];
    if (found.length) {
      const unique = [];
      for (const [, num, unit] of found) {
        const tok = `${num}${unit.toUpperCase()}`;
        if (!unique.includes(tok)) unique.push(tok);
      }
      return unique.join("-");
    }
    return cleanToken(storage, 8);
  }
  return "";
}

export function colourCode(colour) {
  const text = String(colour || "").trim().toLowerCase();
  if (!text) return "";
  for (const [key, code] of Object.entries(COLOUR_CODES)) {
    if (text.includes(key)) return code;
  }
  return cleanToken(text, 4);
}

export function generateProductSku(
  { name = "", category = "", brand = "", model = "", processor = "", ram = "", ssd = "", hdd = "", storage = "" },
  existingSkus = []
) {
  const tokens = [
    categoryCode(category),
    brandCode(brand, name),
    processorCode(processor, model, name),
    capacityCode(ram),
    storageCode({ ssd, hdd, storage })
  ].filter(Boolean);
  const stem = (tokens.join("-") || "AIG-ITEM").slice(0, 108);
  const used = new Set((existingSkus || []).map(item => String(item || "").trim().toUpperCase()).filter(Boolean));
  let seq = 1;
  while (true) {
    const candidate = `${stem}-${String(seq).padStart(3, "0")}`;
    if (!used.has(candidate.toUpperCase())) return candidate;
    seq += 1;
  }
}

export function resolveConfigurationSku(product, configuration = {}) {
  const baseSku = String(product?.sku || "").trim();
  const hasUpgrade = ["processor", "ram", "hdd", "ssd", "combined", "colour"].some(key => Boolean(configuration?.[key]));
  if (!hasUpgrade) return baseSku;

  const variants = Array.isArray(product?._backendGst?.variants) ? product._backendGst.variants : [];
  if (variants.length) {
    const canonical = {};
    for (const key of ["colour", "combined", "hdd", "processor", "ram", "ssd"]) {
      if (configuration[key]) canonical[key] = String(configuration[key]);
    }
    const configKey = JSON.stringify(canonical);
    const match = variants.find(v => v.configuration_key === configKey);
    if (match?.sku) return match.sku;
  }

  const specs = product?.specifications && typeof product.specifications === "object" ? product.specifications : {};
  const byLower = Object.fromEntries(Object.entries(specs).map(([k, v]) => [String(k).toLowerCase(), String(v || "")]));
  const available = product?.upgradeOptions && typeof product.upgradeOptions === "object" ? product.upgradeOptions : {};
  const findOpt = (kind, id) => (Array.isArray(available[kind]) ? available[kind].find(o => o && String(o.id) === String(id)) : null);

  let procVal = product?.processor || byLower.processor || byLower.cpu || "";
  let ramVal = product?.ram || byLower.ram || byLower.memory || "";
  let ssdVal = byLower.ssd || "";
  let hddVal = byLower.hdd || "";
  let colourVal = "";

  const procOpt = findOpt("processor", configuration.processor);
  if (procOpt) procVal = procOpt.label || procOpt.id || procVal;
  const combOpt = findOpt("combined", configuration.combined);
  if (combOpt) {
    if (combOpt.ram) ramVal = combOpt.ram;
    if (combOpt.ssd) ssdVal = combOpt.ssd;
  } else {
    const ramOpt = findOpt("ram", configuration.ram);
    if (ramOpt) ramVal = ramOpt.label || ramVal;
    const ssdOpt = findOpt("ssd", configuration.ssd);
    if (ssdOpt) ssdVal = ssdOpt.label || ssdVal;
    const hddOpt = findOpt("hdd", configuration.hdd);
    if (hddOpt) hddVal = hddOpt.label || hddVal;
  }
  const colOpt = findOpt("colour", configuration.colour);
  if (colOpt) colourVal = colOpt.label || colOpt.id || "";

  const seqMatch = baseSku.match(/-(\d{3,})$/);
  if (seqMatch) {
    const tokens = [
      categoryCode(product.category),
      brandCode(product.brand, product.name),
      processorCode(procVal, product.model, product.name),
      capacityCode(ramVal),
      storageCode({ ssd: ssdVal, hdd: hddVal, storage: product.storage || "" }),
      colourCode(colourVal)
    ].filter(Boolean);
    const candidate = `${tokens.join("-").slice(0, 140)}-${seqMatch[1]}`;
    return candidate.toUpperCase() === baseSku.toUpperCase() ? `${candidate}-UPG` : candidate;
  }

  const suffix = [
    configuration.processor ? processorCode(procVal) : "",
    configuration.ram || configuration.combined ? capacityCode(ramVal) : "",
    configuration.ssd || configuration.hdd || configuration.combined ? storageCode({ ssd: ssdVal, hdd: hddVal }) : "",
    configuration.colour ? colourCode(colourVal) : ""
  ].filter(Boolean).join("-") || "UPG";
  return baseSku ? `${baseSku}-${suffix}` : suffix;
}
