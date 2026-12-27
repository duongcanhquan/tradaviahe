import { currentUnitCost } from "./cogs.js";
import { normalizeRecipe, productUsesRecipe } from "./recipe.js";
import { stockDeltasForSaleItems } from "./stock.js";

/**
 * Xuất kho không bán: NV ăn, chủ dùng, ngoại giao, hủy hàng.
 * Trừ tồn theo giá vốn lúc xuất — không đụng két / quỹ (tiền đã chi lúc nhập).
 * Không Firebase.
 */

export const STOCK_OUT_REASONS = [
  { id: "staff_meal", label: "Nhân viên ăn/uống", needsPerson: true },
  { id: "owner_use", label: "Chủ / Admin dùng", needsPerson: true, needsNote: true },
  { id: "hospitality", label: "Ngoại giao, biếu khách", needsNote: true },
  { id: "spoilage", label: "Hủy: hỏng, hết hạn, thừa" },
];

/** Phiếu từ mức này phải ghi chú rõ dù lý do nào. */
export const STOCK_OUT_NOTE_THRESHOLD = 200000;

const MIN_NOTE_LENGTH = 8;

export function stockOutReason(id) {
  return STOCK_OUT_REASONS.find((r) => r.id === id) || null;
}

export function stockOutReasonLabel(id) {
  return stockOutReason(id)?.label || "Khác";
}

export function isStockOutTarget(product) {
  if (!product?.id || product.active === false) return false;
  return product.kind === "ingredient" || product.kind === "finished";
}

function foldText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/\s+/g, " ")
    .trim();
}

/** Tìm món không phân biệt dấu: "trung" khớp "Trứng gà". */
export function matchesStockOutSearch(product, query) {
  const q = foldText(query);
  if (!q) return false;
  return foldText(product?.name).includes(q);
}

/** Nút +/−: giữ số lẻ (0,5 kg → 1,5), không xuống dưới 0. */
export function stepStockOutQty(raw, delta) {
  const current = parseStockOutQty(raw);
  const next = Math.round((current + Number(delta || 0)) * 1000) / 1000;
  if (next > 0) return next;
  return current > 0 ? current : 1;
}

export function parseStockOutQty(raw) {
  const text = String(raw ?? "").trim().replace(",", ".");
  if (!text) return 0;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Một dòng xuất theo đơn vị gốc; món CT tính theo suất và trừ NL. */
export function buildStockOutLine(product, qtyRaw, productsById = {}) {
  const qty = parseStockOutQty(qtyRaw);
  if (!product?.id) throw new Error("Thiếu món");
  if (qty <= 0) throw new Error(`Số lượng phải > 0: ${product.name || "món"}`);
  const usesRecipe = productUsesRecipe(product);
  const servings = Math.max(1, Number(product.estimatedServings) || 100);
  const unitCost = Math.round(currentUnitCost(product, "base", productsById));
  return {
    productId: String(product.id),
    name: String(product.name || ""),
    unit: product.packaging?.baseUnit || product.unit || "đv",
    qty,
    unitId: "base",
    unitFactor: 1,
    baseQty: qty,
    unitCost,
    lineCost: Math.round(qty * unitCost),
    costMode: usesRecipe ? "recipe" : "manual",
    recipe: usesRecipe
      ? normalizeRecipe(product.recipe, productsById, {
          estimatedServings: servings,
          convertBatch: true,
        })
      : [],
    estimatedServings: servings,
  };
}

export function stockOutDeltas(lines = [], productsById = {}) {
  return stockDeltasForSaleItems(lines, -1, productsById);
}

export function sumStockOutCost(lines = []) {
  return (lines || []).reduce(
    (sum, line) => sum + (Number(line?.lineCost) || 0),
    0
  );
}

/** Kiểm lý do / người dùng / ghi chú trước khi ghi phiếu. */
export function assertStockOutInput({
  reason,
  takenBy = "",
  note = "",
  lines = [],
} = {}) {
  const def = stockOutReason(reason);
  if (!def) throw new Error("Chọn lý do hao hụt");
  if (!lines.length) throw new Error("Chọn ít nhất một món và số lượng");
  const person = String(takenBy || "").trim();
  if (def.needsPerson && !person) {
    throw new Error("Ghi tên người lấy / người dùng");
  }
  const text = String(note || "").trim();
  const total = sumStockOutCost(lines);
  const noteRequired =
    def.needsNote || total >= STOCK_OUT_NOTE_THRESHOLD;
  if (noteRequired && text.length < MIN_NOTE_LENGTH) {
    throw new Error(
      def.needsNote
        ? `“${def.label}” phải ghi rõ lý do (ít nhất ${MIN_NOTE_LENGTH} ký tự)`
        : `Phiếu lớn phải ghi rõ lý do (ít nhất ${MIN_NOTE_LENGTH} ký tự)`
    );
  }
  return { reason: def.id, takenBy: person, note: text, totalCost: total };
}

export function stockOutNoteRequired(reason, totalCost = 0) {
  const def = stockOutReason(reason);
  return Boolean(def?.needsNote) || Number(totalCost) >= STOCK_OUT_NOTE_THRESHOLD;
}

/** Tổng phiếu xuất (bỏ phiếu đã hủy), tách theo lý do và người. */
export function summarizeStockOuts(rows = []) {
  const byReason = {};
  const byPerson = {};
  let total = 0;
  let count = 0;
  for (const row of rows || []) {
    if (!row || row.voided) continue;
    const value = Number(row.totalCost) || 0;
    total += value;
    count += 1;
    const reason = row.reason || "other";
    byReason[reason] = (byReason[reason] || 0) + value;
    const person = String(row.takenBy || "").trim();
    if (person) byPerson[person] = (byPerson[person] || 0) + value;
  }
  return { total, count, byReason, byPerson };
}

/** Hao hụt kiểm kho = giá trị thiếu − giá trị thừa (âm = dư). */
export function stocktakeLossValue(stocktakes = []) {
  let loss = 0;
  for (const row of stocktakes || []) {
    if (!row || row.voided) continue;
    loss +=
      (Number(row.shortageValue) || 0) - (Number(row.surplusValue) || 0);
  }
  return loss;
}

/** Lãi gộp trừ hàng xuất không bán và hao hụt kiểm kho. */
export function profitAfterLosses(grossMargin, { stockOutTotal = 0, stocktakeLoss = 0 } = {}) {
  return (
    (Number(grossMargin) || 0) -
    (Number(stockOutTotal) || 0) -
    (Number(stocktakeLoss) || 0)
  );
}
