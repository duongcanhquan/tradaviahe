'use client';

import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownCircle,
  ArrowUpCircle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  PackageMinus,
  Pencil,
  PieChart,
  Search,
  Trash2,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { format } from "date-fns";
import { vi } from "date-fns/locale";
import AppShell from "@/components/AppShell";
import DateRangeFilter from "@/components/DateRangeFilter";
import PeriodPresetBar from "@/components/PeriodPresetBar";
import ProtectedRoute from "@/components/ProtectedRoute";
import { Money, StatCard } from "@/components/StatusBadges";
import TillBreakdown from "@/components/TillBreakdown";
import { useToast } from "@/components/Toast";
import {
  BottomSheet,
  ChipRow,
  EmptyState,
  FieldLabel,
  FilterChip,
  SectionHeader,
} from "@/components/ui/MobileUI";
import { useAuth } from "@/context/AuthContext";
import { formatActorLabel } from "@/lib/audit";
import {
  formatRangeLabel,
  presetRange,
  rowBusinessMs,
} from "@/lib/dateRange";
import {
  deleteShopFundEntry,
  receiveVoidBlockedByStock,
  releaseInventoryReceiveMoney,
  voidInventoryReceive,
  expenseCategoryLabel,
  EXPENSE_CATEGORIES,
  MANUAL_EXPENSE_CATEGORIES,
  isFundIn,
  isShopExpense,
  isShopFundEditable,
  isShopFundEntry,
  matchesFundSearch,
  normalizeExpenseCategory,
  MANAGER_EXPENSE_WARN_AMOUNT,
  recordFundIn,
  recordFundInFromCapital,
  recordShopExpense,
  shopFundSourceLabel,
  summarizeShopFund,
  updateShopFundEntry,
} from "@/lib/expenses";
import {
  CASH_COUNT_WARN_DIFF,
  cashCountDiff,
  recordCashCount,
  subscribeCashCountsForDay,
  subscribeCashCountsInRange,
} from "@/lib/cashCount";
import { summarizeRowsForFundClose } from "@/lib/shopFundCloseMath";
import { firestoreErrorMessage } from "@/lib/firestoreErrors";
import {
  readAllTransactionsInRange,
  readTransactionsInRange,
  txLimitForRange,
} from "@/lib/liveCollection";
import { sumGoodsIncomeByMethod } from "@/lib/receipts";
import {
  applyTillBaseline,
  combineLifetimeWithMonth,
  emptyFundTotals,
  ensurePreviousMonthShopFundClose,
  isLifetimePreset,
  lifetimeFundLabel,
  previousMonthKey,
  readTillBaselineOffset,
  SHOP_FUND_SCAN_VERSION,
} from "@/lib/shopFundClose";
// combineLifetimeWithMonth also used as till-on-hand for chốt ca
import {
  cn,
  formatCurrency,
  todayInputValue,
  dateKeyToInputValue,
  todayKey,
} from "@/lib/utils";

const PAGE_SIZE = 10;

function txTimeMs(t) {
  return t?.timestamp?.toMillis?.() ?? 0;
}

function formatTxTime(t) {
  const ms = txTimeMs(t);
  if (!ms) return t?.businessDate || "—";
  try {
    return format(new Date(ms), "HH:mm · dd/MM/yyyy", { locale: vi });
  } catch {
    return t?.businessDate || "—";
  }
}

const NO_TILL_MARK = { baseline: null, offset: emptyFundTotals() };

function formatMarkDate(dateInput) {
  const [y, m, d] = String(dateInput).split("-");
  return `${d}/${m}/${y}`;
}

const FILTERS = [
  { id: "all", label: "Tất cả" },
  { id: "fund_in", label: "Nạp quỹ" },
  ...EXPENSE_CATEGORIES.map((c) => ({ id: c.value, label: c.label })),
];

function ExpensesContent() {
  const { showToast } = useToast();
  const {
    user,
    profile,
    role,
    canManageShop,
    canAdjustShopFund,
    canDeleteShopFundEntry,
    canManageShareholderCapital,
    canStocktake,
    canViewDividends,
  } = useAuth();
  const [windowRows, setWindowRows] = useState([]);
  const [ledgerTick, setLedgerTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState(() => todayInputValue());
  const [dateTo, setDateTo] = useState(() => todayInputValue());
  /** day | week | month | all | custom */
  const [presetId, setPresetId] = useState("day");
  /** Chốt lũy kế đến hết tháng trước — chỉ dùng khi preset = all */
  const [lifetimeClose, setLifetimeClose] = useState(null);
  const [closingFund, setClosingFund] = useState(false);
  const [closeProgress, setCloseProgress] = useState("");
  const [ledgerOn, setLedgerOn] = useState(false);
  const [cashCounted, setCashCounted] = useState("");
  const [cashNote, setCashNote] = useState("");
  const [savingCash, setSavingCash] = useState(false);
  const [cashCounts, setCashCounts] = useState([]);
  /** Két lũy kế đến hôm nay (chốt tháng trước + MTD) — dùng chốt ca */
  const [tillOnHand, setTillOnHand] = useState(null);
  const [tillMark, setTillMark] = useState(NO_TILL_MARK);
  const [tillOnHandError, setTillOnHandError] = useState(false);
  /** Ngày nghiệp vụ reactive — đổi sau nửa đêm không kẹt subscription cũ */
  const [businessDayKey, setBusinessDayKey] = useState(() => todayKey());
  const [txCapHit, setTxCapHit] = useState(false);
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState(null); // null | fund_in | expense

  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [dateInput, setDateInput] = useState(todayInputValue());
  const [category, setCategory] = useState(MANUAL_EXPENSE_CATEGORIES[0].value);
  const [payMethod, setPayMethod] = useState("cash");
  /** Nạp quỹ từ vốn cổ đông — trừ sổ vốn */
  const [fromCapital, setFromCapital] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [editing, setEditing] = useState(null);
  const [editAmount, setEditAmount] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editDate, setEditDate] = useState(todayInputValue());
  const [editCategory, setEditCategory] = useState(
    MANUAL_EXPENSE_CATEGORIES[0].value
  );
  const [editPay, setEditPay] = useState("cash");
  const [savingEdit, setSavingEdit] = useState(false);

  useEffect(() => {
    if (!ledgerOn) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);

    const load = async () => {
      const lifetime = isLifetimePreset(presetId);

      // “Từ đầu”: đọc HẾT tháng này (không cắt limit) để cộng với bản chốt cho đúng.
      const list = lifetime
        ? await readAllTransactionsInRange(dateFrom, dateTo)
        : await readTransactionsInRange(dateFrom, dateTo);
      if (cancelled) return;
      setWindowRows(list);

      if (lifetime) {
        try {
          if (!cancelled) {
            setClosingFund(true);
            setCloseProgress("Đang kiểm tra bản chốt quỹ trên hệ thống…");
          }
          const result = await ensurePreviousMonthShopFundClose(new Date(), {
            onProgress: ({ monthKey, phase, txCount }) => {
              if (cancelled) return;
              if (phase === "scanning") {
                setCloseProgress(`Đang đọc hết phiếu ${monthKey} để chốt…`);
              } else if (phase === "sealed") {
                setCloseProgress(
                  `Đã lưu chốt ${monthKey}${
                    txCount != null ? ` (${txCount} phiếu)` : ""
                  }`
                );
              }
            },
          });
          const mark = await readTillBaselineOffset();
          if (!cancelled) {
            setLifetimeClose(result.close);
            setTillMark(mark);
            setCloseProgress("");
            if (result.rebuilt) {
              showToast(
                `Đã tính đủ và khóa chốt quỹ đến hết ${previousMonthKey()} (${result.monthsBuilt} tháng) — lần sau không tính lại`,
                "success"
              );
            }
          }
        } catch (error) {
          console.error(error);
          if (!cancelled) {
            setLifetimeClose(null);
            setCloseProgress("");
            showToast(
              firestoreErrorMessage(
                error,
                "Không chốt được quỹ tháng trước — đang hiện tháng này"
              ),
              "error"
            );
          }
        } finally {
          if (!cancelled) setClosingFund(false);
        }
      } else if (!cancelled) {
        setClosingFund(false);
        setCloseProgress("");
        if (presetId === "day") {
          // Chốt ca cần két LŨY KẾ (= chốt hết tháng trước + cả tháng này).
          try {
            const result = await ensurePreviousMonthShopFundClose(new Date());
            const mFrom = `${String(dateFrom || dateTo).slice(0, 7)}-01`;
            const monthRows = await readAllTransactionsInRange(
              mFrom,
              dateTo || dateFrom
            );
            const mtd = summarizeRowsForFundClose(monthRows);
            const mark = await readTillBaselineOffset();
            const hand = applyTillBaseline(
              combineLifetimeWithMonth(result.close, mtd),
              mark.offset
            ).balance;
            if (!cancelled) {
              setLifetimeClose(result.close);
              setTillMark(mark);
              setTillOnHand(hand);
              setTillOnHandError(false);
            }
          } catch {
            if (!cancelled) {
              setLifetimeClose(null);
              setTillOnHand(null);
              setTillOnHandError(true);
            }
          }
        } else {
          setLifetimeClose(null);
          setTillOnHand(null);
          setTillOnHandError(false);
        }
      }

      if (cancelled) return;
      setLoading(false);
      if (!lifetime) {
        const startMs = new Date(`${dateFrom || dateTo}T00:00:00`).getTime();
        const endMs = new Date(`${dateTo || dateFrom}T23:59:59`).getTime();
        const capped = list.length >= txLimitForRange(startMs, endMs);
        setTxCapHit(capped);
        if (capped) {
          showToast(
            "Kỳ này nhiều phiếu hơn mức tải. Thu hẹp ngày để số liệu đủ.",
            "error"
          );
        }
      } else {
        setTxCapHit(false);
      }
    };

    load().catch((error) => {
      if (cancelled) return;
      console.error(error);
      showToast(firestoreErrorMessage(error, "Không tải được sổ quỹ"), "error");
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [ledgerOn, dateFrom, dateTo, presetId, showToast, ledgerTick]);

  const reloadLedger = () => setLedgerTick((n) => n + 1);

  useEffect(() => {
    const id = setInterval(() => {
      const now = todayKey();
      setBusinessDayKey((prev) => (prev !== now ? now : prev));
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!ledgerOn || !canManageShop) {
      setCashCounts([]);
      return undefined;
    }
    const onErr = (error) => {
      console.error(error);
      showToast(
        firestoreErrorMessage(error, "Không tải được phiếu đếm két"),
        "error"
      );
    };
    if (presetId === "day") {
      return subscribeCashCountsForDay(businessDayKey, setCashCounts, onErr);
    }
    if (presetId === "week" || presetId === "month") {
      return subscribeCashCountsInRange(
        dateFrom,
        dateTo,
        setCashCounts,
        onErr
      );
    }
    setCashCounts([]);
    return undefined;
  }, [
    ledgerOn,
    presetId,
    canManageShop,
    dateFrom,
    dateTo,
    businessDayKey,
    showToast,
  ]);

  const fundRows = useMemo(
    () =>
      windowRows
        .filter(isShopFundEntry)
        .sort((a, b) => rowBusinessMs(b) - rowBusinessMs(a)),
    [windowRows]
  );

  const incomeByMethod = useMemo(
    () => sumGoodsIncomeByMethod(windowRows),
    [windowRows]
  );

  const periodTotals = useMemo(
    () => summarizeShopFund(fundRows, incomeByMethod.cash),
    [fundRows, incomeByMethod]
  );

  const lifetimeMode = isLifetimePreset(presetId) && lifetimeClose;

  const summary = useMemo(() => {
    if (!lifetimeMode) return periodTotals;
    const combined = applyTillBaseline(
      combineLifetimeWithMonth(lifetimeClose, periodTotals),
      tillMark.offset
    );
    return {
      ...combined,
      byCategory: periodTotals.byCategory,
    };
  }, [lifetimeMode, lifetimeClose, periodTotals, tillMark]);

  const filtered = useMemo(() => {
    let list = fundRows;
    if (filter === "fund_in") list = list.filter(isFundIn);
    else if (filter !== "all") {
      list = list.filter(
        (r) =>
          isShopExpense(r) && normalizeExpenseCategory(r.category) === filter
      );
    }
    if (searchQuery.trim()) {
      list = list.filter((r) => matchesFundSearch(r, searchQuery));
    }
    return list;
  }, [fundRows, filter, searchQuery]);

  const periodSummary = useMemo(
    () => ({
      ...summary,
      net: summary.fundIn + summary.cashSales - summary.expense,
    }),
    [summary]
  );

  const categorySource = lifetimeMode ? periodTotals : summary;
  const rangeLabel = lifetimeMode
    ? "Từ đầu → nay"
    : formatRangeLabel(dateFrom, dateTo);
  const preset = presetId === "custom" ? "custom" : presetId;

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);

  const pageRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filtered.slice(start, start + PAGE_SIZE);
  }, [filtered, safePage]);

  useEffect(() => {
    setPage(1);
  }, [filter, dateFrom, dateTo, searchQuery]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const applyPreset = (id) => {
    const next = presetRange(id === "all" ? "all" : id);
    setPresetId(id);
    setDateFrom(next.from);
    setDateTo(next.to);
    setLedgerOn(true);
  };

  const clearDateFilter = () => applyPreset("day");

  const setCustomFrom = (value) => {
    setPresetId("custom");
    setDateFrom(value);
    setLedgerOn(true);
  };

  const setCustomTo = (value) => {
    setPresetId("custom");
    setDateTo(value);
    setLedgerOn(true);
  };

  const openEdit = (row) => {
    if (!isShopFundEditable(row)) {
      showToast(
        "Khoản gắn nhập hàng / vốn / chuyển quỹ — sửa ở màn tương ứng",
        "info"
      );
      return;
    }
    setEditing(row);
    setEditAmount(String(row.amount ?? ""));
    setEditNote(row.note || "");
    setEditDate(
      row.businessDate
        ? dateKeyToInputValue(row.businessDate)
        : todayInputValue()
    );
    setEditCategory(
      normalizeExpenseCategory(row.category) ||
        MANUAL_EXPENSE_CATEGORIES[0].value
    );
    setEditPay(row.paymentMethod === "banking" ? "banking" : "cash");
  };

  const closeEdit = () => {
    setEditing(null);
    setSavingEdit(false);
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editing?.id || !canAdjustShopFund) return;
    setSavingEdit(true);
    try {
      await updateShopFundEntry({
        id: editing.id,
        amount: editAmount,
        category: editCategory,
        note: editNote,
        dateInput: editDate,
        paymentMethod: editPay,
        user,
        profile,
      });
      showToast("Đã cập nhật khoản quỹ", "success");
      closeEdit();
      reloadLedger();
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Sửa thất bại", "error");
    } finally {
      setSavingEdit(false);
    }
  };

  const resetForm = () => {
    setAmount("");
    setNote("");
    setDateInput(todayInputValue());
    setCategory(MANUAL_EXPENSE_CATEGORIES[0].value);
    setPayMethod("cash");
    setFromCapital(true);
  };

  const closeForm = () => {
    setMode(null);
    resetForm();
  };

  const openMode = (next) => {
    resetForm();
    if (next === "expense" && !canAdjustShopFund) {
      setPayMethod("cash");
    }
    setMode(next);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (mode === "fund_in" && !canAdjustShopFund) {
      showToast("Chỉ Chủ đầu tư / Super Admin được nạp quỹ", "error");
      return;
    }
    if (mode !== "fund_in" && !canManageShop) {
      showToast("Không có quyền ghi quỹ", "error");
      return;
    }
    const value = Number(String(amount || "").replace(/\D/g, "")) || 0;
    if (
      mode === "expense" &&
      !canAdjustShopFund &&
      value >= MANAGER_EXPENSE_WARN_AMOUNT
    ) {
      const ok = window.confirm(
        `Chi ${formatCurrency(value)} từ két?\n\n` +
          `Số lớn — xác nhận đã ghi đúng nội dung và có chứng từ.`
      );
      if (!ok) return;
    }
    setSaving(true);
    try {
      if (mode === "fund_in") {
        if (canManageShareholderCapital && fromCapital) {
          await recordFundInFromCapital({
            amount,
            note,
            dateInput,
            paymentMethod: payMethod,
            user,
            profile,
          });
          showToast(
            payMethod === "banking"
              ? "Đã nạp quỹ (chuyển khoản) và trừ sổ vốn"
              : "Đã nạp quỹ (tiền mặt) và trừ sổ vốn",
            "success"
          );
        } else {
          await recordFundIn({
            amount,
            note,
            dateInput,
            paymentMethod: payMethod,
            user,
            profile,
          });
          showToast("Đã nạp quỹ cửa hàng", "success");
        }
      } else {
        await recordShopExpense({
          amount,
          category,
          note,
          dateInput,
          paymentMethod: canAdjustShopFund ? payMethod : "cash",
          user,
          profile,
        });
        showToast("Đã ghi chi từ két tiền mặt", "success");
      }
      closeForm();
      reloadLedger();
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Lưu thất bại", "error");
    } finally {
      setSaving(false);
    }
  };

  const cashExpected = tillOnHand != null ? tillOnHand : null;
  const cashReady = cashExpected != null;

  const handleCashCount = async (e) => {
    e.preventDefault();
    if (!canManageShop) {
      showToast("Quản lý mới được ghi đếm két", "error");
      return;
    }
    if (!cashReady) {
      showToast("Chưa lấy được két lũy kế — không thể chốt ca", "error");
      return;
    }
    setSavingCash(true);
    try {
      const result = await recordCashCount({
        expected: cashExpected,
        counted: cashCounted,
        note: cashNote,
        businessDate: businessDayKey,
        user,
        profile,
      });
      showToast(
        result.diff === 0
          ? "Đã chốt ca — khớp két sổ (lũy kế)"
          : `Đã chốt ca · lệch ${formatCurrency(result.diff)}`,
        result.diff === 0 ? "success" : "info"
      );
      setCashCounted("");
      setCashNote("");
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Không lưu được đếm két", "error");
    } finally {
      setSavingCash(false);
    }
  };

  const handleDelete = async (row) => {
    if (!canDeleteShopFundEntry || !row?.id) return;
    const isReceive =
      row.source === "inventory_receive" ||
      (String(row.category || "").trim().toLowerCase() === "nhập hàng" &&
        row.source !== "inventory_backfill");
    if (isReceive) {
      const ok = window.confirm(
        `Hủy phiếu nhập ${formatCurrency(row.amount)}?\n` +
          `${row.note || "Nhập hàng"}\n` +
          `Người ghi: ${formatActorLabel(row)}\n\n` +
          `Tồn trừ lại, tiền trả về quỹ cửa hàng, giá vốn tính lại.`
      );
      if (!ok) return;
      setDeletingId(row.id);
      try {
        await voidInventoryReceive({
          id: row.id,
          fundSource: "shop",
          role,
        });
        showToast("Đã hủy phiếu nhập. Tồn, quỹ và giá vốn đã đảo.", "success");
        reloadLedger();
      } catch (error) {
        console.error(error);
        if (receiveVoidBlockedByStock(error)) {
          const force = window.confirm(
            `${error.message}\n\n` +
              `Vẫn xóa phiếu ${formatCurrency(row.amount)}? Tiền trả về quỹ, giá vốn về trước phiếu,\n` +
              `tồn trừ phần còn lại (tối đa số đã nhập, không âm).`
          );
          if (force) {
            try {
              const released = await releaseInventoryReceiveMoney({
                id: row.id,
                fundSource: "shop",
                role,
              });
              showToast(
                released?.removeQty > 0
                  ? `Đã xóa phiếu · tồn −${released.removeQty} · tiền về quỹ.`
                  : "Đã xóa phiếu, tiền về quỹ. Tồn đã hết từ trước.",
                "success"
              );
              reloadLedger();
              return;
            } catch (releaseError) {
              console.error(releaseError);
              showToast(
                releaseError?.message || "Không xóa được dòng tiền",
                "error"
              );
              return;
            }
          }
        }
        showToast(error?.message || "Không hủy được phiếu nhập", "error");
      } finally {
        setDeletingId(null);
      }
      return;
    }
    const label = isFundIn(row) ? "nạp quỹ" : "khoản chi";
    const linked =
      row.capitalEntryId ||
      row.transferGroupId ||
      row.source === "capital_to_shop" ||
      String(row.source || "").startsWith("transfer_");
    const ok = window.confirm(
      `Xóa ${label} · ${formatCurrency(row.amount)}?\n` +
        (linked
          ? "Khoản này gắn vốn / chuyển quỹ — sẽ xóa cả cặp liên quan để sổ khớp.\n"
          : "Tiền sẽ về lại quỹ ngay.\n") +
        "Chỉ xóa khi ghi nhầm."
    );
    if (!ok) return;
    setDeletingId(row.id);
    try {
      const result = await deleteShopFundEntry(row.id, role);
      if (result?.cascaded === "capital") {
        showToast("Đã xóa nạp quỹ + chi tiêu vốn liên quan", "success");
      } else if (result?.cascaded === "transfer_group") {
        showToast(
          `Đã xóa cặp chuyển quỹ (${result.deletedTx || 0} giao dịch)`,
          "success"
        );
      } else {
        showToast("Đã xóa — quỹ đã cập nhật", "success");
      }
      reloadLedger();
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Xóa thất bại", "error");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <AppShell title="Quỹ cửa hàng" subtitle="Két tiền mặt">
      <div className="space-y-4">
        <p className="text-sm leading-snug text-slate-600">
          Két = thu bán tiền mặt + vốn chủ đầu tư chuyển vào quỹ − nhập hàng
          và chi tiêu từ quỹ. Bán hàng chuyển khoản không vào két (vào vốn).
        </p>
        {canStocktake ? (
          <Link
            href="/manager/stock-out"
            className="flex min-h-14 items-center gap-3 rounded-2xl bg-rose-50 px-4 py-3 ring-1 ring-rose-200 active:scale-[0.99]"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-600 text-white">
              <PackageMinus className="h-5 w-5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-base font-bold text-rose-800">
                Khai báo hao hụt
              </span>
              <span className="block text-xs leading-snug text-rose-700/80">
                Nhân viên sử dụng · ngoại giao · hủy/hỏng/hết hạn
              </span>
            </span>
            <ChevronRight className="h-5 w-5 shrink-0 text-rose-400" aria-hidden />
          </Link>
        ) : null}
        {canViewDividends ? (
          <Link
            href={
              ledgerOn && dateFrom && dateTo
                ? `/dashboard/report?from=${dateFrom}&to=${dateTo}&back=quy`
                : "/dashboard/report?back=quy"
            }
            className="flex min-h-14 items-center gap-3 rounded-2xl bg-emerald-700 px-4 py-3 text-white shadow-soft-md active:scale-[0.99]"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15">
              <PieChart className="h-5 w-5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-base font-bold">Báo cáo lãi</span>
              <span className="block text-xs leading-snug text-white/80">
                Chọn ngày · bán, chi quỹ, chi vốn, hao hụt, lãi
              </span>
            </span>
            <ChevronRight className="h-5 w-5 shrink-0 text-white/70" aria-hidden />
          </Link>
        ) : null}
        {!ledgerOn ? (
          <section className="card-panel space-y-3">
            <button
              type="button"
              onClick={() => applyPreset("day")}
              className="touch-btn h-14 w-full bg-brand-700 text-base font-bold text-white"
            >
              Kiểm tra hôm nay
            </button>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => applyPreset("week")}
                className="touch-btn h-12 min-w-0 whitespace-nowrap bg-white !px-1 text-sm font-bold text-slate-700 ring-1 ring-slate-200"
              >
                Tuần này
              </button>
              <button
                type="button"
                onClick={() => applyPreset("month")}
                className="touch-btn h-12 min-w-0 whitespace-nowrap bg-white !px-1 text-sm font-bold text-slate-700 ring-1 ring-slate-200"
              >
                Tháng này
              </button>
              <button
                type="button"
                onClick={() => applyPreset("all")}
                className="touch-btn h-12 min-w-0 whitespace-nowrap bg-violet-50 !px-1 text-sm font-bold text-violet-950 ring-1 ring-violet-200"
              >
                Từ đầu
              </button>
            </div>
            <p className="text-xs leading-snug text-slate-500">
              “Từ đầu”: lần đầu hệ thống đọc hết lịch sử rồi lưu bản chốt trên
              server; lần sau chỉ lấy bản chốt + tháng này.
            </p>
          </section>
        ) : (
          <>
            <PeriodPresetBar
              active={
                preset === "day" ||
                preset === "week" ||
                preset === "month" ||
                preset === "all"
                  ? preset
                  : ""
              }
              onChange={applyPreset}
            />

            {loading || closingFund ? (
              <div className="card-panel flex min-h-24 flex-col items-center justify-center gap-2 px-4 py-5">
                <Loader2 className="h-6 w-6 animate-spin text-brand-700" />
                <p className="text-center text-xs font-semibold text-slate-600">
                  {closeProgress ||
                    (closingFund
                      ? "Đang chốt quỹ từ đầu (chỉ lần đầu)…"
                      : "Đang tải sổ quỹ…")}
                </p>
              </div>
            ) : (
              <>
                <StatCard
                  label={`Két tiền mặt · ${rangeLabel}`}
                  value={summary.balance}
                  tone={summary.balance >= 0 ? "brand" : "danger"}
                />
                {txCapHit ? (
                  <p className="rounded-2xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800 ring-1 ring-rose-100">
                    Kỳ này nhiều phiếu hơn mức tải — tổng có thể thiếu. Thu hẹp
                    ngày để số liệu đủ.
                  </p>
                ) : null}

                <TillBreakdown
                  totals={summary}
                  scopeLabel={
                    lifetimeMode
                      ? tillMark.baseline
                        ? `từ ${formatMarkDate(tillMark.baseline.date)}`
                        : "toàn kỳ"
                      : ""
                  }
                  bankingSales={incomeByMethod.banking}
                  bankingSalesLabel={lifetimeMode ? "tháng này" : ""}
                  balanceLabel={
                    lifetimeMode ? "Két còn lại" : "Két tăng / giảm trong kỳ"
                  }
                />
                <p className="text-xs leading-snug text-slate-500">
                  {lifetimeMode
                    ? tillMark.baseline
                      ? `Két tính từ mốc ${formatMarkDate(tillMark.baseline.date)} (két lúc đó ${formatCurrency(tillMark.baseline.amount)}) — phiếu trước mốc không cộng vào két. Sổ bên dưới chỉ liệt kê tháng này.`
                      : `${lifetimeFundLabel()}. Bản chốt đã khóa trên hệ thống — lần sau không tính lại. Sổ bên dưới chỉ liệt kê tháng này.`
                    : "Két = thu bán tiền mặt + đã nạp két (gồm vốn chuyển khoản) − đã chi (nhập hàng + chi tiêu). Bán hàng chuyển khoản không vào két."}
                </p>
                {lifetimeMode && lifetimeClose && !tillMark.baseline ? (
                  <p className="text-xs leading-snug text-violet-800">
                    {(() => {
                      const prev = previousMonthKey();
                      return `Chốt hết ${prev.slice(5)}/${prev.slice(0, 4)}: `;
                    })()}
                    <Money amount={lifetimeClose.balance} />
                    {" · Tháng này: "}
                    <Money amount={periodTotals.balance} />
                    {lifetimeClose.sealed &&
                    Number(lifetimeClose.scanVersion) >= SHOP_FUND_SCAN_VERSION
                      ? " · Đã khóa đủ"
                      : ""}
                  </p>
                ) : null}

                {canManageShop &&
                (presetId === "day" ||
                  presetId === "week" ||
                  presetId === "month") ? (
                  <section className="card-panel space-y-3 border border-amber-200/80 bg-amber-50/40">
                    <SectionHeader
                      title={
                        presetId === "day"
                          ? "Chốt ca · đếm tiền mặt"
                          : "Lịch sử đếm két"
                      }
                      hint={
                        presetId === "day"
                          ? "So với két lũy kế · không đổi sổ"
                          : rangeLabel
                      }
                    />
                    {presetId === "day" ? (
                    <>
                    <p className="text-sm text-slate-600">
                      Két sổ lũy kế (đến hôm nay):{" "}
                      <span className="money font-bold text-brand-800">
                        {cashReady ? (
                          <Money amount={cashExpected} />
                        ) : (
                          "—"
                        )}
                      </span>
                      <span
                        className={cn(
                          "mt-1 block text-xs",
                          tillOnHandError ? "font-semibold text-rose-700" : "text-slate-500"
                        )}
                      >
                        Biến động hôm nay: <Money amount={summary.balance} />
                        {tillOnHandError
                          ? " · Không lấy được két lũy kế — thử tải lại"
                          : tillOnHand == null
                            ? " · đang lấy bản chốt tháng trước…"
                            : ""}
                      </span>
                    </p>
                    <form onSubmit={handleCashCount} className="space-y-3">
                      <label className="block">
                        <FieldLabel>Đếm được trong két</FieldLabel>
                        <input
                          type="number"
                          inputMode="numeric"
                          min="0"
                          className="field-input money"
                          value={cashCounted}
                          onChange={(e) => setCashCounted(e.target.value)}
                          placeholder="Nhập số tiền mặt thực tế"
                          required
                          disabled={!cashReady}
                        />
                      </label>
                      {cashReady && cashCounted !== "" ? (
                        <p
                          className={cn(
                            "text-sm font-bold",
                            cashCountDiff(cashExpected, cashCounted) === 0
                              ? "text-emerald-700"
                              : "text-rose-700"
                          )}
                        >
                          Lệch:{" "}
                          <Money
                            amount={cashCountDiff(cashExpected, cashCounted)}
                          />
                          {Math.abs(
                            cashCountDiff(cashExpected, cashCounted)
                          ) >= CASH_COUNT_WARN_DIFF
                            ? " · cần ghi lý do"
                            : ""}
                        </p>
                      ) : null}
                      <label className="block">
                        <FieldLabel
                          optional={
                            !cashReady ||
                            Math.abs(
                              cashCountDiff(
                                cashExpected,
                                cashCounted || cashExpected
                              )
                            ) < CASH_COUNT_WARN_DIFF
                          }
                        >
                          Ghi chú
                          {cashReady &&
                          Math.abs(
                            cashCountDiff(
                              cashExpected,
                              cashCounted || cashExpected
                            )
                          ) >= CASH_COUNT_WARN_DIFF
                            ? " (bắt buộc khi lệch lớn)"
                            : ""}
                        </FieldLabel>
                        <input
                          className="field-input"
                          value={cashNote}
                          onChange={(e) => setCashNote(e.target.value)}
                          placeholder="VD: Ca tối · thiếu vì…"
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={
                          savingCash || cashCounted === "" || !cashReady
                        }
                        className="touch-btn h-12 w-full gap-2 bg-amber-700 text-sm font-bold text-white disabled:opacity-50"
                      >
                        {savingCash ? (
                          <Loader2 className="h-5 w-5 animate-spin" />
                        ) : (
                          <Wallet className="h-5 w-5" aria-hidden />
                        )}
                        {savingCash ? "Đang lưu…" : "Lưu đếm két / chốt ca"}
                      </button>
                    </form>
                    </>
                    ) : null}
                    {cashCounts.length ? (
                      <div
                        className={cn(
                          "space-y-2",
                          presetId === "day" &&
                            "border-t border-amber-200/80 pt-3"
                        )}
                      >
                        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                          {presetId === "day"
                            ? "Đã đếm hôm nay"
                            : "Phiếu đếm trong kỳ"}
                        </p>
                        {cashCounts.slice(0, 8).map((row) => (
                          <p
                            key={row.id}
                            className="text-sm font-semibold text-slate-700"
                          >
                            {row.dateKey || row.businessDate || ""}
                            {" · đếm "}
                            <Money amount={row.counted} />
                            {" · sổ "}
                            <Money amount={row.expected} />
                            {" · lệch "}
                            <span
                              className={
                                Number(row.diff) === 0
                                  ? "text-emerald-700"
                                  : "text-rose-700"
                              }
                            >
                              <Money amount={row.diff} />
                            </span>
                            {row.note ? (
                              <span className="font-medium text-slate-500">
                                {" · "}
                                {row.note}
                              </span>
                            ) : null}
                          </p>
                        ))}
                      </div>
                    ) : presetId !== "day" ? (
                      <p className="text-sm text-slate-500">
                        Chưa có phiếu đếm két trong kỳ này.
                      </p>
                    ) : null}
                  </section>
                ) : null}
              </>
            )}
          </>
        )}

        {canManageShop || canAdjustShopFund ? (
          <section
            className={`grid gap-2 ${
              canAdjustShopFund ? "grid-cols-2" : "grid-cols-1"
            }`}
          >
            {canAdjustShopFund ? (
              <button
                type="button"
                onClick={() => openMode("fund_in")}
                className="touch-btn h-14 gap-2 bg-emerald-600 text-sm font-bold text-white"
              >
                <ArrowDownCircle className="h-5 w-5" aria-hidden />
                Nạp quỹ
              </button>
            ) : null}
            {canManageShop ? (
              <button
                type="button"
                onClick={() => openMode("expense")}
                className="touch-btn h-14 gap-2 bg-rose-600 text-sm font-bold text-white"
              >
                <ArrowUpCircle className="h-5 w-5" aria-hidden />
                Chi tiêu
              </button>
            ) : null}
          </section>
        ) : null}

        {ledgerOn ? (
        <>
        <section>
          <SectionHeader
            title={`Theo hạng mục · ${rangeLabel}`}
          />
          <div className="grid grid-cols-2 gap-2">
            {EXPENSE_CATEGORIES.map((c) => {
              const value = categorySource.byCategory[c.value] || 0;
              return (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => setFilter(c.value)}
                  className={cn(
                    "card-panel !p-3 text-left transition active:scale-[0.98]",
                    filter === c.value && "ring-2 ring-brand-500"
                  )}
                >
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {c.label}
                  </p>
                  <p className="money mt-1 text-base font-bold text-slate-900">
                    <Money amount={value} />
                  </p>
                </button>
              );
            })}
          </div>
        </section>

        <section className="space-y-3">
          <SectionHeader
            title="Sổ quỹ"
            hint={
              filtered.length > PAGE_SIZE
                ? `${filtered.length} dòng · trang ${safePage}/${totalPages}`
                : `${filtered.length} dòng`
            }
          />

          <label className="relative block">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400"
              aria-hidden
            />
            <input
              className="field-input !h-12 pl-11"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm ghi chú, hạng mục, số tiền, người…"
              inputMode="search"
              enterKeyHint="search"
            />
          </label>

          <DateRangeFilter
            dense
            dateFrom={dateFrom}
            dateTo={dateTo}
            onFromChange={setCustomFrom}
            onToChange={setCustomTo}
            onClear={clearDateFilter}
            summary={
              <div className="space-y-1.5">
                  <p className="text-sm font-semibold text-slate-500">
                    Tổng kết kỳ · {rangeLabel}
                  </p>
                  <div className="grid grid-cols-2 gap-1.5 text-sm">
                    <p>
                      Thu TM:{" "}
                      <span className="font-bold text-emerald-700">
                        <Money amount={periodSummary.cashSales} />
                      </span>
                    </p>
                    <p>
                      Thu CK:{" "}
                      <span className="font-bold text-sky-700">
                        <Money amount={incomeByMethod.banking} />
                      </span>
                    </p>
                    <p>
                      Vốn CĐT vào:{" "}
                      <span className="font-bold text-emerald-700">
                        <Money amount={periodSummary.capitalIn} />
                      </span>
                    </p>
                    <p>
                      Chi ra từ két:{" "}
                      <span className="font-bold text-rose-700">
                        <Money amount={periodSummary.expense} />
                      </span>
                    </p>
                    {periodSummary.fundIn - periodSummary.capitalIn !== 0 ? (
                      <p>
                        Nạp khác:{" "}
                        <span className="font-bold text-emerald-700">
                          <Money
                            amount={periodSummary.fundIn - periodSummary.capitalIn}
                          />
                        </span>
                      </p>
                    ) : null}
                    <p>
                      Nhập hàng:{" "}
                      <span className="font-bold text-rose-700">
                        <Money amount={periodSummary.inventory} />
                      </span>
                    </p>
                    <p>
                      Biến động:{" "}
                      <span
                        className={cn(
                          "font-bold",
                          periodSummary.net >= 0
                            ? "text-emerald-700"
                            : "text-rose-700"
                        )}
                      >
                        <Money amount={periodSummary.net} />
                      </span>
                    </p>
                  </div>
                </div>
            }
          />

          <ChipRow>
            {FILTERS.map((f) => (
              <FilterChip
                key={f.id}
                active={filter === f.id}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </FilterChip>
            ))}
          </ChipRow>

          {loading ? (
            <div className="card-panel flex h-20 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-brand-700" />
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={Wallet}
              title="Chưa có dòng nào"
              description="Thử đổi bộ lọc hoặc ghi nạp quỹ / chi tiêu."
              action={
                canManageShop || canAdjustShopFund ? (
                  <div
                    className={`grid gap-2 ${
                      canAdjustShopFund && canManageShop
                        ? "grid-cols-2"
                        : "grid-cols-1"
                    }`}
                  >
                    {canAdjustShopFund ? (
                      <button
                        type="button"
                        onClick={() => openMode("fund_in")}
                        className="touch-btn h-11 bg-emerald-600 text-sm font-bold text-white"
                      >
                        Nạp quỹ
                      </button>
                    ) : null}
                    {canManageShop ? (
                      <button
                        type="button"
                        onClick={() => openMode("expense")}
                        className="touch-btn h-11 bg-rose-600 text-sm font-bold text-white"
                      >
                        Chi tiêu
                      </button>
                    ) : null}
                  </div>
                ) : null
              }
            />
          ) : (
            <>
              <ul className="space-y-2">
                {pageRows.map((row) => {
                  const fund = isFundIn(row);
                  return (
                    <li key={row.id} className="card-panel !py-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <p
                            className={cn(
                              "money text-xl font-bold leading-none",
                              fund ? "text-emerald-700" : "text-rose-700"
                            )}
                          >
                            {fund ? "+" : "−"}
                            <Money amount={row.amount} />
                          </p>
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            <span
                              className={cn(
                                "rounded-lg px-2 py-0.5 text-xs font-bold",
                                fund
                                  ? "bg-emerald-50 text-emerald-800"
                                  : "bg-rose-50 text-rose-800"
                              )}
                            >
                              {fund
                                ? "Nạp quỹ"
                                : expenseCategoryLabel(row.category)}
                            </span>
                            {fund && row.paymentMethod === "banking" ? (
                              <span className="text-xs font-semibold text-slate-400">
                                CK
                              </span>
                            ) : null}
                          </div>
                          {row.note ? (
                            <p className="mt-1 truncate text-sm text-slate-600">
                              {row.note}
                            </p>
                          ) : null}
                          <p className="mt-1 text-xs font-bold text-brand-800">
                            {shopFundSourceLabel(row)}
                            {" · "}
                            {row.paymentMethod === "banking"
                              ? "Chuyển khoản"
                              : "Tiền mặt"}
                          </p>
                          <p className="mt-1 text-sm text-slate-500">
                            {formatTxTime(row)}
                            {" · "}
                            {formatActorLabel(row)}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col gap-2">
                          {canAdjustShopFund && isShopFundEditable(row) ? (
                            <button
                              type="button"
                              aria-label="Sửa"
                              onClick={() => openEdit(row)}
                              className="touch-btn h-11 w-11 rounded-2xl bg-brand-50 p-0 text-brand-800 ring-1 ring-brand-100"
                            >
                              <Pencil className="h-4 w-4" aria-hidden />
                            </button>
                          ) : null}
                          {canDeleteShopFundEntry ? (
                          <button
                            type="button"
                            aria-label="Xóa"
                            disabled={deletingId === row.id}
                            onClick={() => handleDelete(row)}
                            className="touch-btn h-11 w-11 shrink-0 rounded-2xl bg-slate-50 p-0 text-slate-500 ring-1 ring-slate-200 disabled:opacity-40"
                          >
                            {deletingId === row.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Trash2 className="h-4 w-4" aria-hidden />
                            )}
                          </button>
                        ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>

              {totalPages > 1 ? (
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="touch-btn h-11 flex-1 gap-1 bg-white text-sm font-semibold text-slate-700 ring-1 ring-slate-200 disabled:opacity-35"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden />
                    Trước
                  </button>
                  <p className="shrink-0 text-sm font-semibold text-slate-500">
                    {safePage} / {totalPages}
                  </p>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="touch-btn h-11 flex-1 gap-1 bg-white text-sm font-semibold text-slate-700 ring-1 ring-slate-200 disabled:opacity-35"
                  >
                    Sau
                    <ChevronRight className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              ) : null}
            </>
          )}
        </section>
        </>
        ) : null}
      </div>

      <BottomSheet
        open={
          Boolean(mode) &&
          (mode === "fund_in" ? canAdjustShopFund : canManageShop)
        }
        onClose={closeForm}
        title={mode === "fund_in" ? "Nạp tiền quỹ" : "Chi từ két tiền mặt"}
        subtitle={
          mode === "fund_in"
            ? "Không tính doanh thu bán hàng"
            : "Trừ két · bắt buộc ghi rõ chi gì"
        }
        labelledBy="expenses-form-sheet"
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={closeForm}
              className="touch-btn h-12 flex-1 border border-slate-200 bg-white text-slate-700"
            >
              Hủy
            </button>
            <button
              type="submit"
              form="expenses-fund-form"
              disabled={saving}
              className={cn(
                "touch-btn h-12 flex-[1.4] text-white disabled:opacity-50",
                mode === "fund_in" ? "bg-emerald-700" : "bg-rose-700"
              )}
            >
              {saving ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : mode === "fund_in" ? (
                "Lưu nạp quỹ"
              ) : (
                "Lưu chi tiêu"
              )}
            </button>
          </div>
        }
      >
        <form
          id="expenses-fund-form"
          onSubmit={handleSave}
          className="space-y-4"
        >
          <label className="block">
            <FieldLabel>Ngày</FieldLabel>
            <input
              type="date"
              className="field-input"
              value={dateInput}
              onChange={(e) => setDateInput(e.target.value)}
              max={todayInputValue()}
              required
            />
          </label>

          {mode === "expense" ? (
            <>
              <label className="block">
                <FieldLabel>Hạng mục</FieldLabel>
                <select
                  className="field-input"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  required
                >
                  {MANUAL_EXPENSE_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-sm text-slate-500">
                  Nhập hàng ghi ở màn Nhập hàng. Quản lý chỉ chi tiền mặt từ két.
                </p>
              </label>
              {canAdjustShopFund ? (
                <label className="block">
                  <FieldLabel>Hình thức</FieldLabel>
                  <select
                    className="field-input"
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value)}
                  >
                    <option value="cash">Tiền mặt (két)</option>
                    <option value="banking">Chuyển khoản</option>
                  </select>
                </label>
              ) : (
                <p className="rounded-2xl bg-rose-50 px-3 py-3 text-sm font-semibold text-rose-900 ring-1 ring-rose-100">
                  Chi từ két tiền mặt · trừ đúng số tiền dưới đây.
                </p>
              )}
            </>
          ) : (
            <>
              <label className="block">
                <FieldLabel>Hình thức</FieldLabel>
                <select
                  className="field-input"
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value)}
                >
                  <option value="cash">Tiền mặt</option>
                  <option value="banking">Chuyển khoản</option>
                </select>
              </label>
              {canManageShareholderCapital ? (
                <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-4 py-3">
                  <input
                    type="checkbox"
                    className="mt-1 h-5 w-5 accent-emerald-700"
                    checked={fromCapital}
                    onChange={(e) => setFromCapital(e.target.checked)}
                  />
                  <span>
                    <span className="block text-sm font-bold text-emerald-900">
                      Tiền từ sổ vốn cổ đông
                    </span>
                    <span className="mt-0.5 block text-sm text-emerald-800/80">
                      Nạp quỹ đồng thời trừ sổ vốn.
                    </span>
                  </span>
                </label>
              ) : null}
            </>
          )}

          <label className="block">
            <FieldLabel>Số tiền (VNĐ)</FieldLabel>
            <input
              type="number"
              inputMode="numeric"
              min="1"
              className="field-input money"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="30000000"
              required
            />
            {amount ? (
              <p
                className={cn(
                  "mt-1.5 text-sm font-medium",
                  mode === "fund_in" ? "text-emerald-700" : "text-rose-700"
                )}
              >
                = <Money amount={amount} />
              </p>
            ) : null}
          </label>

          <label className="block">
            <FieldLabel optional={mode === "fund_in"}>
              {mode === "expense" ? "Chi gì (bắt buộc)" : "Ghi chú"}
            </FieldLabel>
            <input
              type="text"
              className="field-input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              required={mode === "expense"}
              minLength={mode === "expense" ? 8 : undefined}
              placeholder={
                mode === "fund_in"
                  ? "VD: Nạp 30tr quỹ vận hành tháng 7"
                  : "VD: mua đá · trả điện tháng 3 · sửa bếp"
              }
            />
            {mode === "expense" ? (
              <p className="mt-1.5 text-sm text-slate-500">
                Viết rõ nội dung để đối chiếu sau (ít nhất 8 ký tự).
                {!canAdjustShopFund
                  ? ` Chi ≥ ${formatCurrency(MANAGER_EXPENSE_WARN_AMOUNT)} hỏi xác nhận và cần ghi chú ≥ 20 ký tự (có chứng từ).`
                  : ""}
              </p>
            ) : null}
          </label>
        </form>
      </BottomSheet>

      <BottomSheet
        open={canAdjustShopFund && Boolean(editing)}
        onClose={closeEdit}
        title={isFundIn(editing) ? "Sửa nạp quỹ" : "Sửa khoản chi"}
        subtitle={editing ? shopFundSourceLabel(editing) : null}
        labelledBy="expenses-edit-sheet"
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={closeEdit}
              className="touch-btn h-12 flex-1 border border-slate-200 bg-white text-slate-700"
            >
              Hủy
            </button>
            <button
              type="submit"
              form="expenses-edit-form"
              disabled={savingEdit}
              className="btn-primary h-12 flex-[1.4] disabled:opacity-50"
            >
              {savingEdit ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                "Lưu thay đổi"
              )}
            </button>
          </div>
        }
      >
        <form
          id="expenses-edit-form"
          onSubmit={handleSaveEdit}
          className="space-y-4"
        >
          <label className="block">
            <FieldLabel>Ngày</FieldLabel>
            <input
              type="date"
              className="field-input"
              value={editDate}
              onChange={(e) => setEditDate(e.target.value)}
              required
            />
          </label>
          {editing && isShopExpense(editing) ? (
            <label className="block">
              <FieldLabel>Hạng mục</FieldLabel>
              <select
                className="field-input"
                value={editCategory}
                onChange={(e) => setEditCategory(e.target.value)}
                required
              >
                {MANUAL_EXPENSE_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="block">
            <FieldLabel>Hình thức</FieldLabel>
            <select
              className="field-input"
              value={editPay}
              onChange={(e) => setEditPay(e.target.value)}
            >
              <option value="cash">Tiền mặt</option>
              <option value="banking">Chuyển khoản</option>
            </select>
          </label>
          <label className="block">
            <FieldLabel>Số tiền</FieldLabel>
            <input
              type="number"
              inputMode="numeric"
              min="1"
              className="field-input money"
              value={editAmount}
              onChange={(e) => setEditAmount(e.target.value)}
              required
            />
            {editAmount ? (
              <p className="mt-1.5 text-sm font-medium text-brand-700">
                = <Money amount={editAmount} />
              </p>
            ) : null}
          </label>
          <label className="block">
            <FieldLabel optional={isFundIn(editing)}>
              {isFundIn(editing) ? "Ghi chú" : "Chi gì (bắt buộc)"}
            </FieldLabel>
            <input
              type="text"
              className="field-input"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              required={!isFundIn(editing)}
              minLength={isFundIn(editing) ? undefined : 8}
              placeholder={
                isFundIn(editing)
                  ? "Mô tả khoản nạp"
                  : "VD: mua đá · trả điện tháng 3"
              }
            />
          </label>
        </form>
      </BottomSheet>
    </AppShell>
  );
}

export default function ExpensesPage() {
  return (
    <ProtectedRoute allowRoles={["manager", "investor"]}>
      <ExpensesContent />
    </ProtectedRoute>
  );
}
