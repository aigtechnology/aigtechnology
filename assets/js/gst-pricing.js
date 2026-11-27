export function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(Number((num * 100).toFixed(6))) / 100;
}

export function formatInr(value, { exactDecimals = false } = {}) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "";
  const rounded = round2(num);
  const hasFraction = Math.abs(rounded % 1) > 0.0001;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: exactDecimals || hasFraction ? 2 : 0,
    maximumFractionDigits: 2
  }).format(rounded);
}

export function normalizeGstType(value) {
  return String(value || "").trim().toLowerCase() === "exclude" ? "exclude" : "include";
}

export function resolveProductGst(product, extraAmount = 0) {
  if (!product) {
    return {
      hasPrice: false,
      gstEnabled: true,
      gstType: "include",
      gstRate: 18,
      configuredRate: 18,
      basePrice: 0,
      gstAmount: 0,
      finalPrice: 0,
      hsnCode: ""
    };
  }

  const backend = product._backendGst;
  const upgrade = round2(extraAmount || 0);
  if (backend && upgrade === 0) {
    const rate = round2(backend.gst_rate ?? 0);
    return {
      hasPrice: Number(backend.final_price) > 0 || Number(backend.base_price) > 0,
      gstEnabled: backend.gst_enabled !== false,
      gstType: normalizeGstType(backend.gst_type),
      gstRate: rate,
      configuredRate: round2(backend.configured_gst_rate ?? rate),
      basePrice: round2(backend.base_price),
      gstAmount: round2(backend.gst_amount),
      finalPrice: round2(backend.final_price),
      hsnCode: backend.hsn_code || ""
    };
  }

  const rawPrice = backend ? backend.final_price : product.price;
  const rawBase = backend ? backend.base_price : (product.basePrice ?? product.base_price);
  const hasPrice = (rawPrice !== undefined && rawPrice !== null && rawPrice !== "")
    || (rawBase !== undefined && rawBase !== null && rawBase !== "");
  const gstEnabled = product.gstEnabled !== false && product.gst_enabled !== false && backend?.gst_enabled !== false;
  const gstType = normalizeGstType(backend?.gst_type ?? product.gstType ?? product.gst_type ?? "include");
  const configuredRate = round2(backend?.configured_gst_rate ?? product.gstRate ?? product.gst_rate ?? 18);
  const gstRate = gstEnabled ? Math.max(0, Math.min(100, configuredRate)) : 0;
  const hsnCode = String(backend?.hsn_code ?? product.hsnCode ?? product.hsn_code ?? "").trim();

  if (!hasPrice) {
    return {
      hasPrice: false,
      gstEnabled,
      gstType,
      gstRate,
      configuredRate,
      basePrice: 0,
      gstAmount: 0,
      finalPrice: 0,
      hsnCode
    };
  }

  if (gstRate <= 0) {
    const unitSource = gstType === "exclude" && rawBase !== undefined && rawBase !== null && rawBase !== ""
      ? Number(rawBase)
      : Number(rawPrice ?? rawBase ?? 0);
    const price = round2(unitSource + upgrade);
    return {
      hasPrice: true,
      gstEnabled,
      gstType,
      gstRate: 0,
      configuredRate,
      basePrice: price,
      gstAmount: 0,
      finalPrice: price,
      hsnCode
    };
  }

  if (gstType === "exclude") {
    const sourceBase = rawBase !== undefined && rawBase !== null && rawBase !== ""
      ? Number(rawBase)
      : Number(rawPrice ?? 0);
    const basePrice = round2(sourceBase + upgrade);
    const gstAmount = round2((basePrice * gstRate) / 100);
    const finalPrice = round2(basePrice + gstAmount);
    return {
      hasPrice: true,
      gstEnabled,
      gstType,
      gstRate,
      configuredRate,
      basePrice,
      gstAmount,
      finalPrice,
      hsnCode
    };
  }

  const sourceFinal = Number(rawPrice ?? rawBase ?? 0);
  const finalPrice = round2(sourceFinal + upgrade);
  const basePrice = round2(finalPrice / (1 + gstRate / 100));
  const gstAmount = round2(finalPrice - basePrice);
  return {
    hasPrice: true,
    gstEnabled,
    gstType,
    gstRate,
    configuredRate,
    basePrice,
    gstAmount,
    finalPrice,
    hsnCode
  };
}
