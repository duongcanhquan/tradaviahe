/**
 * Pure helpers cho chốt quỹ theo tháng (không Firebase).
 */
import {
  endOfMonth,
  format,
  isValid,
  parseISO,
  startOfDay,
  startOfMonth,
} from "date-fns";
import { normalizeExpenseCategory } from "./expenseCategories.js";

export function monthKeyFromDate(date = new Date()) {
  return format(date, "yyyy-MM");
}

function monthInputBoundsLocal(year, monthIndex, now = new Date()) {
  const from = startOfMonth(new Date(year, monthIndex, 1));
  let to = endOfMonth(from);
  const today = startOfDay(now);
  if (to.getTime() > today.getTime()) to = today;
  return {
    from: format(from, "yyyy-MM-dd"),
    to: format(to, "yyyy-MM-dd"),
  };
}

/** Tháng lịch trước (YYYY-MM), dùng làm mốc chốt cho “Từ đầu”. */
export function previousMonthKey(now = new Date()) {
  const d = startOfMonth(now);
  d.setMonth(d.getMonth() - 1);
  return format(d, "yyyy-MM");
}

export function nextMonthKey(monthKey) {
  const d = parseISO(`${String(monthKey).slice(0, 7)}-01`);
  if (!isValid(d)) throw new Error("Tháng chốt không hợp lệ");
  d.setMonth(d.getMonth() + 1);
  return format(d, "yyyy-MM");
}

export function monthBoundsForKey(monthKey, now = new Date()) {
  const d = parseISO(`${String(monthKey).slice(0, 7)}-01`);
  if (!isValid(d)) throw new Error("Tháng chốt không hợp lệ");
  const monthStart = startOfMonth(now);
  if (d.getTime() < monthStart.getTime()) {
    return {
      from: format(startOfMonth(d), "yyyy-MM-dd"),
      to: format(endOfMonth(d), "yyyy-MM-dd"),
    };
  }
  return monthInputBoundsLocal(d.getFullYear(), d.getMonth(), now);
}

/**
 * Két quán (chuẩn của chủ):
 *   thu bán tiền mặt + nạp quỹ (vốn CĐT chuyển vào, TM hoặc CK) − chi quỹ
 *   (nhập hàng + chi tiêu, TM hoặc CK).
 * Chỉ thu bán chuyển khoản là không vào két (vào sổ vốn).
 */
export function shopTillBalance({ fundIn = 0, cashSales = 0, expense = 0 } = {}) {
  return (
    (Number(fundIn) || 0) + (Number(cashSales) || 0) - (Number(expense) || 0)
  );
}

/** Ghi chú chi tiêu bắt buộc — đủ rõ để đối chiếu sau. */
export function normalizeExpenseNote(note) {
  return String(note || "")
    .trim()
    .replace(/\s+/g, " ");
}

/** Chi lớn (đ) — quản lý cần xác nhận thêm trên UI + ghi chú dài hơn. */
export const MANAGER_EXPENSE_WARN_AMOUNT = 500000;

export function assertExpenseNote(note) {
  const text = normalizeExpenseNote(note);
  if (text.length < 8) {
    throw new Error(
      "Ghi rõ nội dung chi (ít nhất 8 ký tự), ví dụ: mua đá · trả điện tháng 3"
    );
  }
  return text;
}

/** Quản lý chi ≥ ngưỡng: bắt buộc ghi chú dài (≥ 20 ký tự). Chủ ĐT / SA bỏ qua. */
export function assertManagerLargeExpenseNote({
  role,
  amount,
  note,
  investorPlus = false,
} = {}) {
  if (investorPlus) return normalizeExpenseNote(note);
  const value = Math.round(Number(amount) || 0);
  const text = normalizeExpenseNote(note);
  if (value >= MANAGER_EXPENSE_WARN_AMOUNT && text.length < 20) {
    throw new Error(
      `Chi ≥ ${MANAGER_EXPENSE_WARN_AMOUNT.toLocaleString("vi-VN")}đ — ghi chú chi tiết hơn (≥ 20 ký tự, có chứng từ)`
    );
  }
  return text;
}

/**
 * capitalIn = phần vốn CĐT chuyển vào trong fundIn;
 * inventory = phần nhập hàng trong expense (còn lại là chi tiêu);
 * opening = số két tại mốc két (chủ đặt, VD 14/12 = 0đ).
 */
export function emptyFundTotals() {
  return {
    opening: 0,
    fundIn: 0,
    capitalIn: 0,
    cashSales: 0,
    expense: 0,
    inventory: 0,
    balance: 0,
  };
}

const TOTAL_KEYS = [
  "opening",
  "fundIn",
  "capitalIn",
  "cashSales",
  "expense",
  "inventory",
];

function combineFundTotals(a = {}, b = {}, sign = 1) {
  const out = {};
  for (const key of TOTAL_KEYS) {
    out[key] = (Number(a[key]) || 0) + sign * (Number(b[key]) || 0);
  }
  return normalizeFundTotals(out);
}

export function addFundTotals(a = {}, b = {}) {
  return combineFundTotals(a, b, 1);
}

export function subtractFundTotals(a = {}, b = {}) {
  return combineFundTotals(a, b, -1);
}

/**
 * Mốc két: tại đầu ngày baseline.date két thật = baseline.amount.
 * rawBefore = tổng phiếu từ đầu sổ đến hết ngày trước mốc.
 * Trừ đi phần này khỏi tổng lũy kế thì chỉ còn phiếu từ mốc + số két ở mốc.
 */
export function tillBaselineOffset(rawBefore, baseline) {
  if (!baseline) return emptyFundTotals();
  const raw = normalizeFundTotals(rawBefore);
  return normalizeFundTotals({
    ...raw,
    opening: raw.opening - (Number(baseline.amount) || 0),
  });
}

export function applyTillBaseline(totals, offset) {
  return subtractFundTotals(totals, offset || emptyFundTotals());
}

/** { date: "YYYY-MM-DD", amount } hợp lệ hoặc null. */
export function normalizeTillBaseline(raw) {
  const date = String(raw?.date || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return { date, amount: Math.round(Number(raw?.amount) || 0) };
}

const CAPITAL_FUND_IN_SOURCES = new Set([
  "capital_to_shop",
  "transfer_capital_to_shop",
]);

/** Phiếu nạp quỹ là tiền vốn chủ đầu tư chuyển vào. */
export function isCapitalFundInRow(row) {
  if (!isFundInRow(row) || row.businessLine === "construction") return false;
  if (row.capitalEntryId) return true;
  return CAPITAL_FUND_IN_SOURCES.has(String(row.source || ""));
}

/** Phiếu chi quỹ là tiền nhập hàng. */
export function isInventoryExpenseRow(row) {
  if (!isShopExpenseRow(row)) return false;
  const source = String(row.source || "");
  if (source === "inventory_receive" || source === "inventory_backfill") {
    return true;
  }
  return normalizeExpenseCategory(row.category) === "nhập hàng";
}

function isFundInRow(row) {
  return row?.type === "fund_in";
}

function isShopExpenseRow(row) {
  if (!row || row.type !== "expense") return false;
  if (row.businessLine === "construction") return false;
  return true;
}

function isShopFundEntryRow(row) {
  if (!row) return false;
  if (row.businessLine === "construction") return false;
  return isFundInRow(row) || isShopExpenseRow(row);
}

function isGoodsIncomeRow(tx) {
  if (!tx || tx.type !== "income") return false;
  if (tx.businessLine === "construction") return false;
  const cat = String(tx.category || "")
    .trim()
    .toLowerCase();
  if (cat === "bán hàng" || cat === "ban hang" || cat === "pos") return true;
  if (cat === "dịch vụ xây dựng" || cat === "dich vu xay dung") return false;
  const source = String(tx.source || "").toLowerCase();
  if (source === "construction_service") return false;
  if (source === "pos" || source === "banking_by_date") return true;
  return false;
}

/**
 * Tổng két từ danh sách phiếu thô: thu bán TM + mọi khoản nạp quỹ − mọi khoản
 * chi quỹ. Nạp vốn bằng CK vẫn vào quỹ quán; chỉ thu bán CK là đứng ngoài.
 */
export function summarizeRowsForFundClose(rows = []) {
  let fundIn = 0;
  let capitalIn = 0;
  let expense = 0;
  let inventory = 0;
  let cashSales = 0;
  for (const t of Array.isArray(rows) ? rows : []) {
    if (isGoodsIncomeRow(t) && t.paymentMethod !== "banking") {
      cashSales += Number(t.amount) || 0;
    }
    if (!isShopFundEntryRow(t)) continue;
    const amount = Number(t.amount) || 0;
    if (isFundInRow(t)) {
      fundIn += amount;
      if (isCapitalFundInRow(t)) capitalIn += amount;
    } else if (isShopExpenseRow(t)) {
      expense += amount;
      if (isInventoryExpenseRow(t)) inventory += amount;
    }
  }
  return normalizeFundTotals({
    fundIn,
    capitalIn,
    cashSales,
    expense,
    inventory,
  });
}

export function combineLifetimeWithMonth(closeTotals, monthTotals) {
  return addFundTotals(
    closeTotals || emptyFundTotals(),
    monthTotals || emptyFundTotals()
  );
}

export function lifetimeFundLabel(now = new Date()) {
  const prev = previousMonthKey(now);
  const [y, m] = prev.split("-");
  return `Chốt đến hết ${m}/${y} + tháng này`;
}

export function isLifetimePreset(preset) {
  return preset === "all" || preset === "lifetime";
}

export function canCloseMonthKey(monthKey, now = new Date()) {
  const current = monthKeyFromDate(now);
  return String(monthKey).slice(0, 7) < current;
}

export function todayMonthKey(now = new Date()) {
  return monthKeyFromDate(now);
}

/**
 * Tháng YYYY-MM của phiếu quỹ / nhập hàng.
 * Ưu tiên businessDate (dd/MM/yyyy) hoặc dateKey (yyyy-MM-dd), rồi timestamp.
 */
export function monthKeyFromFundRow(row) {
  const business = String(row?.businessDate || "").trim();
  const dmy = business.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}`;
  if (/^\d{4}-\d{2}/.test(business)) return business.slice(0, 7);

  const dateKey = String(row?.dateKey || "").trim();
  if (/^\d{4}-\d{2}/.test(dateKey)) return dateKey.slice(0, 7);
  const dateDmy = dateKey.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dateDmy) return `${dateDmy[3]}-${dateDmy[2]}`;

  const ms =
    row?.timestamp?.toMillis?.() ??
    row?.createdAt?.toMillis?.() ??
    (typeof row?.timestamp === "number" ? row.timestamp : 0);
  if (ms) return format(new Date(ms), "yyyy-MM");
  return null;
}

/** Bản chốt đáng tin — phải sealed + đủ phiên bản quét đầy đủ. */
/**
 * 3 = tính lại chốt sau khi hủy phiếu nhập tháng cũ (bản 2 giữ số đã xóa).
 * 4 = nạp vốn / chi quỹ bằng CK cũng tính vào két (bản 3 bỏ sót);
 *     lưu thêm capitalIn (vốn CĐT chuyển vào) và inventory (nhập hàng).
 */
export const SHOP_FUND_SCAN_VERSION = 4;

export function isTrustedShopFundClose(row) {
  if (!row || row.sealed !== true) return false;
  if (!/^\d{4}-\d{2}$/.test(String(row.monthKey || ""))) return false;
  const ver = Number(row.scanVersion) || 0;
  return ver >= SHOP_FUND_SCAN_VERSION;
}

/** Đảm bảo balance = fundIn + cashSales − expense (tránh lệch khi cộng tay). */
export function normalizeFundTotals(totals = {}) {
  const fundIn = Math.round(Number(totals.fundIn) || 0);
  const cashSales = Math.round(Number(totals.cashSales) || 0);
  const expense = Math.round(Number(totals.expense) || 0);
  const opening = Math.round(Number(totals.opening) || 0);
  return {
    opening,
    fundIn,
    capitalIn: Math.round(Number(totals.capitalIn) || 0),
    cashSales,
    expense,
    inventory: Math.round(Number(totals.inventory) || 0),
    balance: opening + shopTillBalance({ fundIn, cashSales, expense }),
  };
}
