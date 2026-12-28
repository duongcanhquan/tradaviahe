/**
 * Trừ / hoàn kho khi bán hàng:
 * - Món công thức: trừ NL + thành phẩm cấu thành (baseQty / suất)
 * - Dòng ảo không trừ; CT cũ phase=batch được quy về /suất rồi trừ
 * - Không CT → trừ chính món bán
 */
import {
  normalizeRecipe,
  productUsesRecipe,
} from "./recipe.js";

/** Local copy — avoid products.js (Firebase) so Node tests can import stock.js */
const COST_MODE = { MANUAL: "manual", RECIPE: "recipe" };

function addStockDelta(deltas, productId, amount) {
  const id = String(productId || "");
  const qty = Number(amount) || 0;
  if (!id || qty === 0) return;
  deltas[id] = (deltas[id] || 0) + qty;
}

/**
 * Món pha không giữ tồn: trừ tiếp nguyên liệu và hàng bán nguyên bên trong.
 * Hàng bán nguyên (không CT) trừ chính món đó.
 */
function applyComponentDelta(deltas, productId, qty, productsById, sign, depth) {
  if (depth > 4 || !productId || !qty) return;
  const component = productsById?.[productId];
  if (component && productUsesRecipe(component)) {
    const inner = normalizeRecipe(component.recipe, productsById, {
      estimatedServings: component.estimatedServings,
      convertBatch: true,
    });
    for (const line of inner) {
      if (line.virtual) continue;
      const lineQty = Number(line.baseQty) || Number(line.qty) || 0;
      if (!line.productId || lineQty <= 0) continue;
      applyComponentDelta(
        deltas,
        line.productId,
        lineQty * qty,
        productsById,
        sign,
        depth + 1
      );
    }
    return;
  }
  addStockDelta(deltas, productId, sign * qty);
}

/**
 * Bảo vệ tồn kho trước khi ghi batch.
 * allowNegative: món pha — vẫn bán khi NL sổ hết (cho tồn âm).
 * productsById: { [productId]: { inStock, name? } }
 */
export function checkStockDeltas(
  productsById = {},
  deltas = {},
  { allowNegative = false } = {}
) {
  if (allowNegative) return true;
  const entries = Object.entries(deltas || {}).filter(
    ([, delta]) => Number(delta) !== 0
  );

  for (const [productId, rawDelta] of entries) {
    const product = productsById?.[productId];
    if (!product) continue;

    const delta = Number(rawDelta) || 0;
    const inStock = Number(product.inStock) || 0;
    if (delta < 0 && inStock + delta < 0) {
      throw new Error(
        `Không đủ tồn: ${product.name || productId || "món"}`
      );
    }
  }

  return true;
}

/**
 * @param {Array} items
 * @param {1 | -1} direction -1 = bán (trừ), +1 = hoàn
 * @param {Record<string, object>} [productsById] để quy đổi đơn vị dùng (lạng→g) nếu dòng chưa có baseQty
 */
export function stockDeltasForSaleItems(
  items = [],
  direction = -1,
  productsById = {}
) {
  const sign = direction >= 0 ? 1 : -1;
  const deltas = {};

  for (const item of items) {
    const productId = String(item.productId || item.id || "");
    const qty = Number(item.qty) || 0;
    if (!productId || qty <= 0) continue;

    const usesRecipe = productUsesRecipe({
      kind: "finished",
      costMode: item.costMode,
      recipe: item.recipe,
    });

    if (usesRecipe) {
      const recipe = normalizeRecipe(item.recipe, productsById, {
        estimatedServings: item.estimatedServings,
        convertBatch: true,
      });
      for (const line of recipe) {
        if (line.virtual) continue;
        const lineQty = Number(line.baseQty) || Number(line.qty) || 0;
        if (!line.productId || lineQty <= 0) continue;
        applyComponentDelta(
          deltas,
          line.productId,
          lineQty * qty,
          productsById,
          sign,
          0
        );
      }
    } else {
      const base =
        item.baseQty != null
          ? Number(item.baseQty) || 0
          : qty * Math.max(1, Number(item.unitFactor) || 1);
      deltas[productId] = (deltas[productId] || 0) + sign * base;
    }
  }

  return deltas;
}

/**
 * Tồn khả dụng của 1 thành phần (đệ quy nếu thành phần cũng là món CT).
 * null = không tìm thấy NL trên máy (không coi như hết để tránh báo sai).
 */
function availableComponentStock(productId, productsById, depth = 0) {
  if (!productId || depth > 4) return null;
  const component = productsById?.[productId];
  if (!component) return null;
  if (productUsesRecipe(component)) {
    return estimateRecipeServingsLeft(component, productsById, depth + 1);
  }
  return Math.max(0, Number(component.inStock) || 0);
}

/**
 * Ước số suất còn bán được từ tồn NL (món CT, gồm CT lồng).
 * null = không phải CT / không tính được; 0 = có NL trên sổ nhưng hết.
 * Bỏ qua dòng CT trỏ món đã xóa / chưa tải — tránh báo hết oan.
 */
export function estimateRecipeServingsLeft(
  product,
  productsById = {},
  depth = 0
) {
  if (!product || !productUsesRecipe(product) || depth > 4) return null;
  const recipe = normalizeRecipe(product.recipe, productsById, {
    estimatedServings: product.estimatedServings,
    convertBatch: true,
  });
  let max = Infinity;
  let stockLines = 0;
  for (const line of recipe) {
    if (line.virtual) continue;
    const need = Number(line.baseQty) || Number(line.qty) || 0;
    if (!line.productId || need <= 0) continue;
    const have = availableComponentStock(
      line.productId,
      productsById,
      depth
    );
    if (have == null) continue;
    stockLines += 1;
    max = Math.min(max, Math.floor(have / need));
  }
  if (!stockLines || max === Infinity) return null;
  return Math.max(0, max);
}

/**
 * NL nào đang kẹt suất (để hiện trên POS).
 * @returns {{ name: string, have: number, need: number } | null}
 */
export function recipeServingsBottleneck(product, productsById = {}) {
  if (!product || !productUsesRecipe(product)) return null;
  const recipe = normalizeRecipe(product.recipe, productsById, {
    estimatedServings: product.estimatedServings,
    convertBatch: true,
  });
  let best = null;
  let bestServings = Infinity;
  for (const line of recipe) {
    if (line.virtual) continue;
    const need = Number(line.baseQty) || Number(line.qty) || 0;
    if (!line.productId || need <= 0) continue;
    const component = productsById?.[line.productId];
    if (!component) continue;
    const have = availableComponentStock(line.productId, productsById, 0);
    if (have == null) continue;
    const servings = Math.floor(have / need);
    if (servings < bestServings) {
      bestServings = servings;
      best = {
        name: component.name || line.productId,
        have,
        need,
        servings,
      };
    }
  }
  return best;
}

export function serializeSaleItems(items = [], productsById = {}) {
  return items.map((item) => {
    const qty = Number(item.qty) || 0;
    const unitFactor = Math.max(1, Number(item.unitFactor) || 1);
    const baseQty =
      item.baseQty != null ? Number(item.baseQty) || 0 : qty * unitFactor;
    const unitPrice = Number(item.unitPrice ?? item.price) || 0;
    const unitCost = Number(item.unitCost ?? item.sellCost ?? item.cost) || 0;
    const usesRecipe = productUsesRecipe({
      kind: "finished",
      costMode: item.costMode,
      recipe: item.recipe,
    });
    return {
      productId: String(item.productId || item.id || ""),
      name: String(item.name || ""),
      qty,
      unitId: item.unitId || "base",
      unitLabel: item.unitLabel || "",
      unitFactor,
      baseQty,
      unitPrice,
      unitCost,
      lineRevenue: Math.round(
        Number(item.lineRevenue) || qty * unitPrice
      ),
      lineCogs: Math.round(Number(item.lineCogs) || qty * unitCost),
      costMode: usesRecipe ? COST_MODE.RECIPE : COST_MODE.MANUAL,
      recipe: usesRecipe
        ? normalizeRecipe(item.recipe, productsById, {
            estimatedServings: item.estimatedServings,
            convertBatch: true,
          })
        : [],
      estimatedServings: Math.max(1, Number(item.estimatedServings) || 100),
    };
  });
}

/**
 * Tổng kết tồn kho theo giá nhập (cost).
 * Bỏ món công thức POS (không tồn — trừ NL trong CT).
 */
export function summarizeInventory(products = []) {
  const list = Array.isArray(products) ? products : [];
  let skuCount = 0;
  let totalQty = 0;
  let costValue = 0;
  let sellValue = 0;
  let ingredientQty = 0;
  let ingredientValue = 0;
  let finishedQty = 0;
  let finishedCostValue = 0;
  let finishedSellValue = 0;
  let lowStockCount = 0;

  for (const p of list) {
    if (p?.active === false) continue;
    if (productUsesRecipe(p)) continue;
    const qty = Number(p.inStock) || 0;
    const cost = Number(p.cost) || 0;
    const price = Number(p.price) || 0;
    const lineCost = qty * cost;
    const lineSell = qty * price;
    const kind = String(p.kind || "");

    skuCount += 1;
    totalQty += qty;
    costValue += lineCost;
    if (qty > 0 && qty <= 5) lowStockCount += 1;

    if (kind === "ingredient") {
      ingredientQty += qty;
      ingredientValue += lineCost;
    } else {
      finishedQty += qty;
      finishedCostValue += lineCost;
      finishedSellValue += lineSell;
      sellValue += lineSell;
    }
  }

  const roundQty = (value) => Math.round((Number(value) || 0) * 100) / 100;

  return {
    skuCount,
    totalQty: roundQty(totalQty),
    costValue,
    sellValue,
    ingredientQty: roundQty(ingredientQty),
    ingredientValue,
    finishedQty: roundQty(finishedQty),
    finishedCostValue,
    finishedSellValue,
    lowStockCount,
  };
}

export function lineStockCostValue(product) {
  return (Number(product?.inStock) || 0) * (Number(product?.cost) || 0);
}
