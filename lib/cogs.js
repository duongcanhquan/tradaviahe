import {
  findUnit,
  getSellableUnits,
  normalizeProductUnits,
  toBaseQty,
} from "./packaging.js";
import {
  computeRecipeCost,
  normalizeRecipe,
  productUsesRecipe,
} from "./recipe.js";

/** Đơn vị trên phiếu: khớp id, không thì khớp hệ số (đổi packaging sau này). */
export function resolveSaleUnit(product, unitId, unitFactor) {
  const found = findUnit(product, unitId);
  if (found) return found;
  const { units } = normalizeProductUnits(product);
  const factor = Math.max(1, Number(unitFactor) || 1);
  return (
    units.find((u) => u.factor === factor) ||
    units.find((u) => u.factor === 1) ||
    units[0] ||
    null
  );
}

/**
 * Giá vốn 1 đơn vị bán theo cost gốc trên sổ × hệ số.
 * cost là nguồn sự thật lúc bán; sellCost chỉ fallback khi thiếu cost.
 */
export function resolveSellUnitCost(product, unitId, unitFactor) {
  const unit = resolveSaleUnit(product, unitId, unitFactor);
  const factor = Math.max(1, Number(unit?.factor) || Number(unitFactor) || 1);
  const base = Math.round(Number(product?.cost) || 0);
  if (base > 0) return Math.round(base * factor);
  return Math.round(Number(unit?.sellCost) || 0);
}

/** Giá bán 1 đơn vị theo catalog hiện tại. */
export function currentUnitSellPrice(product, unitId, unitFactor) {
  if (!product) return 0;
  if (productUsesRecipe(product)) {
    return Math.round(Number(product.price) || 0);
  }
  const unit = resolveSaleUnit(product, unitId, unitFactor);
  return Math.round(
    Number(unit?.sellPrice) || Number(product.price) || 0
  );
}

/**
 * Giá bán không được thấp hơn giá vốn (khi đã có cost > 0).
 * NL không bán POS — bỏ qua.
 */
export function assertSellPriceCoversCost(product, productsById = {}) {
  if (!product || product.kind === "ingredient") return;
  if (product.active === false) return;

  const units = getSellableUnits(product);
  const list =
    units.length > 0
      ? units
      : [
          {
            id: "base",
            label: product.unit || "đv",
            sellPrice: Number(product.price) || 0,
            factor: 1,
          },
        ];

  for (const unit of list) {
    const price = Math.round(
      Number(unit.sellPrice) || Number(product.price) || 0
    );
    const cost = currentUnitCost(product, unit.id, productsById);
    if (cost > 0 && price < cost) {
      const name = String(product.name || "món").trim() || "món";
      const label = String(unit.label || "").trim();
      throw new Error(
        label
          ? `Giá bán “${name}” (${label}) thấp hơn giá vốn — cấm bán dưới vốn`
          : `Giá bán “${name}” thấp hơn giá vốn — cấm bán dưới vốn`
      );
    }
  }
}

/**
 * Giá vốn 1 suất / 1 đơn vị bán theo catalog hiện tại (giá vốn mới nhất trên sổ).
 */
export function currentUnitCost(product, unitId, productsById = {}) {
  if (!product) return 0;
  if (productUsesRecipe(product)) {
    const servings = Math.max(1, Number(product.estimatedServings) || 100);
    const recipe = Array.isArray(product.recipe) ? product.recipe : [];
    const stockLines = recipe.filter(
      (line) => line?.productId && !line.virtual
    );
    const catalogReady =
      stockLines.length === 0 ||
      stockLines.every((line) => productsById[String(line.productId)]);
    if (catalogReady) {
      const fromRecipe = Math.round(
        computeRecipeCost(product.recipe, productsById, null, {
          estimatedServings: servings,
        })
      );
      if (fromRecipe > 0) return fromRecipe;
    }
    // Thiếu NL trong map → dùng cost đã lưu trên món (tránh tính thiếu).
    return Math.round(Number(product.cost) || 0);
  }
  return resolveSellUnitCost(product, unitId);
}

export function currentUnitCostForLine(product, line, productsById = {}) {
  if (!product) return 0;
  if (productUsesRecipe(product)) {
    return currentUnitCost(product, line?.unitId, productsById);
  }
  return resolveSellUnitCost(product, line?.unitId, line?.unitFactor);
}

export function buildSaleLineFromProduct(
  product,
  { qty, unitId, productsById = {} } = {}
) {
  const q = Number(qty) || 0;
  if (!product?.id && !product?.productId) {
    throw new Error("Thiếu món");
  }
  if (q <= 0) throw new Error("Số lượng phải > 0");

  const unit = findUnit(product, unitId);
  if (!unit) throw new Error("Đơn vị bán không hợp lệ");

  const unitPrice = Math.round(Number(unit.sellPrice) || 0);
  const usesRecipe = productUsesRecipe(product);
  const servings = Math.max(1, Number(product.estimatedServings) || 100);
  const recipe = usesRecipe
    ? normalizeRecipe(product.recipe, productsById, {
        estimatedServings: servings,
        convertBatch: true,
      })
    : [];

  const unitCost = currentUnitCost(product, unit.id, productsById);
  const baseQty = toBaseQty(q, unit);

  return {
    productId: String(product.productId || product.id),
    name: String(product.name || ""),
    qty: q,
    unitId: unit.id,
    unitLabel: unit.label,
    unitFactor: unit.factor,
    baseQty,
    unitPrice,
    unitCost,
    lineRevenue: Math.round(q * unitPrice),
    lineCogs: Math.round(q * unitCost),
    costMode: usesRecipe ? "recipe" : "manual",
    recipe,
    estimatedServings: servings,
  };
}

export function isCountableCogsStatus(status) {
  const s = String(status || "").toLowerCase();
  return s === "live" || s === "snapshotted" || s === "estimated";
}

export function sumSaleCogs(lines = []) {
  let cogsTotal = 0;
  let revenue = 0;
  let any = false;
  for (const line of lines) {
    any = true;
    cogsTotal += Math.round(Number(line.lineCogs) || 0);
    revenue += Math.round(
      Number(line.lineRevenue) ||
        (Number(line.qty) || 0) * (Number(line.unitPrice) || 0)
    );
  }
  return {
    cogsTotal,
    revenue,
    // Giá trên phiếu là giá lúc bán; báo cáo lãi giữ nguyên số này.
    cogsStatus: any ? "snapshotted" : "unknown",
  };
}

function storedPositive(value) {
  if (value == null || String(value).trim() === "") return 0;
  const n = Math.round(Number(value) || 0);
  return n > 0 ? n : 0;
}

function lineHasStoredRevenue(line) {
  return (
    storedPositive(line?.lineRevenue) > 0 ||
    storedPositive(line?.unitPrice ?? line?.price) > 0
  );
}

function lineHasStoredCogs(line) {
  return storedPositive(line?.lineCogs) > 0 || storedPositive(line?.unitCost) > 0;
}

/**
 * Doanh thu 1 dòng theo giá đã lưu trên bill (giá lúc bán).
 * Bill cũ thiếu giá mới lấy giá bán hiện tại trên sổ.
 */
export function estimateLineRevenue(line, productsById = {}) {
  const qty = Number(line?.qty) || 0;
  if (qty <= 0) return 0;

  const direct = storedPositive(line.lineRevenue);
  if (direct > 0) return direct;
  const stored = storedPositive(line.unitPrice ?? line.price);
  if (stored > 0) return Math.round(qty * stored);

  const productId = String(line.productId || line.id || "");
  const product = productsById[productId];
  if (product) {
    const unitPrice = currentUnitSellPrice(
      product,
      line.unitId,
      line.unitFactor
    );
    return Math.round(qty * unitPrice);
  }
  return 0;
}

/**
 * Giá vốn 1 dòng bill theo giá vốn đã lưu lúc bán.
 * Bill cũ thiếu giá vốn mới lấy cost/CT hiện tại trên sổ.
 */
export function estimateLineCogs(line, productsById = {}) {
  const qty = Number(line?.qty) || 0;
  if (qty <= 0) return 0;

  const direct = storedPositive(line.lineCogs);
  if (direct > 0) return direct;
  const storedUnitCost = storedPositive(line.unitCost);
  if (storedUnitCost > 0) return Math.round(qty * storedUnitCost);

  const productId = String(line.productId || line.id || "");
  const product = productsById[productId];
  if (product) {
    const unitCost = currentUnitCostForLine(product, line, productsById);
    return Math.round(qty * unitCost);
  }
  return 0;
}

function resolveItemsSource(items, productsById, hasStored) {
  let storedCount = 0;
  let liveCount = 0;
  for (const line of items) {
    if (hasStored(line)) {
      storedCount += 1;
      continue;
    }
    const productId = String(line.productId || line.id || "");
    if (productsById[productId]) liveCount += 1;
  }
  if (liveCount > 0) return "live";
  if (storedCount > 0) return "snapshotted";
  return "unknown";
}

/**
 * Giá vốn 1 giao dịch bán: ưu tiên giá vốn đã lưu trên phiếu lúc bán.
 * Phiếu cũ thiếu giá vốn mới lấy cost hiện tại trên sổ.
 */
export function resolveTxCogs(tx, productsById = {}) {
  const items = Array.isArray(tx?.items) ? tx.items : [];
  if (items.length) {
    let amount = 0;
    for (const line of items) {
      amount += estimateLineCogs(line, productsById);
    }
    amount = Math.round(amount);
    const source = resolveItemsSource(items, productsById, lineHasStoredCogs);
    if (source !== "unknown" || amount > 0) {
      return { amount, source: source === "unknown" ? "estimated" : source };
    }
  }

  if (isCountableCogsStatus(tx?.cogsStatus)) {
    return {
      amount: Math.round(Number(tx.cogsTotal) || 0),
      source: String(tx.cogsStatus).toLowerCase(),
    };
  }

  return { amount: 0, source: "unknown" };
}

/**
 * Lãi 1 phiếu theo giá bán và giá vốn đã lưu lúc bán.
 * Nhập hàng hoặc đổi giá sau đó không tính lại bill cũ.
 */
export function resolveTxLivePnl(tx, productsById = {}) {
  const items = Array.isArray(tx?.items) ? tx.items : [];
  const cashAmount = Math.round(Number(tx?.amount) || 0);

  if (items.length) {
    let revenue = 0;
    let cogs = 0;
    for (const line of items) {
      revenue += estimateLineRevenue(line, productsById);
      cogs += estimateLineCogs(line, productsById);
    }
    revenue = Math.round(revenue);
    cogs = Math.round(cogs);
    const revenueSource = resolveItemsSource(
      items,
      productsById,
      lineHasStoredRevenue
    );
    const cogsSource = resolveItemsSource(items, productsById, lineHasStoredCogs);
    const source =
      revenueSource === "live" || cogsSource === "live"
        ? "live"
        : revenueSource === "snapshotted" || cogsSource === "snapshotted"
          ? "snapshotted"
          : revenue > 0 || cogs > 0
            ? "estimated"
            : "unknown";
    if (source !== "unknown") {
      return { revenue, cogs, cashAmount, source };
    }
  }

  const cogsResolved = resolveTxCogs(tx, productsById);
  return {
    revenue: cashAmount,
    cogs: cogsResolved.amount,
    cashAmount,
    source: items.length ? cogsResolved.source : "unknown",
  };
}

/** Tổng hợp lãi từ giá bán và giá vốn đã lưu trên từng bill. */
export function summarizeLiveGoodsPnl(sales = [], productsById = {}) {
  let revenue = 0;
  let cashRevenue = 0;
  let cogs = 0;
  let estimated = false;
  let unknownRevenue = 0;

  for (const tx of sales) {
    const resolved = resolveTxLivePnl(tx, productsById);
    revenue += resolved.revenue;
    cashRevenue += resolved.cashAmount;
    cogs += resolved.cogs;
    if (resolved.source === "live" || resolved.source === "estimated") {
      estimated = true;
    }
    if (resolved.source === "unknown" && resolved.cashAmount > 0) {
      unknownRevenue += resolved.cashAmount;
    }
  }

  revenue = Math.round(revenue);
  cashRevenue = Math.round(cashRevenue);
  cogs = Math.round(cogs);
  return {
    revenue,
    cashRevenue,
    cogs,
    grossMargin: revenue - cogs,
    estimated,
    unknownRevenue,
  };
}
