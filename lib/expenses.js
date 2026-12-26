import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { actorFields } from "./audit";
import { db } from "./firebase";
import {
  canAdjustShopFund,
  canChooseInventoryFundSource,
  canDeleteShopFundEntry,
  canManageShop,
  canSetInventoryCost,
} from "./roles";
import { productUsesRecipe } from "./recipe.js";
import {
  CAPITAL_COLLECTION,
  CAPITAL_KINDS,
} from "./shareholderCapital";
import {
  inputValueToDateKey,
  dateKeyToInputValue,
  timestampForBusinessDate,
  todayInputValue,
  todayKey,
} from "./utils";
import {
  catalogReceiveUnitPrice,
  findUnit,
  deriveReceiveCostUpdate,
  planVoidInventoryReceive,
  planReleaseInventoryReceiveMoney,
} from "./packaging.js";
import {
  assertExpenseNote,
  assertManagerLargeExpenseNote,
  shopTillBalance,
} from "./shopFundCloseMath.js";

async function syncShopFundCloseAfterChange(row) {
  const { reopenShopFundClosesForRow } = await import("./shopFundClose.js");
  try {
    await reopenShopFundClosesForRow(row);
  } catch (firstError) {
    try {
      await reopenShopFundClosesForRow(row);
    } catch (error) {
      console.warn("Không mở lại được bản chốt quỹ", firstError, error);
      throw new Error(
        "Phiếu đã xử lý nhưng bản chốt quỹ chưa tính lại. Vào Quỹ, chọn Từ đầu để hệ thống chốt lại."
      );
    }
  }
}

export {
  assertExpenseNote,
  assertManagerLargeExpenseNote,
  MANAGER_EXPENSE_WARN_AMOUNT,
  normalizeExpenseNote,
  shopTillBalance,
} from "./shopFundCloseMath.js";

/** Loại giao dịch quỹ / chi tiêu cửa hàng */
export const FUND_TYPES = {
  fundIn: "fund_in",
  expense: "expense",
};

/**
 * Hạng mục chi — mới + cũ (legacy vẫn map được khi xem).
 */
export const EXPENSE_CATEGORIES = [
  { value: "nhập hàng", label: "Nhập hàng" },
  { value: "thiết bị", label: "Thiết bị (ngoài CĐT)" },
  { value: "quan hệ", label: "Quan hệ" },
  { value: "trả lương", label: "Trả lương" },
  { value: "khác", label: "Khác" },
];

/** Hạng mục form chi tay — không gồm nhập hàng (nhập chỉ qua màn Nhập hàng). */
export const MANUAL_EXPENSE_CATEGORIES = EXPENSE_CATEGORIES.filter(
  (c) => c.value !== "nhập hàng"
);

/** Chuẩn hóa category cũ → giá trị mới để lọc / báo cáo */
const CATEGORY_ALIASES = {
  "nhập nguyên liệu": "nhập hàng",
  "nhập hàng": "nhập hàng",
  "xây dựng": "xây dựng",
  "thiết bị": "thiết bị",
  "quan hệ": "quan hệ",
  "chi phí đối ngoại": "quan hệ",
  "trả lương": "trả lương",
  khác: "khác",
};

export function normalizeExpenseCategory(raw) {
  const key = String(raw || "")
    .trim()
    .toLowerCase();
  if (!key) return "khác";
  // Alias đã biết → hạng mục chuẩn; còn lại gộp vào "khác" (tránh lệch tổng vs thẻ hạng mục)
  return CATEGORY_ALIASES[key] || "khác";
}

export function expenseCategoryLabel(raw) {
  const normalized = normalizeExpenseCategory(raw);
  const found = EXPENSE_CATEGORIES.find((c) => c.value === normalized);
  if (found) return found.label;
  return String(raw || "Khác");
}

export function isFundIn(row) {
  return row?.type === FUND_TYPES.fundIn;
}

export function isShopExpense(row) {
  return row?.type === FUND_TYPES.expense;
}

/** Giao dịch thuộc sổ quỹ cửa hàng (nạp + chi) — loại trừ mảng xây dựng */
export function isShopFundEntry(row) {
  if (!row) return false;
  if (row.businessLine === "construction") return false;
  return isFundIn(row) || isShopExpense(row);
}

/** Chi vận hành quán (P&L / cổ tức) — bỏ chuyển quỹ nội bộ */
export function isShopOperatingExpense(row) {
  if (!row || row.type !== FUND_TYPES.expense) return false;
  if (row.businessLine === "construction") return false;
  const source = String(row.source || "").toLowerCase();
  if (source.startsWith("transfer_")) return false;
  return true;
}

/**
 * Số dư két kỳ = nạp quỹ + thu bán hàng tiền mặt − chi quỹ.
 * Thu CK bán hàng không vào két (tính vào số dư vốn).
 *
 * @param {Array} fundRows — dòng fund_in / expense
 * @param {number} cashSalesTotal — tổng thu bán hàng tiền mặt (POS…)
 */
/**
 * Két tiền mặt: chỉ nạp/chi TM (+ thu bán TM).
 * Nạp/chi CK không vào két vật lý (theo dõi riêng).
 */
export function summarizeShopFund(fundRows = [], cashSalesTotal = 0) {
  let fundIn = 0;
  let expense = 0;
  let bankingFundIn = 0;
  let bankingExpense = 0;
  const byCategory = {};
  const cashSales = Number(cashSalesTotal) || 0;

  for (const t of fundRows) {
    const amount = Number(t.amount) || 0;
    const isBanking = t.paymentMethod === "banking";
    if (isFundIn(t)) {
      if (isBanking) bankingFundIn += amount;
      else fundIn += amount;
      continue;
    }
    if (isShopExpense(t)) {
      if (isBanking) bankingExpense += amount;
      else expense += amount;
      const cat = normalizeExpenseCategory(t.category);
      byCategory[cat] = (byCategory[cat] || 0) + amount;
    }
  }

  return {
    fundIn,
    cashSales,
    expense,
    bankingFundIn,
    bankingExpense,
    balance: shopTillBalance({ fundIn, cashSales, expense }),
    byCategory,
  };
}

function parseAmount(amount) {
  return Number(String(amount ?? "").replace(/\D/g, "")) || 0;
}

/**
 * Nạp tiền vào quỹ cửa hàng.
 */
export async function recordFundIn({
  amount,
  note = "",
  dateInput = null,
  paymentMethod = "cash",
  user,
  profile,
  capitalEntryId = null,
  source = "shop_fund",
}) {
  if (!canAdjustShopFund(profile?.role)) {
    throw new Error("Chỉ Chủ đầu tư / Super Admin được nạp quỹ cửa hàng");
  }

  const value = parseAmount(amount);
  if (value <= 0) throw new Error("Số tiền nạp phải > 0");

  const businessDate = dateInput
    ? inputValueToDateKey(dateInput)
    : todayKey();
  const noteText =
    String(note || "").trim() || `Nạp quỹ cửa hàng ${businessDate}`;

  const payload = {
    amount: value,
    type: FUND_TYPES.fundIn,
    category: "quỹ cửa hàng",
    timestamp: dateInput
      ? timestampForBusinessDate(dateInput)
      : serverTimestamp(),
    businessDate,
    note: noteText,
    paymentMethod:
      paymentMethod === "banking" ? "banking" : "cash",
    source: capitalEntryId ? "capital_to_shop" : source,
    businessLine: "shop",
    ...actorFields(user, profile),
  };
  if (capitalEntryId) {
    payload.capitalEntryId = String(capitalEntryId);
  }

  const ref = await addDoc(collection(db, "transactions"), payload);

  return { id: ref.id, amount: value, businessDate };
}

/**
 * Ghi khoản chi từ quỹ cửa hàng.
 */
export async function recordShopExpense({
  amount,
  category,
  note = "",
  dateInput = null,
  paymentMethod = "cash",
  user,
  profile,
  productId = null,
  productName = null,
  qty = null,
  unitCost = null,
}) {
  if (!canManageShop(profile?.role)) {
    throw new Error("Không có quyền ghi chi tiêu");
  }

  const value = parseAmount(amount);
  if (value <= 0) throw new Error("Số tiền chi phải > 0");

  const normalized = normalizeExpenseCategory(category);
  if (normalized === "nhập hàng") {
    throw new Error(
      "Nhập hàng chỉ ghi qua màn Nhập hàng (cộng tồn + trừ quỹ cùng lúc)"
    );
  }
  const allowed = MANUAL_EXPENSE_CATEGORIES.some((c) => c.value === normalized);
  if (!allowed) throw new Error("Hạng mục chi không hợp lệ");

  const businessDate = dateInput
    ? inputValueToDateKey(dateInput)
    : todayKey();
  const noteText = assertManagerLargeExpenseNote({
    amount: value,
    note: assertExpenseNote(note),
    investorPlus: canAdjustShopFund(profile?.role),
  });
  // Quản lý chỉ chi từ két tiền mặt. Chủ ĐT / SA mới được ghi chi CK.
  const pay =
    canAdjustShopFund(profile?.role) && paymentMethod === "banking"
      ? "banking"
      : "cash";

  const payload = {
    amount: value,
    type: FUND_TYPES.expense,
    category: normalized,
    timestamp: dateInput
      ? timestampForBusinessDate(dateInput)
      : serverTimestamp(),
    businessDate,
    note: noteText,
    paymentMethod: pay,
    source: "shop_fund",
    businessLine: "shop",
    ...actorFields(user, profile),
  };
  if (productId) payload.productId = productId;
  if (productName) payload.productName = productName;
  if (qty != null) payload.qty = Number(qty) || 0;
  if (unitCost != null) payload.unitCost = Number(unitCost) || 0;

  const ref = await addDoc(collection(db, "transactions"), payload);

  return {
    id: ref.id,
    amount: value,
    businessDate,
    category: normalized,
    paymentMethod: pay,
  };
}

/**
 * Nhập hàng + trừ quỹ cửa hàng (TM hoặc CK) trong một lần lưu.
 * amount = số lượng × giá nhập đơn vị.
 * Đọc tồn/cost mới nhất trong transaction → WAC đúng, tránh mất cập nhật tồn.
 */
export async function receiveInventoryFromShopFund({
  product,
  addQty,
  unitId,
  unitCost,
  paymentMethod = "cash",
  dateInput = null,
  user,
  profile,
  updateCost = false,
}) {
  if (!canManageShop(profile?.role)) {
    throw new Error("Không có quyền nhập hàng từ quỹ");
  }
  if (!product?.id) throw new Error("Thiếu món");
  if (productUsesRecipe(product)) {
    throw new Error(
      "Món công thức POS không nhập kho — nhập nguyên liệu / thành phẩm mua về"
    );
  }

  const receiveQty = Number(addQty) || 0;
  if (receiveQty <= 0) throw new Error("Số lượng nhập phải > 0");
  if (!String(unitId || "").trim()) {
    throw new Error("Chọn đơn vị nhập (lẻ / thùng) — không để trống");
  }

  const hintUnit = findUnit(product, unitId);
  if (!hintUnit) throw new Error("Đơn vị nhập không hợp lệ");

  void updateCost;

  const pay = paymentMethod === "banking" ? "banking" : "cash";
  const businessDate = dateInput
    ? inputValueToDateKey(dateInput)
    : todayKey();
  const payLabel = pay === "banking" ? "CK" : "TM";
  const productRef = doc(db, "products", product.id);
  const txRef = doc(collection(db, "transactions"));
  const allowCustomCost = canSetInventoryCost(profile?.role);

  return runTransaction(db, async (transaction) => {
    const snap = await transaction.get(productRef);
    if (!snap.exists()) throw new Error("Món không tồn tại");
    const fresh = { id: snap.id, ...snap.data() };
    if (productUsesRecipe(fresh)) {
      throw new Error(
        "Món công thức POS không nhập kho — nhập nguyên liệu / thành phẩm mua về"
      );
    }

    // Giữ packaging từ client (withReceivePack) nhưng WAC theo tồn/cost DB.
    const forDerive = {
      ...fresh,
      packaging: product.packaging ?? fresh.packaging,
      units: product.units ?? fresh.units,
      unit: product.unit ?? fresh.unit,
      inStock: fresh.inStock,
      cost: fresh.cost,
    };
    const unit =
      findUnit(forDerive, unitId) || findUnit(product, unitId) || hintUnit;
    if (!unit) throw new Error("Đơn vị nhập không hợp lệ");

    const catalogPrice = catalogReceiveUnitPrice(forDerive, unit);
    let unitReceivePrice = catalogPrice;
    if (allowCustomCost) {
      unitReceivePrice =
        unitCost != null && String(unitCost).trim() !== ""
          ? Number(unitCost)
          : catalogPrice;
    }
    if (!Number.isFinite(unitReceivePrice) || unitReceivePrice <= 0) {
      throw new Error(
        allowCustomCost
          ? "Giá nhập không hợp lệ"
          : "Chưa có giá vốn trên sổ — nhờ Chủ đầu tư / Super Admin ghi giá trước khi nhập"
      );
    }

    const derived = deriveReceiveCostUpdate(forDerive, {
      unit,
      receiveQty,
      unitReceivePrice,
    });
    const { baseQty, amount } = derived;
    const before = Number(fresh.inStock) || 0;
    const after = before + baseQty;
    const baseUnit =
      String(
        forDerive?.packaging?.baseUnit || forDerive?.unit || "đv"
      ).trim() || "đv";
    const costNote =
      derived.costMethod === "wac"
        ? ` · giá vốn BQ ${derived.baseUnitCost}/${baseUnit}`
        : ` · giá vốn ${derived.baseUnitCost}/${baseUnit}`;
    const note = `Nhập ${product.name || fresh.name || "món"} +${receiveQty} ${
      unit.label || "đv"
    } = ${baseQty} ${baseUnit} · ${payLabel} · đơn giá ${unitReceivePrice}${costNote}`;

    const productPayload = {
      inStock: after,
      updatedAt: serverTimestamp(),
      ...derived.productPatch,
    };
    if (fresh.kind === "ingredient" || product.kind === "ingredient") {
      productPayload.costMode = "manual";
    } else if (fresh.costMode !== "recipe" && product.costMode !== "recipe") {
      productPayload.costMode = "manual";
    }

    transaction.update(productRef, productPayload);
    transaction.set(txRef, {
      amount,
      type: FUND_TYPES.expense,
      category: "nhập hàng",
      timestamp: dateInput
        ? timestampForBusinessDate(dateInput)
        : serverTimestamp(),
      businessDate,
      note,
      paymentMethod: pay,
      source: "inventory_receive",
      businessLine: "shop",
      productId: product.id,
      productName: product.name || fresh.name || "",
      unit: unit.label || product.unit || "",
      unitId: unit.id,
      unitFactor: unit.factor,
      receiveQty,
      baseQty,
      unitReceivePrice,
      baseUnitCost: derived.baseUnitCost,
      purchaseBaseUnitCost: derived.purchaseBaseUnitCost,
      costMethod: derived.costMethod,
      priorQty: derived.priorQty,
      priorCost: derived.priorCost,
      qtyBefore: before,
      qtyAfter: after,
      ...actorFields(user, profile),
    });

    return {
      id: txRef.id,
      amount,
      businessDate,
      paymentMethod: pay,
      qty: receiveQty,
      receiveQty,
      baseQty,
      unitId: unit.id,
      unitFactor: unit.factor,
      before,
      after,
      unitCost: unitReceivePrice,
      unitReceivePrice,
      baseUnitCost: derived.baseUnitCost,
      purchaseBaseUnitCost: derived.purchaseBaseUnitCost,
      costMethod: derived.costMethod,
      fundSource: "shop",
    };
  });
}

/**
 * Nhập hàng + trừ quỹ đầu tư (chi tiêu vốn cổ đông).
 * Chỉ Admin (Chủ ĐT) / Super Admin. Ghi vốn + tồn trong một transaction.
 */
export async function receiveInventoryFromCapitalFund({
  product,
  addQty,
  unitId,
  unitCost,
  paymentMethod = "cash",
  dateInput = null,
  user,
  profile,
  updateCost = false,
}) {
  if (!canChooseInventoryFundSource(profile?.role)) {
    throw new Error("Chỉ Admin / Super Admin được trừ quỹ đầu tư khi nhập hàng");
  }
  if (!product?.id) throw new Error("Thiếu món");
  if (productUsesRecipe(product)) {
    throw new Error(
      "Món công thức POS không nhập kho — nhập nguyên liệu / thành phẩm mua về"
    );
  }

  const receiveQty = Number(addQty) || 0;
  if (receiveQty <= 0) throw new Error("Số lượng nhập phải > 0");
  if (!String(unitId || "").trim()) {
    throw new Error("Chọn đơn vị nhập (lẻ / thùng) — không để trống");
  }

  const hintUnit = findUnit(product, unitId);
  if (!hintUnit) throw new Error("Đơn vị nhập không hợp lệ");

  void updateCost;

  const pay = paymentMethod === "banking" ? "banking" : "cash";
  const businessDate = dateInput
    ? inputValueToDateKey(dateInput)
    : todayKey();
  const payLabel = pay === "banking" ? "CK" : "TM";
  const productRef = doc(db, "products", product.id);
  const capitalRef = doc(collection(db, CAPITAL_COLLECTION));
  const allowCustomCost = canSetInventoryCost(profile?.role);

  return runTransaction(db, async (transaction) => {
    const snap = await transaction.get(productRef);
    if (!snap.exists()) throw new Error("Món không tồn tại");
    const fresh = { id: snap.id, ...snap.data() };
    if (productUsesRecipe(fresh)) {
      throw new Error(
        "Món công thức POS không nhập kho — nhập nguyên liệu / thành phẩm mua về"
      );
    }

    const forDerive = {
      ...fresh,
      packaging: product.packaging ?? fresh.packaging,
      units: product.units ?? fresh.units,
      unit: product.unit ?? fresh.unit,
      inStock: fresh.inStock,
      cost: fresh.cost,
    };
    const unit =
      findUnit(forDerive, unitId) || findUnit(product, unitId) || hintUnit;
    if (!unit) throw new Error("Đơn vị nhập không hợp lệ");

    const catalogPrice = catalogReceiveUnitPrice(forDerive, unit);
    let unitReceivePrice = catalogPrice;
    if (allowCustomCost) {
      unitReceivePrice =
        unitCost != null && String(unitCost).trim() !== ""
          ? Number(unitCost)
          : catalogPrice;
    }
    if (!Number.isFinite(unitReceivePrice) || unitReceivePrice <= 0) {
      throw new Error(
        allowCustomCost
          ? "Giá nhập không hợp lệ"
          : "Chưa có giá vốn trên sổ — nhờ Chủ đầu tư / Super Admin ghi giá trước khi nhập"
      );
    }

    const derived = deriveReceiveCostUpdate(forDerive, {
      unit,
      receiveQty,
      unitReceivePrice,
    });
    const { baseQty, amount } = derived;
    const before = Number(fresh.inStock) || 0;
    const after = before + baseQty;
    const baseUnit =
      String(
        forDerive?.packaging?.baseUnit || forDerive?.unit || "đv"
      ).trim() || "đv";
    const costNote =
      derived.costMethod === "wac"
        ? ` · giá vốn BQ ${derived.baseUnitCost}/${baseUnit}`
        : ` · giá vốn ${derived.baseUnitCost}/${baseUnit}`;
    const note = `Nhập hàng từ quỹ đầu tư · ${
      product.name || fresh.name || "món"
    } +${receiveQty} ${
      unit.label || "đv"
    } = ${baseQty} ${baseUnit} · ${payLabel} · đơn giá ${unitReceivePrice}${costNote}`;

    const productPayload = {
      inStock: after,
      updatedAt: serverTimestamp(),
      ...derived.productPatch,
    };
    if (fresh.kind === "ingredient" || product.kind === "ingredient") {
      productPayload.costMode = "manual";
    } else if (fresh.costMode !== "recipe" && product.costMode !== "recipe") {
      productPayload.costMode = "manual";
    }

    transaction.set(capitalRef, {
      investorName: null,
      kind: CAPITAL_KINDS.expense,
      expenseCategory: null,
      amount,
      note,
      dateKey: businessDate || null,
      timestamp: dateInput
        ? timestampForBusinessDate(dateInput)
        : serverTimestamp(),
      createdAt: serverTimestamp(),
      toShopFund: false,
      shopFundTxId: null,
      source: "inventory_receive",
      productId: product.id,
      productName: product.name || fresh.name || "",
      unit: unit.label || product.unit || "",
      unitId: unit.id,
      unitFactor: unit.factor,
      receiveQty,
      baseQty,
      unitReceivePrice,
      baseUnitCost: derived.baseUnitCost,
      purchaseBaseUnitCost: derived.purchaseBaseUnitCost,
      costMethod: derived.costMethod,
      paymentMethod: pay,
      qtyBefore: before,
      qtyAfter: after,
      ...actorFields(user, profile),
    });
    transaction.update(productRef, productPayload);

    return {
      id: capitalRef.id,
      amount,
      businessDate,
      paymentMethod: pay,
      qty: receiveQty,
      receiveQty,
      baseQty,
      unitId: unit.id,
      unitFactor: unit.factor,
      before,
      after,
      unitCost: unitReceivePrice,
      unitReceivePrice,
      baseUnitCost: derived.baseUnitCost,
      purchaseBaseUnitCost: derived.purchaseBaseUnitCost,
      costMethod: derived.costMethod,
      fundSource: "capital",
    };
  });
}

/**
 * Nhập hàng có trừ tiền: quỹ cửa hàng (mặc định) hoặc quỹ đầu tư (Admin/SA).
 */
export async function receiveInventoryPaid({
  fundSource = "shop",
  ...rest
}) {
  if (fundSource === "capital") {
    return receiveInventoryFromCapitalFund(rest);
  }
  return receiveInventoryFromShopFund(rest);
}

/** Đã ghi chi nhập hàng gắn quỹ (mới hoặc bù trừ). */
export function isInventoryFundExpense(row) {
  if (!row || row.type !== FUND_TYPES.expense) return false;
  if (row.businessLine === "construction") return false;
  const source = String(row.source || "");
  if (
    source === "inventory_receive" ||
    source === "inventory_backfill"
  ) {
    return true;
  }
  return normalizeExpenseCategory(row.category) === "nhập hàng";
}

/**
 * Ước lượng bù trừ quỹ cho tồn cũ (không có sổ đơn nhập).
 * = giá trị tồn hiện tại − tổng chi "nhập hàng" đã ghi (không âm).
 */
export function previewInventoryFundBackfill(products = [], transactions = []) {
  const lines = [];
  let stockValue = 0;

  for (const p of products || []) {
    if (p?.active === false) continue;
    if (productUsesRecipe(p)) continue;
    const qty = Number(p.inStock) || 0;
    const unitCost = Number(p.cost) || 0;
    if (qty <= 0 || unitCost <= 0) continue;
    const amount = Math.round(qty * unitCost);
    if (amount <= 0) continue;
    stockValue += amount;
    lines.push({
      productId: p.id,
      productName: p.name || "",
      unit: p.unit || "",
      qty,
      unitCost,
      amount,
    });
  }

  let alreadyCharged = 0;
  let backfillDone = false;
  for (const t of transactions || []) {
    if (!isInventoryFundExpense(t)) continue;
    alreadyCharged += Number(t.amount) || 0;
    if (t.source === "inventory_backfill") backfillDone = true;
  }

  const suggested = Math.max(0, stockValue - alreadyCharged);

  return {
    lines,
    stockValue,
    alreadyCharged,
    suggested,
    backfillDone,
    lineCount: lines.length,
  };
}

/**
 * Ghi một lần chi quỹ bù trừ tồn cũ (idempotent nếu đã có inventory_backfill).
 */
export async function backfillInventoryFundFromStock({
  products = [],
  transactions = [],
  paymentMethod = "cash",
  user,
  profile,
}) {
  if (!canManageShop(profile?.role)) {
    throw new Error("Không có quyền bù trừ quỹ nhập hàng");
  }

  const preview = previewInventoryFundBackfill(products, transactions);
  if (preview.backfillDone) {
    throw new Error("Đã bù trừ tồn cũ trước đó — không chạy lại");
  }
  if (preview.suggested <= 0) {
    throw new Error(
      "Không cần bù trừ: giá trị tồn ≤ chi nhập hàng đã ghi trên quỹ"
    );
  }

  const pay = paymentMethod === "banking" ? "banking" : "cash";
  const via = pay === "banking" ? "CK" : "TM";
  const businessDate = todayKey();
  const note =
    `Bù trừ quỹ — tồn kho cũ (trước khi nhập hàng tự trừ quỹ) · ${via} · ` +
    `${preview.lineCount} món · giá trị tồn ${preview.stockValue} − đã chi ${preview.alreadyCharged}`;

  const ref = await addDoc(collection(db, "transactions"), {
    amount: preview.suggested,
    type: FUND_TYPES.expense,
    category: "nhập hàng",
    timestamp: serverTimestamp(),
    businessDate,
    note,
    paymentMethod: pay,
    source: "inventory_backfill",
    businessLine: "shop",
    stockValue: preview.stockValue,
    alreadyCharged: preview.alreadyCharged,
    backfillLines: preview.lines.slice(0, 80),
    ...actorFields(user, profile),
  });

  return {
    id: ref.id,
    amount: preview.suggested,
    paymentMethod: pay,
    businessDate,
    preview,
  };
}

function receiveBaseQty(row) {
  const stored = Number(row?.baseQty) || 0;
  if (stored > 0) return stored;
  const factor = Math.max(1, Number(row?.unitFactor) || 1);
  return (Number(row?.receiveQty) || 0) * factor;
}

/**
 * Super Admin hủy phiếu nhập nhầm.
 * Một transaction: trừ tồn, trả tiền về đúng quỹ, tính lại giá vốn.
 * Quỹ cửa hàng = xóa khoản chi. Quỹ đầu tư = xóa dòng chi vốn.
 */
export async function voidInventoryReceive({
  id,
  fundSource = "shop",
  role,
}) {
  if (!canDeleteShopFundEntry(role)) {
    throw new Error("Chỉ Super Admin được hủy phiếu nhập");
  }
  if (!id) throw new Error("Thiếu mã phiếu");

  const source = fundSource === "capital" ? "capital" : "shop";
  const moneyRef =
    source === "capital"
      ? doc(db, CAPITAL_COLLECTION, id)
      : doc(db, "transactions", id);

  let closedRow = null;
  const result = await runTransaction(db, async (transaction) => {
    const moneySnap = await transaction.get(moneyRef);
    if (!moneySnap.exists()) throw new Error("Không tìm thấy phiếu nhập");
    const row = { id: moneySnap.id, ...moneySnap.data() };
    closedRow = row;

    if (source === "capital") {
      if (
        row.source !== "inventory_receive" ||
        (row.kind && row.kind !== CAPITAL_KINDS.expense)
      ) {
        throw new Error("Không phải phiếu nhập từ quỹ đầu tư");
      }
    } else if (row.source === "inventory_backfill") {
      throw new Error("Không hủy được bút toán bù trừ tồn — không gắn một món");
    } else if (!isInventoryFundExpense(row)) {
      throw new Error("Không phải phiếu nhập hàng");
    }

    const productId = String(row.productId || "").trim();
    if (!productId) {
      throw new Error("Phiếu không gắn món, không hủy tự động");
    }

    const productRef = doc(db, "products", productId);
    const productSnap = await transaction.get(productRef);
    if (!productSnap.exists()) throw new Error("Món không còn trong kho");
    const product = { id: productSnap.id, ...productSnap.data() };

    const plan = planVoidInventoryReceive(product, {
      baseQty: receiveBaseQty(row),
      amount: row.amount,
      priorCost: row.priorCost,
      qtyAfter: row.qtyAfter,
      baseUnitCost: row.baseUnitCost,
    });

    transaction.update(productRef, {
      inStock: plan.nextQty,
      updatedAt: serverTimestamp(),
      ...plan.productPatch,
    });
    transaction.delete(moneyRef);

    return {
      id,
      fundSource: source,
      productId,
      productName: product.name || row.productName || "",
      amount: plan.amount,
      removeQty: plan.removeQty,
      nextQty: plan.nextQty,
      nextCost: plan.nextCost,
      businessDate: row.businessDate || row.dateKey || null,
      timestamp: row.timestamp || null,
    };
  });

  if (source === "shop" && closedRow) {
    await syncShopFundCloseAfterChange(closedRow);
  }
  return result;
}

export function receiveVoidBlockedByStock(error) {
  const msg = String(error?.message || "");
  return (
    msg.includes("Không đủ tồn") || msg.includes("Giá trị tồn không đủ")
  );
}

/**
 * Super Admin xóa dòng tiền phiếu nhập khi không đảo hết tồn (hàng đã bán).
 * Tiền trả về đúng quỹ. Tồn giữ nguyên. Giá vốn trả về trước phiếu nếu có priorCost
 * — tránh để giá vốn sai (vd 150.000) sau khi đã xóa đơn.
 */
export async function releaseInventoryReceiveMoney({
  id,
  fundSource = "shop",
  role,
}) {
  if (!canDeleteShopFundEntry(role)) {
    throw new Error("Chỉ Super Admin được xóa dòng tiền phiếu nhập");
  }
  if (!id) throw new Error("Thiếu mã phiếu");

  const source = fundSource === "capital" ? "capital" : "shop";
  const moneyRef =
    source === "capital"
      ? doc(db, CAPITAL_COLLECTION, id)
      : doc(db, "transactions", id);

  let closedRow = null;
  const result = await runTransaction(db, async (transaction) => {
    const moneySnap = await transaction.get(moneyRef);
    if (!moneySnap.exists()) throw new Error("Không tìm thấy phiếu");
    const row = { id: moneySnap.id, ...moneySnap.data() };
    closedRow = row;

    if (source === "capital") {
      if (
        row.source !== "inventory_receive" ||
        (row.kind && row.kind !== CAPITAL_KINDS.expense)
      ) {
        throw new Error("Không phải phiếu nhập từ quỹ đầu tư");
      }
    } else if (row.source === "inventory_backfill") {
      throw new Error("Không xóa được bút toán bù trừ tồn — không gắn một món");
    } else if (!isInventoryFundExpense(row)) {
      throw new Error("Không phải phiếu nhập hàng");
    }

    let costRestored = false;
    let nextCost = null;
    const productId = String(row.productId || "").trim();
    if (productId) {
      const productRef = doc(db, "products", productId);
      const productSnap = await transaction.get(productRef);
      if (productSnap.exists()) {
        const product = { id: productSnap.id, ...productSnap.data() };
        const plan = planReleaseInventoryReceiveMoney(product, row);
        if (plan.restoreCost && plan.productPatch) {
          transaction.update(productRef, {
            ...plan.productPatch,
            updatedAt: serverTimestamp(),
          });
          costRestored = true;
          nextCost = plan.nextCost;
        }
      }
    }

    transaction.delete(moneyRef);
    return {
      id,
      fundSource: source,
      amount: Math.round(Number(row.amount) || 0),
      stockUnchanged: true,
      costRestored,
      nextCost,
    };
  });

  if (source === "shop" && closedRow) {
    await syncShopFundCloseAfterChange(closedRow);
  }
  return result;
}

/**
 * Xóa dòng quỹ / chi ngoài — chỉ Super Admin.
 * - Phiếu nhập hàng: cấm (đảo ở Nhập hàng).
 * - Nạp từ vốn (capital_to_shop / capitalEntryId): xóa kèm dòng chi vốn.
 * - Cặp chuyển quỹ (transferGroupId): xóa cả nhóm (shop + XD + vốn nếu có).
 * Xóa expense đơn → số dư quỹ tăng lại.
 */
export async function deleteShopFundEntry(id, role) {
  if (!canDeleteShopFundEntry(role)) {
    throw new Error("Chỉ Super Admin được xóa khoản quỹ / chi");
  }
  if (!id) throw new Error("Thiếu mã giao dịch");
  const ref = doc(db, "transactions", id);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("Không tìm thấy giao dịch");
  const row = { id: snap.id, ...snap.data() };
  if (isInventoryFundExpense(row) && row.source !== "inventory_backfill") {
    throw new Error(
      "Phiếu nhập hàng phải hủy kèm tồn và giá vốn. Dùng Hủy phiếu trên sổ quỹ hoặc Nhập hàng."
    );
  }

  const group = String(row.transferGroupId || "").trim();
  if (group) {
    const siblings = await getDocs(
      query(
        collection(db, "transactions"),
        where("transferGroupId", "==", group)
      )
    );
    const ids = siblings.docs.map((d) => d.id);
    for (const siblingId of ids) {
      await deleteDoc(doc(db, "transactions", siblingId));
    }
    const capitalSnap = await getDocs(
      query(
        collection(db, CAPITAL_COLLECTION),
        where("transferGroupId", "==", group)
      )
    );
    for (const capitalDoc of capitalSnap.docs) {
      await deleteDoc(capitalDoc.ref);
    }
    await syncShopFundCloseAfterChange(row);
    return {
      id,
      cascaded: "transfer_group",
      deletedTx: ids.length,
      deletedCapital: capitalSnap.size,
    };
  }

  let capitalId = String(row.capitalEntryId || "").trim();
  if (!capitalId) {
    const byShop = await getDocs(
      query(
        collection(db, CAPITAL_COLLECTION),
        where("shopFundTxId", "==", id)
      )
    );
    if (!byShop.empty) capitalId = byShop.docs[0].id;
  }

  if (
    capitalId ||
    row.source === "capital_to_shop" ||
    row.source === "transfer_capital_to_shop"
  ) {
    if (!capitalId) {
      throw new Error(
        "Khoản nạp từ vốn nhưng không tìm thấy dòng chi vốn. Xóa dòng vốn trên sổ cổ đông trước, hoặc báo Super Admin gắn lại."
      );
    }
    const { deleteCapitalExpense } = await import("./shareholderCapital");
    const result = await deleteCapitalExpense({
      entryId: capitalId,
      role,
    });
    await syncShopFundCloseAfterChange(row);
    return {
      id,
      cascaded: "capital",
      capitalId,
      removedFundTxIds: result.removedFundTxIds,
      removedConstructionTxIds: result.removedConstructionTxIds,
    };
  }

  await deleteDoc(ref);
  await syncShopFundCloseAfterChange(row);
  return { id, cascaded: null };
}

export {
  isShopFundEditableRow as isShopFundEditable,
  shopFundSourceLabel,
  matchesFundSearch,
} from "./fundSearch.js";

/**
 * Sửa khoản nạp/chi quỹ cửa hàng (không đụng phiếu nhập hàng / cặp chuyển).
 */
export async function updateShopFundEntry({
  id,
  amount,
  category,
  note = "",
  dateInput = null,
  paymentMethod = "cash",
  user,
  profile,
}) {
  if (!canAdjustShopFund(profile?.role)) {
    throw new Error("Chỉ Chủ đầu tư / Super Admin được sửa dòng quỹ đã ghi");
  }
  if (!id) throw new Error("Thiếu mã giao dịch");

  const ref = doc(db, "transactions", id);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("Không tìm thấy giao dịch");
  const row = { id: snap.id, ...snap.data() };
  const { isShopFundEditableRow } = await import("./fundSearch.js");
  if (!isShopFundEditableRow(row)) {
    throw new Error(
      "Khoản này gắn nhập hàng / vốn / chuyển quỹ — sửa ở màn tương ứng hoặc xóa cặp liên quan"
    );
  }

  const value = parseAmount(amount);
  if (value <= 0) throw new Error("Số tiền phải > 0");

  const businessDate = dateInput
    ? inputValueToDateKey(dateInput)
    : row.businessDate || todayKey();
  const pay = paymentMethod === "banking" ? "banking" : "cash";
  const noteText = isShopExpense(row)
    ? assertExpenseNote(note)
    : String(note || "").trim();

  const patch = {
    amount: value,
    note: noteText,
    paymentMethod: pay,
    businessDate,
    timestamp: dateInput
      ? timestampForBusinessDate(dateInput)
      : row.timestamp || serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedBy: user?.uid || null,
    updatedByName: profile?.name || profile?.username || "",
  };

  if (isShopExpense(row)) {
    const normalized = normalizeExpenseCategory(category || row.category);
    if (normalized === "nhập hàng") {
      throw new Error("Không đổi hạng mục sang nhập hàng tại đây");
    }
    const allowed = MANUAL_EXPENSE_CATEGORIES.some((c) => c.value === normalized);
    if (!allowed) throw new Error("Hạng mục chi không hợp lệ");
    patch.category = normalized;
  }

  await updateDoc(ref, patch);
  await syncShopFundCloseAfterChange(row);
  if (businessDate && businessDate !== row.businessDate) {
    await syncShopFundCloseAfterChange({ ...row, businessDate });
  }
  return { id, amount: value, businessDate };
}

/**
 * Chi tiêu vốn → đồng thời nạp vào quỹ cửa hàng (cùng số tiền / ngày / ghi chú).
 * Trừ sổ vốn + tăng số dư két quán — không tính doanh thu.
 */
export async function transferCapitalToShopFund({
  amount,
  note = "",
  dateInput = null,
  paymentMethod = "cash",
  user,
  profile,
}) {
  const { canManageShareholderCapital } = await import("./roles");
  if (!canManageShareholderCapital(profile?.role)) {
    throw new Error("Chỉ tài khoản quản trị được chuyển từ vốn sang quỹ");
  }
  if (!canManageShop(profile?.role)) {
    throw new Error("Không có quyền nạp quỹ cửa hàng");
  }

  const pay =
    paymentMethod === "banking" ? "banking" : "cash";

  const {
    addCapitalExpense,
    markCapitalExpenseLinkedToFund,
  } = await import("./shareholderCapital");
  const businessDate = dateInput
    ? inputValueToDateKey(dateInput)
    : todayKey();
  const via = pay === "banking" ? "CK" : "TM";
  const noteText =
    String(note || "").trim() ||
    `Chuyển từ vốn sang quỹ cửa hàng (${via}) ${businessDate}`;

  const capitalId = await addCapitalExpense({
    amount,
    note: noteText,
    dateKey: businessDate,
    expenseDate: dateInput
      ? timestampForBusinessDate(dateInput)
      : undefined,
    toShopFund: true,
    user,
    profile,
  });

  const fund = await recordFundIn({
    amount,
    note: noteText,
    dateInput,
    paymentMethod: pay,
    user,
    profile,
    capitalEntryId: capitalId,
    source: "capital_to_shop",
  });

  await markCapitalExpenseLinkedToFund(
    capitalId,
    fund.id,
    profile?.role
  );

  return { businessDate, note: noteText, capitalId, fundId: fund.id, paymentMethod: pay };
}

/**
 * Giao dịch chi tiêu vốn đã có → nạp quỹ cửa hàng (1 lần, không tạo chi vốn mới).
 */
export async function convertExistingCapitalExpenseToShopFund({
  entry,
  paymentMethod = "cash",
  user,
  profile,
}) {
  const { canManageShareholderCapital } = await import("./roles");
  if (!canManageShareholderCapital(profile?.role)) {
    throw new Error("Chỉ tài khoản quản trị được chuyển quỹ");
  }
  if (!entry?.id || entry.kind !== "expense") {
    throw new Error("Không phải dòng chi tiêu vốn");
  }
  if (entry.toShopFund || entry.shopFundTxId) {
    throw new Error("Dòng này đã chuyển vào quỹ cửa hàng rồi");
  }

  const { markCapitalExpenseLinkedToFund } = await import(
    "./shareholderCapital"
  );

  const pay =
    paymentMethod === "banking" ? "banking" : "cash";
  const dateInput = entry.dateKey
    ? dateKeyToInputValue(entry.dateKey)
    : todayInputValue();
  const via = pay === "banking" ? "CK" : "TM";
  const noteText =
    String(entry.note || "").trim() ||
    `Chuyển từ vốn sang quỹ (${via})`;

  const fund = await recordFundIn({
    amount: entry.amount,
    note: noteText,
    dateInput,
    paymentMethod: pay,
    user,
    profile,
    capitalEntryId: entry.id,
    source: "capital_to_shop",
  });

  await markCapitalExpenseLinkedToFund(entry.id, fund.id, profile?.role);

  return { fundId: fund.id, paymentMethod: pay };
}

/**
 * Nạp quỹ đồng thời trừ sổ vốn cổ đông (tiền mặt hoặc chuyển khoản).
 * Dùng khi nạp két từ vốn — tránh quỹ tăng mà sổ vốn không trừ.
 */
export async function recordFundInFromCapital({
  amount,
  note = "",
  dateInput = null,
  paymentMethod = "cash",
  user,
  profile,
}) {
  const { canManageShareholderCapital } = await import("./roles");
  if (!canManageShareholderCapital(profile?.role)) {
    throw new Error("Chỉ tài khoản quản trị được nạp quỹ từ vốn");
  }

  const pay =
    paymentMethod === "banking" ? "banking" : "cash";
  const {
    addCapitalExpense,
    markCapitalExpenseLinkedToFund,
  } = await import("./shareholderCapital");

  const businessDate = dateInput
    ? inputValueToDateKey(dateInput)
    : todayKey();
  const via = pay === "banking" ? "CK" : "TM";
  const noteText =
    String(note || "").trim() ||
    `Nạp quỹ từ vốn (${via}) ${businessDate}`;

  const capitalId = await addCapitalExpense({
    amount,
    note: noteText,
    dateKey: businessDate,
    expenseDate: dateInput
      ? timestampForBusinessDate(dateInput)
      : undefined,
    toShopFund: true,
    user,
    profile,
  });

  const fund = await recordFundIn({
    amount,
    note: noteText,
    dateInput,
    paymentMethod: pay,
    user,
    profile,
    capitalEntryId: capitalId,
    source: "capital_to_shop",
  });

  await markCapitalExpenseLinkedToFund(
    capitalId,
    fund.id,
    profile?.role
  );

  return { businessDate, note: noteText, capitalId, fundId: fund.id, paymentMethod: pay };
}
