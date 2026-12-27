import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  where,
} from "firebase/firestore";
import { actorFields } from "./audit";
import { parseRangeBound } from "./dateRange";
import { db } from "./firebase";
import { mapDocs } from "./liveCollection";
import { canStocktake } from "./roles";
import { readStockForUpdate } from "./sales";
import {
  assertStockOutInput,
  buildStockOutLine,
  staffSaleItems,
  stockOutDeltas,
} from "./stockOut";
import { todayInputValue, todayKey } from "./utils";

export const STOCK_OUT_COLLECTION = "stock_outs";

/**
 * Ghi phiếu hao hụt + trừ tồn (+ thu tiền NV) trong một transaction.
 * entries: [{ product, qty }]
 */
export async function commitStockOut({
  entries = [],
  reason,
  takenBy,
  note,
  productsById = {},
  user,
  profile,
} = {}) {
  if (!canStocktake(profile?.role)) {
    throw new Error("Quản lý trở lên mới được xuất kho");
  }
  const lines = entries.map(({ product, qty }) =>
    buildStockOutLine(product, qty, productsById)
  );
  const checked = assertStockOutInput({ reason, takenBy, note, lines });
  const deltas = stockOutDeltas(lines, productsById);
  const ref = doc(collection(db, STOCK_OUT_COLLECTION));
  const payRef =
    checked.paidAmount > 0 ? doc(collection(db, "transactions")) : null;
  const actor = actorFields(user, profile);
  const businessDate = todayKey();

  const stock = await runTransaction(db, async (transaction) => {
    // Sổ có thể lệch — vẫn ghi đủ giá vốn đã dùng, tồn kẹp về 0.
    const result = await readStockForUpdate(transaction, deltas, {
      allowNegative: true,
    });
    if (payRef) {
      // Bill bán cho NV đúng giá gốc: tiền mặt vào két, kho gắn với bill để
      // xóa bill ở Đối soát cũng trả lại tồn.
      const items = staffSaleItems(lines);
      transaction.set(payRef, {
        amount: checked.paidAmount,
        type: "income",
        category: "bán hàng",
        businessLine: "shop",
        timestamp: serverTimestamp(),
        businessDate,
        note: `${checked.takenBy} sử dụng · trả giá gốc`,
        paymentMethod: "cash",
        source: "staff_use",
        items,
        cogsTotal: checked.totalCost,
        cogsStatus: "snapshotted",
        stockAdjustments: result.applied,
        stockOutId: ref.id,
        ...actor,
      });
    }
    transaction.set(ref, {
      timestamp: serverTimestamp(),
      createdAt: serverTimestamp(),
      businessDate,
      reason: checked.reason,
      takenBy: checked.takenBy,
      note: checked.note,
      items: lines,
      totalCost: checked.totalCost,
      paidAmount: checked.paidAmount,
      paymentTxId: payRef ? payRef.id : null,
      stockAdjustments: result.applied,
      voided: false,
      ...actor,
    });
    return result;
  });

  return {
    id: ref.id,
    totalCost: checked.totalCost,
    paidAmount: checked.paidAmount,
    nextStock: stock.nextStock,
  };
}

/**
 * Super Admin hủy phiếu ghi nhầm — trả lại tồn đã trừ, giữ phiếu để truy vết.
 * Phiếu nhân viên đã trả tiền: xóa luôn bill thu giá gốc (tồn trả theo bill).
 */
export async function voidStockOut(id, { user, profile } = {}) {
  if (profile?.role !== "superadmin") {
    throw new Error("Chỉ Super Admin hủy phiếu");
  }
  if (!id) throw new Error("Thiếu mã phiếu");
  const ref = doc(db, STOCK_OUT_COLLECTION, id);
  return runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists()) throw new Error("Không tìm thấy phiếu");
    const data = snap.data() || {};
    if (data.voided) throw new Error("Phiếu đã hủy");

    let adjustments = data.stockAdjustments || {};
    let payRef = null;
    if (data.paymentTxId) {
      payRef = doc(db, "transactions", String(data.paymentTxId));
      const paySnap = await transaction.get(payRef);
      if (paySnap.exists()) {
        adjustments = paySnap.data()?.stockAdjustments || {};
      } else {
        // Bill thu đã bị xóa ở Đối soát — tồn đã được trả lúc đó.
        adjustments = {};
        payRef = null;
      }
    }

    const restore = {};
    for (const [productId, delta] of Object.entries(adjustments)) {
      const back = -Number(delta) || 0;
      if (back) restore[productId] = back;
    }
    const stock = await readStockForUpdate(transaction, restore, {
      skipMissing: true,
    });
    if (payRef) transaction.delete(payRef);
    const actor = actorFields(user, profile);
    transaction.update(ref, {
      voided: true,
      voidedAt: serverTimestamp(),
      voidedBy: actor.createdBy,
      voidedByName: actor.createdByName,
    });
    return { nextStock: stock.nextStock };
  });
}

function rangeMs(fromInput, toInput) {
  const today = todayInputValue();
  const from = fromInput || toInput || today;
  const to = toInput || from || today;
  const startMs = parseRangeBound(from, false);
  const endMs = parseRangeBound(to, true);
  if (startMs == null || endMs == null) return null;
  return { startMs, endMs };
}

/** Phiếu xuất trong kỳ, mới nhất trước. */
export async function readStockOutsInRange(fromInput, toInput) {
  const range = rangeMs(fromInput, toInput);
  if (!range) return [];
  const snap = await getDocs(
    query(
      collection(db, STOCK_OUT_COLLECTION),
      where("timestamp", ">=", Timestamp.fromMillis(range.startMs)),
      where("timestamp", "<=", Timestamp.fromMillis(range.endMs)),
      orderBy("timestamp", "desc")
    )
  );
  return mapDocs(snap);
}

/** Phiếu kiểm kho trong kỳ — để tính hao hụt. */
export async function readStocktakesInRange(fromInput, toInput) {
  const range = rangeMs(fromInput, toInput);
  if (!range) return [];
  const snap = await getDocs(
    query(
      collection(db, "stocktakes"),
      where("createdAt", ">=", Timestamp.fromMillis(range.startMs)),
      where("createdAt", "<=", Timestamp.fromMillis(range.endMs)),
      orderBy("createdAt", "desc")
    )
  );
  return mapDocs(snap);
}
