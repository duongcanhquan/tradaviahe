/** Multi-unit packaging helpers — no Firebase */

import { productUsesRecipe } from "./recipe.js";

export function makeUnitId(label) {
  return (
    String(label || "unit")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-") || "unit"
  );
}

/** NL kho hoặc thành phẩm nhập: gốc gói/chai + kiện (thùng/túi). */
export function buildIngredientPackUnits({
  baseUnit,
  packLabel,
  packFactor,
  baseCost,
  canSell = false,
  sellPrice = 0,
} = {}) {
  const base = String(baseUnit || "gói").trim() || "gói";
  const pack = String(packLabel || "thùng").trim() || "thùng";
  const factor = Math.max(2, Math.round(Number(packFactor) || 0));
  const cost = Math.max(0, Number(baseCost) || 0);
  const sell = Boolean(canSell);
  const price = sell ? Math.round(Number(sellPrice) || 0) : 0;
  return {
    packaging: { enabled: true, baseUnit: base },
    units: [
      {
        id: makeUnitId(base),
        label: base,
        factor: 1,
        sellPrice: price,
        sellCost: Math.round(cost),
        canSell: sell,
        canReceive: true,
      },
      {
        id: makeUnitId(pack),
        label: pack,
        factor,
        sellPrice: sell ? Math.round(price * factor) : 0,
        sellCost: Math.round(cost * factor),
        canSell: false,
        canReceive: true,
      },
    ],
  };
}

export function defaultIngredientPackHint(baseUnit) {
  const u = String(baseUnit || "").trim().toLowerCase();
  if (u === "g" || u === "gram") return { packLabel: "kg", packFactor: "1000" };
  if (u === "ml") return { packLabel: "l", packFactor: "1000" };
  if (u === "quả") return { packLabel: "vỉ", packFactor: "10" };
  if (u === "gói") return { packLabel: "thùng", packFactor: "30" };
  if (u === "chai" || u === "lon") return { packLabel: "thùng", packFactor: "24" };
  if (u === "bao" || u === "bao thuốc") {
    return { packLabel: "cây thuốc", packFactor: "10" };
  }
  return { packLabel: "thùng", packFactor: "24" };
}

/**
 * Preset setup bán lẻ + kiện (thuốc bao/cây, nước chai/thùng…).
 * canSellPack: thành phẩm bán cả kiện trên POS; NL thường chỉ nhập kiện.
 */
export function buildRetailPackPreset({
  baseUnit = "bao",
  packLabel,
  packFactor,
  retailPrice = 0,
  packPrice = 0,
  baseCost = 0,
  canSellPack = true,
} = {}) {
  const hint = defaultIngredientPackHint(baseUnit);
  const base = String(baseUnit || "bao").trim() || "bao";
  const pack = String(packLabel || hint.packLabel || "thùng").trim() || "thùng";
  const factor = Math.max(
    2,
    Math.round(Number(packFactor) || Number(hint.packFactor) || 10)
  );
  const retail = Math.max(0, Math.round(Number(retailPrice) || 0));
  const cost = Math.max(0, Math.round(Number(baseCost) || 0));
  const packSell =
    Math.round(Number(packPrice) || 0) > 0
      ? Math.round(Number(packPrice) || 0)
      : retail > 0
        ? Math.round(retail * factor)
        : 0;

  return {
    packaging: { enabled: true, baseUnit: base },
    unit: base,
    price: retail,
    cost,
    units: [
      {
        id: makeUnitId(base),
        label: base,
        factor: 1,
        sellPrice: retail,
        sellCost: cost,
        canSell: true,
        canReceive: true,
      },
      {
        id: makeUnitId(pack),
        label: pack,
        factor,
        sellPrice: packSell,
        sellCost: Math.round(cost * factor),
        canSell: Boolean(canSellPack),
        canReceive: true,
      },
    ],
  };
}

export const PACKAGING_PRESETS = [
  {
    id: "thuoc",
    label: "Thuốc · bao + cây×10",
    baseUnit: "bao",
    packLabel: "cây",
    packFactor: 10,
  },
  {
    id: "nuoc",
    label: "Nước · chai + thùng×24",
    baseUnit: "chai",
    packLabel: "thùng",
    packFactor: 24,
  },
  {
    id: "mi",
    label: "Mì · gói + thùng×30",
    baseUnit: "gói",
    packLabel: "thùng",
    packFactor: 30,
  },
];

export function largestPackUnit(product) {
  const { enabled, units } = normalizeProductUnits(product);
  if (!enabled) return null;
  return (
    [...units]
      .filter((u) => u.factor > 1)
      .sort((a, b) => b.factor - a.factor)[0] || null
  );
}

/**
 * ĐV nhập: đơn vị đã khai trên món + tùy chọn kiện (thùng…) không gắn sẵn hệ số.
 * Không default thùng×24 — người nhập phải chọn ĐV và tự điền “1 kiện = ?”.
 */
export function receiveUnitChoices(product) {
  const norm = normalizeProductUnits(product);
  const seen = new Set();
  const out = [];
  const push = (u) => {
    const id = String(u.id || makeUnitId(u.label) || "").trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const rawFactor = Number(u.factor);
    out.push({
      id,
      label: String(u.label || id).trim() || "đv",
      // factor 0 = kiện tùy chỉnh, bắt buộc nhập hệ số trên form
      factor: Number.isFinite(rawFactor)
        ? Math.max(0, Math.round(rawFactor))
        : 1,
      sellPrice: Math.round(Number(u.sellPrice) || 0),
      sellCost: Math.round(Number(u.sellCost) || 0),
      canSell: u.canSell !== false,
      canReceive: true,
      needsPackFactor: Boolean(u.needsPackFactor) || rawFactor === 0,
    });
  };
  for (const u of norm.units) {
    if (u.canReceive === false) continue;
    push(u);
  }
  const hint = defaultIngredientPackHint(norm.baseUnit);
  const packId = makeUnitId(hint.packLabel);
  if (!seen.has(packId)) {
    push({
      id: packId,
      label: hint.packLabel,
      factor: 0,
      sellPrice: 0,
      sellCost: 0,
      canSell: false,
      needsPackFactor: true,
    });
  }
  return out;
}

/** Đơn vị nhập là kiện (thùng…) — cần số “1 kiện = ? đơn vị gốc”. */
export function receiveUnitNeedsPackFactor(unit) {
  if (!unit) return false;
  if (unit.needsPackFactor) return true;
  return Number(unit.factor) !== 1;
}

/**
 * Giá nhập theo sổ cho 1 đơn vị nhận:
 * ưu tiên sellCost kiện, không thì cost gốc × hệ số.
 */
export function catalogReceiveUnitPrice(product, unit) {
  const fromUnit = Number(unit?.sellCost);
  if (Number.isFinite(fromUnit) && fromUnit > 0) return Math.round(fromUnit);
  const factor = Math.max(1, Number(unit?.factor) || 1);
  return Math.round((Number(product?.cost) || 0) * factor);
}

/**
 * Gắn kiện nhập (thùng × N lẻ) lên SP trước khi ghi phiếu.
 * factor < 2 = nhập đúng đơn vị gốc, giữ packaging cũ.
 * Đã có packaging: giữ nguyên units (không ghi đè canSell/sellPrice cây↔bao).
 */
export function withReceivePack(product, { unitLabel, packFactor } = {}) {
  const factor = Math.max(1, Math.round(Number(packFactor) || 1));
  const norm = normalizeProductUnits(product);
  if (factor < 2) {
    const base = norm.units.find((u) => u.factor === 1) || norm.units[0];
    return { product, unitId: base?.id || "base" };
  }

  const wantLabel = String(unitLabel || "thùng").trim() || "thùng";
  const wantId = makeUnitId(wantLabel);

  if (norm.enabled && norm.units.length) {
    const byId = norm.units.find((u) => u.id === wantId && u.factor > 1);
    const byLabel = norm.units.find(
      (u) =>
        String(u.label || "").trim().toLowerCase() === wantLabel.toLowerCase() &&
        u.factor > 1
    );
    const byFactor = norm.units.find((u) => Number(u.factor) === factor && u.factor > 1);
    const existing =
      byId || byLabel || byFactor || norm.units.find((u) => u.factor > 1);

    if (existing) {
      if (Number(existing.factor) === factor) {
        return { product, unitId: existing.id };
      }
      const units = norm.units.map((u) =>
        u.id === existing.id ? { ...u, factor } : u
      );
      return {
        product: {
          ...product,
          packaging: { enabled: true, baseUnit: norm.baseUnit },
          units,
        },
        unitId: existing.id,
      };
    }

    const baseCost = Math.max(0, Number(product?.cost) || 0);
    const newPack = {
      id: wantId,
      label: wantLabel,
      factor,
      sellPrice: 0,
      sellCost: Math.round(baseCost * factor),
      canSell: false,
      canReceive: true,
    };
    return {
      product: {
        ...product,
        packaging: { enabled: true, baseUnit: norm.baseUnit },
        units: [...norm.units, newPack],
      },
      unitId: wantId,
    };
  }

  const baseSell = norm.units.find((u) => u.factor === 1);
  const pack = buildIngredientPackUnits({
    baseUnit: norm.baseUnit,
    packLabel: wantLabel,
    packFactor: factor,
    baseCost: Number(product?.cost) || 0,
    canSell: product?.kind === "finished" || Boolean(baseSell?.canSell),
    sellPrice: Number(product?.price) || Number(baseSell?.sellPrice) || 0,
  });
  const packUnit = pack.units.find((u) => u.factor > 1);
  return {
    product: { ...product, ...pack },
    unitId: packUnit?.id,
  };
}

export function normalizeProductUnits(product) {
  const packaging = product?.packaging;
  const enabled = Boolean(packaging?.enabled);
  const baseUnit =
    String(packaging?.baseUnit || product?.unit || "cái").trim() || "cái";

  if (!enabled) {
    const legacy = {
      id: "base",
      label: baseUnit,
      factor: 1,
      sellPrice: Number(product?.price) || 0,
      sellCost: Number(product?.cost) || 0,
      canSell: true,
      canReceive: true,
    };
    return { enabled: false, baseUnit, units: [legacy] };
  }

  const raw = Array.isArray(product?.units) ? product.units : [];
  const units = raw
    .map((u) => ({
      id: String(u.id || u.label || "").trim(),
      label: String(u.label || u.id || "").trim() || "đv",
      factor: Math.max(1, Math.round(Number(u.factor) || 1)),
      sellPrice: Math.round(Number(u.sellPrice) || 0),
      sellCost: Math.round(Number(u.sellCost) || 0),
      canSell: u.canSell !== false,
      canReceive: u.canReceive !== false,
    }))
    .filter((u) => u.id);

  if (!units.some((u) => u.factor === 1)) {
    units.unshift({
      id: baseUnit,
      label: baseUnit,
      factor: 1,
      sellPrice: Math.round(Number(product?.price) || 0),
      sellCost: Math.round(Number(product?.cost) || 0),
      canSell: true,
      canReceive: true,
    });
  }

  return { enabled: true, baseUnit, units };
}

export function findUnit(product, unitId) {
  const { units } = normalizeProductUnits(product);
  if (!unitId) return units.find((u) => u.factor === 1) || units[0] || null;
  return units.find((u) => u.id === unitId) || null;
}

export function getSellableUnits(product) {
  return normalizeProductUnits(product).units.filter((u) => u.canSell);
}

export function getReceivableUnits(product) {
  return normalizeProductUnits(product).units.filter((u) => u.canReceive);
}

export function defaultSellUnit(product) {
  const units = getSellableUnits(product);
  return units.find((u) => u.factor === 1) || units[0] || null;
}

export function defaultReceiveUnit(product) {
  const units = getReceivableUnits(product);
  if (!units.length) return null;
  return [...units].sort((a, b) => b.factor - a.factor)[0];
}

export function toBaseQty(qty, unit) {
  const q = Number(qty) || 0;
  const f = Math.max(1, Number(unit?.factor) || 1);
  return q * f;
}

/**
 * Từ phiếu nhập (SL × ĐV × giá ĐV) → số lượng gốc + đơn giá gốc + patch catalog.
 * Giá vốn = bình quân gia quyền (WAC) với tồn còn lại:
 *   (tồn × cost cũ + tiền nhập) / (tồn + SL gốc).
 * Tồn ≤ 0 → lấy đơn giá lần nhập này (không có hàng để trộn).
 */
export function deriveReceiveCostUpdate(
  product,
  { unit, receiveQty, unitReceivePrice }
) {
  const qty = Number(receiveQty) || 0;
  const price = Number(unitReceivePrice);
  if (qty <= 0) throw new Error("Số lượng nhập phải > 0");
  if (!Number.isFinite(price) || price < 0) {
    throw new Error("Giá nhập không hợp lệ");
  }
  const u = unit || defaultReceiveUnit(product);
  if (!u) throw new Error("Đơn vị nhập không hợp lệ");

  const baseQty = toBaseQty(qty, u);
  if (baseQty <= 0) throw new Error("Số lượng nhập phải > 0");

  const amount = Math.round(qty * price);
  if (amount <= 0) {
    throw new Error("Tiền nhập phải > 0 (số lượng × giá nhập)");
  }

  const purchaseBaseUnitCost = Math.round(amount / baseQty);
  const priorQty = Math.max(0, Number(product?.inStock) || 0);
  const priorCost = Math.max(0, Number(product?.cost) || 0);

  let baseUnitCost = purchaseBaseUnitCost;
  let costMethod = "purchase";
  if (priorQty > 0) {
    const totalValue = priorQty * priorCost + amount;
    const totalQty = priorQty + baseQty;
    baseUnitCost = Math.round(totalValue / totalQty);
    costMethod = "wac";
  }

  const productPatch = productPatchForBaseCost(product, baseUnitCost);

  return {
    baseQty,
    amount,
    baseUnitCost,
    purchaseBaseUnitCost,
    priorQty,
    priorCost,
    costMethod,
    productPatch,
  };
}

export function productPatchForBaseCost(product, baseUnitCost) {
  const cost = Math.max(0, Math.round(Number(baseUnitCost) || 0));
  const productPatch = { cost };
  const normalized = normalizeProductUnits(product);
  if (
    normalized.enabled &&
    Array.isArray(normalized.units) &&
    normalized.units.length
  ) {
    productPatch.packaging = { enabled: true, baseUnit: normalized.baseUnit };
    productPatch.unit = normalized.baseUnit;
    productPatch.units = normalized.units.map((row) => {
      const factor = Math.max(1, Number(row.factor) || 1);
      return {
        ...row,
        sellCost: Math.round(cost * factor),
      };
    });
  }
  return productPatch;
}

/**
 * Đảo một phiếu nhập khỏi tồn hiện tại.
 * Chưa phát sinh sau phiếu và còn priorCost → trả đúng giá vốn cũ.
 * Đã nhập/bán sau đó → rút tiền phiếu khỏi quỹ giá vốn bình quân.
 * Không đủ tồn hoặc giá trị tồn âm → từ chối, không ghi một nửa.
 */
/**
 * Khi không đảo được tồn (đã bán): vẫn trả giá vốn về trước phiếu nếu có priorCost.
 * Tồn giữ nguyên — chỉnh Kiểm kho nếu số lượng cũng sai.
 */
/**
 * Hủy phiếu khi tồn không còn đủ (đã bán bớt): trừ phần còn lại (tối đa SL phiếu),
 * tồn không âm, giá vốn về trước phiếu nếu có.
 */
export function planReleaseInventoryReceiveMoney(product, receipt) {
  const currentQty = Number(product?.inStock) || 0;
  const receiptQty = Math.max(0, Number(receipt?.baseQty) || 0);
  const removeQty = Math.min(Math.max(0, currentQty), receiptQty);
  const nextQty = currentQty - removeQty;

  const priorCost = receipt?.priorCost;
  const hasPrior = priorCost != null && Number.isFinite(Number(priorCost));
  if (!hasPrior) {
    return {
      restoreCost: false,
      removeQty,
      nextQty,
      nextCost: Math.round(Number(product?.cost) || 0),
      productPatch: null,
    };
  }
  const nextCost = Math.max(0, Math.round(Number(priorCost)));
  return {
    restoreCost: true,
    removeQty,
    nextQty,
    nextCost,
    productPatch: productPatchForBaseCost(product, nextCost),
  };
}

export function planVoidInventoryReceive(product, receipt) {
  const removeQty = Number(receipt?.baseQty) || 0;
  const amount = Math.round(Number(receipt?.amount) || 0);
  if (removeQty <= 0) {
    throw new Error("Phiếu thiếu số lượng gốc, không hủy tự động");
  }
  if (amount <= 0) {
    throw new Error("Phiếu thiếu số tiền, không hủy tự động");
  }

  const currentQty = Number(product?.inStock) || 0;
  const currentCost = Math.max(0, Number(product?.cost) || 0);
  if (currentQty + 1e-9 < removeQty) {
    throw new Error(
      "Không đủ tồn để hủy phiếu (hàng đã bán hoặc đã xuất). Dùng kiểm kho nếu cần chỉnh số còn lại."
    );
  }

  const nextQty = currentQty - removeQty;
  const priorCost = receipt?.priorCost;
  const hasPrior =
    priorCost != null && Number.isFinite(Number(priorCost));
  const qtyAfter = receipt?.qtyAfter;
  const storedCost = receipt?.baseUnitCost;
  const untouched =
    hasPrior &&
    qtyAfter != null &&
    Math.abs(currentQty - Number(qtyAfter)) < 1e-6 &&
    storedCost != null &&
    Math.round(currentCost) === Math.round(Number(storedCost));

  let nextCost;
  if (nextQty <= 1e-9) {
    nextCost = hasPrior ? Math.max(0, Math.round(Number(priorCost))) : currentCost;
  } else if (untouched) {
    nextCost = Math.max(0, Math.round(Number(priorCost)));
  } else {
    const nextValue = currentQty * currentCost - amount;
    // Giá vốn bị sửa thấp hơn giá phiếu sau khi nhập → không rút được theo giá trị.
    if (nextValue < -0.5) {
      nextCost = hasPrior
        ? Math.max(0, Math.round(Number(priorCost)))
        : Math.round(currentCost);
    } else {
      nextCost = Math.round(Math.max(0, nextValue) / nextQty);
    }
  }

  return {
    nextQty,
    nextCost,
    removeQty,
    amount,
    productPatch: productPatchForBaseCost(product, nextCost),
  };
}

export function assertCanSellStock(product, unitId, qty) {
  const unit = findUnit(product, unitId);
  if (!unit) throw new Error("Đơn vị bán không hợp lệ");
  // Món công thức trừ NL / thành phẩm kho — không kiểm tồn chính thành phẩm.
  if (productUsesRecipe(product)) return true;
  const need = toBaseQty(qty, unit);
  const have = Number(product?.inStock) || 0;
  if (need > have) {
    throw new Error(
      `Không đủ tồn (cần ${need} ${normalizeProductUnits(product).baseUnit}, còn ${have})`
    );
  }
}

function normalizeUnitRow(u) {
  return {
    id: String(u.id || u.label || "").trim(),
    label: String(u.label || u.id || "").trim() || "đv",
    factor: Math.max(1, Math.round(Number(u.factor) || 1)),
    sellPrice: Math.round(Number(u.sellPrice) || 0),
    sellCost: Math.round(Number(u.sellCost) || 0),
    canSell: u.canSell !== false,
    canReceive: u.canReceive !== false,
  };
}

/**
 * Chuẩn hoá packaging/units trước khi ghi Firestore.
 * @returns {{ stripPackaging: true } | { stripPackaging: false, skip: true } | { packaging, units, price, cost, unit }}
 */
export function normalizeUnitsForSave(data) {
  const packaging = data?.packaging;

  if (packaging == null || typeof packaging !== "object") {
    return { stripPackaging: false, skip: true };
  }

  if (packaging.enabled === false) {
    // Ghi tắt kiện rõ ràng — tránh deleteField() dễ lệch với rules/diff
    const baseUnit =
      String(data?.unit || data?.packaging?.baseUnit || "cái").trim() || "cái";
    return {
      stripPackaging: false,
      packaging: { enabled: false, baseUnit },
      units: [],
      price: Number(data?.price) || 0,
      cost: Number(data?.cost) || 0,
      unit: baseUnit,
    };
  }

  if (!packaging.enabled) {
    return { stripPackaging: false, skip: true };
  }

  const costMode = data?.costMode;

  if (costMode === "recipe") {
    throw new Error(
      "Không hỗ trợ nhiều đơn vị với món tính giá vốn theo công thức"
    );
  }

  const baseUnit =
    String(data?.packaging?.baseUnit || data?.unit || "cái").trim() || "cái";
  const raw = Array.isArray(data?.units) ? data.units : [];
  const units = raw.map(normalizeUnitRow).filter((u) => u.id);

  if (!units.length) {
    throw new Error("Thêm ít nhất một đơn vị");
  }

  if (!units.some((u) => u.factor === 1)) {
    throw new Error("Cần một đơn vị gốc với hệ số 1");
  }

  const base = units.find((u) => u.factor === 1);

  return {
    packaging: { enabled: true, baseUnit },
    units,
    price: base.sellPrice,
    cost: base.sellCost,
    unit: base.label,
  };
}

/**
 * Form kho sửa giá vốn / giá bán trên món, còn units giữ giá cũ.
 * normalizeUnitsForSave lấy lại giá từ đơn vị gốc, nên phải ghi giá mới vào units trước.
 * Giá bán kiện giữ nguyên nếu trước đó khác giá gốc × hệ số; nếu đang bằng thì theo giá mới.
 */
export function applyCatalogPricesToUnits(
  units,
  { cost, price, previousPrice } = {}
) {
  const nextCost = Math.max(0, Math.round(Number(cost) || 0));
  const nextPrice = Math.max(0, Math.round(Number(price) || 0));
  const prevPrice = Math.max(0, Math.round(Number(previousPrice) || 0));
  const list = Array.isArray(units) ? units : [];

  return list.map((unit) => {
    const factor = Math.max(1, Math.round(Number(unit?.factor) || 1));
    const row = {
      ...unit,
      factor,
      sellCost: Math.round(nextCost * factor),
    };
    if (factor === 1) {
      row.sellPrice = nextPrice;
      return row;
    }
    const stored = Math.round(Number(unit?.sellPrice) || 0);
    const followedBase = prevPrice > 0 && stored === prevPrice * factor;
    if (unit?.canSell !== false && (stored <= 0 || followedBase)) {
      row.sellPrice = Math.round(nextPrice * factor);
    }
    return row;
  });
}
