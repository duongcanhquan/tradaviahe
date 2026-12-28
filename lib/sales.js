import {
  addDoc,
  collection,
  doc,
  getDoc,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from "firebase/firestore";
import { actorFields } from "./audit";
import { db } from "./firebase";
import { canDeleteSales, canEditSales } from "./roles";
import { assertSellPriceCoversCost, sumSaleCogs } from "./cogs";
import { productUsesRecipe } from "./recipe";
import {
  serializeSaleItems,
  stockDeltasForSaleItems,
  checkStockDeltas,
} from "./stock";
import {
  inputValueToDateKey,
  timestampForBusinessDate,
  todayKey,
} from "./utils";

/** Bill NV trả giá gốc gắn với phiếu hao hụt — chỉ hủy từ màn Khai báo hao hụt. */
function assertNotStaffUseBill(data) {
  if (data?.source === "staff_use") {
    throw new Error(
      "Bill nhân viên sử dụng — Super Admin hủy ở màn Khai báo hao hụt"
    );
  }
}

function stockEntries(deltas) {
  return Object.entries(deltas || {}).filter(
    ([, delta]) => Number(delta) !== 0
  );
}

/**
 * Đọc tồn rồi ghi trong cùng một transaction — hai máy bán cùng lúc không trừ chồng.
 * Mọi lần đọc phải xong trước khi ghi.
 * skipMissing=true: bỏ qua món đã xóa (dùng khi hoàn tồn lúc xóa bill cũ).
 */
export async function readStockForUpdate(
  transaction,
  deltas,
  { skipMissing = false, allowNegative = false } = {}
) {
  const checks = [];
  for (const [productId, delta] of stockEntries(deltas)) {
    const ref = doc(db, "products", productId);
    const snap = await transaction.get(ref);
    if (!snap.exists()) continue;
    checks.push({
      productId,
      delta: Number(delta),
      ref,
      data: snap.data() || {},
    });
  }

  const productsById = {};
  for (const row of checks) {
    productsById[row.productId] = {
      inStock: row.data.inStock,
      name: row.data.name || "",
    };
  }
  checkStockDeltas(productsById, deltas, { allowNegative });

  const applied = {};
  const nextStock = {};
  for (const row of checks) {
    const have = Number(row.data.inStock) || 0;
    let delta = row.delta;
    let next = have + delta;
    // Món pha: thiếu NL vẫn bán — kẹp ≥ 0 (rules NV không cho tồn âm).
    if (allowNegative && next < 0) {
      delta = -have;
      next = 0;
    }
    if (delta === 0 && row.delta !== 0 && allowNegative) {
      // Không còn tồn để trừ — vẫn ghi phiếu bán, bỏ qua update kho.
      applied[row.productId] = 0;
      nextStock[row.productId] = have;
      continue;
    }
    transaction.update(row.ref, {
      inStock: next,
      updatedAt: serverTimestamp(),
    });
    applied[row.productId] = delta;
    nextStock[row.productId] = next;
  }

  // Phiếu có delta nhưng món đã xóa khỏi sổ → không bỏ qua thầm lặng (khi ghi mới).
  // skipMissing=true khi hoàn tồn từ bill cũ — món có thể đã bị xóa sau khi bán.
  if (!skipMissing) {
    for (const [productId, delta] of stockEntries(deltas)) {
      if (applied[productId] != null) continue;
      if (Number(delta) === 0) continue;
      throw new Error(
        `Không tìm thấy món kho (${productId}) để cập nhật tồn — kiểm tra lại trước khi tiếp tục`
      );
    }
  }

  return { applied, nextStock };
}

/**
 * Ghi thu bán hàng POS + trừ kho (recipe → nguyên liệu, không recipe → món).
 */
export async function recordPosSale({
  amount,
  paymentMethod,
  note,
  items = [],
  user,
  profile,
  productsById = {},
}) {
  const value = Number(amount) || 0;
  if (value <= 0) throw new Error("Số tiền phải > 0");
  if (paymentMethod !== "cash" && paymentMethod !== "banking") {
    throw new Error("Chọn hình thức thanh toán");
  }

  const saleItems = serializeSaleItems(items, productsById);
  for (const line of saleItems) {
    const product = productsById[line.productId];
    if (product) assertSellPriceCoversCost(product, productsById);
  }
  const { cogsTotal, cogsStatus } = sumSaleCogs(saleItems);
  const noteText =
    String(note || "").trim() ||
    saleItems.map((item) => `${item.name} x${item.qty}`).join(", ") ||
    "Thu bán hàng";

  const stockDeltas = stockDeltasForSaleItems(saleItems, -1, productsById);
  // POS: luôn ghi thu được — trừ kho mềm (kẹp ≥ 0), không chặn vì sổ lệch.

  const txRef = doc(collection(db, "transactions"));
  const salePayload = {
    amount: value,
    type: "income",
    category: "bán hàng",
    businessLine: "shop",
    timestamp: serverTimestamp(),
    businessDate: todayKey(),
    note: noteText,
    paymentMethod,
    source: "pos",
    items: saleItems,
    cogsTotal,
    cogsStatus,
    ...actorFields(user, profile),
  };

  const applied = await runTransaction(db, async (transaction) => {
    const stock = await readStockForUpdate(transaction, stockDeltas, {
      // Soft: thiếu tồn / NL đã xóa khỏi sổ không chặn ghi thu POS
      allowNegative: true,
      skipMissing: true,
    });
    transaction.set(txRef, { ...salePayload, stockAdjustments: stock.applied });
    return stock;
  });

  return {
    id: txRef.id,
    stockAdjustments: applied.applied,
    nextStock: applied.nextStock,
  };
}

/**
 * Gõ số tiền CK theo ngày nghiệp vụ (Đối soát) — không trừ kho.
 */
export async function recordBankingByDate({
  amount,
  dateInput,
  note = "",
  user,
  profile,
}) {
  const value = Number(String(amount).replace(/\D/g, "")) || 0;
  if (value <= 0) throw new Error("Số tiền CK phải > 0");
  if (!dateInput) throw new Error("Chọn ngày nhận CK");

  const businessDate = inputValueToDateKey(dateInput);
  const noteText =
    String(note || "").trim() || `Thu CK ngày ${businessDate}`;

  await addDoc(collection(db, "transactions"), {
    amount: value,
    type: "income",
    category: "bán hàng",
    businessLine: "shop",
    timestamp: timestampForBusinessDate(dateInput),
    businessDate,
    note: noteText,
    paymentMethod: "banking",
    source: "banking_by_date",
    ...actorFields(user, profile),
  });

  return { amount: value, businessDate };
}

/**
 * Sửa khoản thu bán hàng — chỉ tiền/ghi chú/ngày (không đổi kho).
 */
export async function updateSaleTransaction({
  id,
  amount,
  note,
  paymentMethod,
  dateInput,
  role,
}) {
  if (!canEditSales(role)) {
    throw new Error("Không có quyền sửa khoản thu");
  }
  if (!id) throw new Error("Thiếu mã giao dịch");

  const value = Number(String(amount ?? "").replace(/\D/g, "")) || 0;
  if (value <= 0) throw new Error("Số tiền phải > 0");
  if (paymentMethod !== "cash" && paymentMethod !== "banking") {
    throw new Error("Chọn hình thức thanh toán");
  }
  if (!dateInput) throw new Error("Chọn ngày");

  const businessDate = inputValueToDateKey(dateInput);
  const current = await getDoc(doc(db, "transactions", id));
  if (!current.exists()) throw new Error("Không tìm thấy giao dịch");
  assertNotStaffUseBill(current.data());
  await updateDoc(doc(db, "transactions", id), {
    amount: value,
    note: String(note || "").trim() || "Thu bán hàng",
    paymentMethod,
    businessDate,
    timestamp: timestampForBusinessDate(dateInput),
    category: "bán hàng",
    type: "income",
    updatedAt: serverTimestamp(),
  });
}

/** Đọc món (+ NL trong CT lồng) trong transaction để hoàn kho đúng tầng. */
async function loadProductsForStockRestore(transaction, items = []) {
  const productsById = {};
  const queue = [];
  const seen = new Set();
  for (const item of items) {
    const id = String(item?.productId || item?.id || "").trim();
    if (id) queue.push(id);
    for (const line of item?.recipe || []) {
      const lineId = String(line?.productId || "").trim();
      if (lineId) queue.push(lineId);
    }
  }
  while (queue.length && seen.size < 80) {
    const productId = queue.pop();
    if (!productId || seen.has(productId)) continue;
    seen.add(productId);
    const ref = doc(db, "products", productId);
    const snap = await transaction.get(ref);
    if (!snap.exists()) continue;
    const data = { id: snap.id, ...snap.data() };
    productsById[productId] = data;
    if (!productUsesRecipe(data)) continue;
    for (const line of data.recipe || []) {
      const nestedId = String(line?.productId || "").trim();
      if (nestedId && !seen.has(nestedId)) queue.push(nestedId);
    }
  }
  return productsById;
}

/**
 * Xóa khoản thu — hoàn kho nếu giao dịch có stockAdjustments / items.
 */
export async function deleteSaleTransaction(id, role) {
  if (!canDeleteSales(role)) {
    throw new Error("Không có quyền xóa khoản thu");
  }
  if (!id) throw new Error("Thiếu mã giao dịch");

  const txRef = doc(db, "transactions", id);

  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(txRef);
    if (!snap.exists()) {
      throw new Error("Không tìm thấy giao dịch");
    }
    const data = snap.data() || {};
    assertNotStaffUseBill(data);
    let restoreDeltas = {};

    if (
      data.stockAdjustments &&
      typeof data.stockAdjustments === "object" &&
      Object.keys(data.stockAdjustments).length
    ) {
      // stockAdjustments lúc bán là số âm → đảo dấu để hoàn
      for (const [productId, delta] of Object.entries(data.stockAdjustments)) {
        restoreDeltas[productId] = -Number(delta) || 0;
      }
    } else if (Array.isArray(data.items) && data.items.length) {
      const productsById = await loadProductsForStockRestore(
        transaction,
        data.items
      );
      restoreDeltas = stockDeltasForSaleItems(data.items, 1, productsById);
    }

    await readStockForUpdate(transaction, restoreDeltas, { skipMissing: true });
    transaction.delete(txRef);
  });
}
