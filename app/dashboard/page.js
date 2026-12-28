'use client';

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Landmark,
  PieChart,
  Receipt,
  Trash2,
} from "lucide-react";
import AppShell from "@/components/AppShell";
import BankingByDateForm from "@/components/BankingByDateForm";
import DateRangeFilter from "@/components/DateRangeFilter";
import ProtectedRoute from "@/components/ProtectedRoute";
import { Money, StatCard } from "@/components/StatusBadges";
import { EmptyState, SectionHeader } from "@/components/ui/MobileUI";
import { useAuth } from "@/context/AuthContext";
import { useToast } from "@/components/Toast";
import { formatActorLabel } from "@/lib/audit";
import {
  formatRangeLabel,
  hasDateRange,
  parseRangeBound,
  presetRange,
} from "@/lib/dateRange";
import { dropDoisoatTx, loadDoisoatToday, peekDoisoatToday } from "@/lib/dayLedger";
import { firestoreErrorMessage } from "@/lib/firestoreErrors";
import {
  readTransactionsInRange,
  txLimitForRange,
} from "@/lib/liveCollection";
import { deleteSaleTransaction } from "@/lib/sales";
import { summarizeShopPnl } from "@/lib/pnl";
import {
  profitAfterLosses,
  stocktakeLossValue,
  summarizeStockOuts,
} from "@/lib/stockOut";
import {
  readStockOutsInRange,
  readStocktakesInRange,
} from "@/lib/stockOutWrite";
import {
  productsByIdMap,
  refreshProducts,
  subscribeProducts,
} from "@/lib/products";
import { isGoodsIncome, sumGoodsIncomeByMethod } from "@/lib/receipts";
import { isShopOperatingExpense } from "@/lib/expenses";
import { shopTillBalance } from "@/lib/shopFundCloseMath";
import { roleLabel } from "@/lib/roles";
import { formatCurrency } from "@/lib/utils";

const PERIOD_BUTTONS = [
  {
    id: "day",
    label: "Hôm nay",
    idle: "bg-emerald-50 text-emerald-900 ring-emerald-200",
    on: "bg-emerald-600 text-white ring-emerald-700",
  },
  {
    id: "week",
    label: "Tuần",
    idle: "bg-sky-50 text-sky-900 ring-sky-200",
    on: "bg-sky-600 text-white ring-sky-700",
  },
  {
    id: "month",
    label: "Tháng",
    idle: "bg-amber-50 text-amber-950 ring-amber-200",
    on: "bg-amber-500 text-white ring-amber-600",
  },
  {
    id: "custom",
    label: "Theo ngày",
    idle: "bg-violet-50 text-violet-900 ring-violet-200",
    on: "bg-violet-600 text-white ring-violet-700",
  },
];

const RECENT_PAGE_SIZE = 10;

function txTimeMs(t) {
  return t?.timestamp?.toMillis?.() ?? 0;
}

function filterTxInRange(rows, from, to) {
  return rows.filter((t) => {
    const ms = txTimeMs(t);
    return ms >= from && ms <= to;
  });
}

function DashboardContent() {
  const { showToast } = useToast();
  const {
    role,
    canViewInvestmentCapital,
    canViewDividends,
    canDeleteSales,
  } = useAuth();
  const [allTx, setAllTx] = useState([]);
  const [lossRows, setLossRows] = useState({ stockOuts: [], stocktakes: [] });
  const [products, setProducts] = useState([]);
  const [loadingTx, setLoadingTx] = useState(false);
  const [period, setPeriod] = useState("day");
  const [dateMode, setDateMode] = useState(false);
  const [reportAsked, setReportAsked] = useState(true);
  const [showLines, setShowLines] = useState(false);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [recentPage, setRecentPage] = useState(1);
  const [deletingId, setDeletingId] = useState(null);
  const warnedTxCap = useRef(false);

  const handleDeleteSale = async (row) => {
    if (!canDeleteSales || !row?.id) return;
    const label = row.note || "khoản thu";
    const ok = window.confirm(
      `Xóa "${label}" · ${formatCurrency(row.amount)}?\nChỉ xóa khi ghi nhầm.`
    );
    if (!ok) return;
    setDeletingId(row.id);
    try {
      await deleteSaleTransaction(row.id, role);
      dropDoisoatTx(row.id);
      setAllTx((list) => list.filter((item) => item.id !== row.id));
      showToast("Đã xóa khoản thu", "success");
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Xóa thất bại", "error");
    } finally {
      setDeletingId(null);
    }
  };

  useEffect(() => {
    // Cần cả NL + món (kể cả món ngưng bán) để bù giá vốn cho bill cũ thiếu snapshot.
    const unsubProducts = subscribeProducts(
      (list) => setProducts(list),
      (error) => {
        console.error(error);
        showToast(firestoreErrorMessage(error, "Không tải được giá vốn"), "error");
      }
    );
    refreshProducts().catch((error) => {
      console.error(error);
    });
    return () => unsubProducts();
  }, [showToast]);

  const ranges = useMemo(() => {
    const pack = (preset, shortLabel) => {
      const { from, to } = presetRange(preset);
      return {
        from: parseRangeBound(from, false),
        to: parseRangeBound(to, true),
        label: formatRangeLabel(from, to),
        shortLabel,
      };
    };
    return {
      day: pack("day", ""),
      week: pack("week", "Tổng kết tuần"),
      month: pack("month", "Tổng kết tháng"),
    };
  }, []);

  const customRangeActive = hasDateRange(dateFrom, dateTo);

  const selectedRange = useMemo(() => {
    if (customRangeActive) {
      const fromMs = parseRangeBound(dateFrom, false);
      const toMs = parseRangeBound(dateTo, true);
      const preset = ranges[period] || ranges.day;
      return {
        from: fromMs ?? preset.from,
        to: toMs ?? preset.to,
        label: formatRangeLabel(dateFrom, dateTo),
        shortLabel: "Theo khoảng ngày",
      };
    }
    return ranges[period] || ranges.day;
  }, [customRangeActive, dateFrom, dateTo, ranges, period]);

  useEffect(() => {
    const todayOnly = !dateMode && period === "day";
    if (dateMode && !customRangeActive) {
      setLoadingTx(false);
      return undefined;
    }
    if (!todayOnly && !reportAsked && !customRangeActive) {
      setLoadingTx(false);
      return undefined;
    }
    let cancelled = false;
    warnedTxCap.current = false;
    if (todayOnly) {
      const cached = peekDoisoatToday();
      if (cached.length) {
        setAllTx(cached);
        setLoadingTx(false);
      } else {
        setLoadingTx(true);
      }
    } else {
      setLoadingTx(true);
    }
    const bounds = customRangeActive
      ? { from: dateFrom, to: dateTo || dateFrom }
      : presetRange(period);
    const job = todayOnly
      ? loadDoisoatToday()
      : readTransactionsInRange(bounds.from, bounds.to);
    Promise.all([
      readStockOutsInRange(bounds.from, bounds.to),
      readStocktakesInRange(bounds.from, bounds.to),
    ])
      .then(([stockOuts, stocktakes]) => {
        if (!cancelled) setLossRows({ stockOuts, stocktakes });
      })
      .catch((error) => {
        console.error(error);
        if (!cancelled) setLossRows({ stockOuts: [], stocktakes: [] });
      });
    job
      .then((rows) => {
        if (cancelled) return;
        setAllTx(rows);
        setLoadingTx(false);
        const cap = txLimitForRange(
          parseRangeBound(bounds.from, false),
          parseRangeBound(bounds.to, true)
        );
        if (!todayOnly && rows.length >= cap && !warnedTxCap.current) {
          warnedTxCap.current = true;
          showToast(
            "Kỳ này nhiều phiếu hơn mức tải. Thu hẹp ngày để số liệu đủ.",
            "error"
          );
        }
      })
      .catch((error) => {
        if (cancelled) return;
        console.error(error);
        showToast(
          firestoreErrorMessage(error, "Không tải được giao dịch"),
          "error"
        );
        setLoadingTx(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    reportAsked,
    dateMode,
    period,
    customRangeActive,
    dateFrom,
    dateTo,
    showToast,
  ]);

  const selectedGoods = useMemo(
    () =>
      sumGoodsIncomeByMethod(
        filterTxInRange(allTx, selectedRange.from, selectedRange.to)
      ),
    [allTx, selectedRange]
  );

  const periodTx = useMemo(
    () => filterTxInRange(allTx, selectedRange.from, selectedRange.to),
    [allTx, selectedRange]
  );

  const productsById = useMemo(() => productsByIdMap(products), [products]);

  const periodPnl = useMemo(
    () => summarizeShopPnl(periodTx, productsById),
    [periodTx, productsById]
  );

  const periodLosses = useMemo(() => {
    const stockOut = summarizeStockOuts(lossRows.stockOuts);
    const stocktakeLoss = stocktakeLossValue(lossRows.stocktakes);
    return {
      stockOutTotal: stockOut.total,
      staffPaid: stockOut.paidTotal,
      stocktakeLoss,
      profit: profitAfterLosses(periodPnl.grossMargin, {
        stockOutTotal: stockOut.total,
        stocktakeLoss,
      }),
    };
  }, [lossRows, periodPnl.grossMargin]);

  const periodTotals = useMemo(() => {
    const goods = sumGoodsIncomeByMethod(periodTx);
    const expense = periodTx
      .filter(isShopOperatingExpense)
      .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
    const fundIn = periodTx
      .filter((t) => t.type === "fund_in" && t.businessLine !== "construction")
      .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
    return {
      cash: goods.cash,
      banking: goods.banking,
      income: goods.total,
      expense,
      fundIn,
      /** Két kỳ = nạp + thu TM − chi (không gồm thu CK) */
      till: shopTillBalance({
        fundIn,
        cashSales: goods.cash,
        expense,
      }),
      profit: goods.total - expense,
    };
  }, [periodTx]);

  const recentIncome = useMemo(() => {
    // Phiếu vừa ghi chưa có timestamp server → coi là mới nhất.
    const sortMs = (t) => txTimeMs(t) || Number.MAX_SAFE_INTEGER;
    return periodTx
      .filter(isGoodsIncome)
      .sort((a, b) => sortMs(b) - sortMs(a));
  }, [periodTx]);

  const recentTotalPages = Math.max(
    1,
    Math.ceil(recentIncome.length / RECENT_PAGE_SIZE)
  );
  const recentSafePage = Math.min(recentPage, recentTotalPages);
  const recentPageRows = useMemo(() => {
    const start = (recentSafePage - 1) * RECENT_PAGE_SIZE;
    return recentIncome.slice(start, start + RECENT_PAGE_SIZE);
  }, [recentIncome, recentSafePage]);

  useEffect(() => {
    setRecentPage(1);
  }, [period, dateFrom, dateTo]);

  useEffect(() => {
    if (recentPage > recentTotalPages) setRecentPage(recentTotalPages);
  }, [recentPage, recentTotalPages]);

  return (
    <AppShell
      title="Đối soát"
      subtitle="Doanh thu bán · riêng với két và lãi gộp"
    >
      <section className="glass-panel mb-4 p-3">
        <div className="grid grid-cols-4 gap-2">
          {PERIOD_BUTTONS.map((item) => {
            const active =
              item.id === "custom" ? dateMode : !dateMode && period === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setShowLines(false);
                  if (item.id === "custom") {
                    setDateMode(true);
                    return;
                  }
                  setDateMode(false);
                  setDateFrom("");
                  setDateTo("");
                  setPeriod(item.id);
                  setReportAsked(true);
                }}
                className={`touch-btn h-12 w-full min-w-0 whitespace-nowrap rounded-2xl !px-1 text-sm font-bold leading-tight ring-1 ${
                  active ? item.on : item.idle
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        {dateMode ? (
          <div className="mt-3 rounded-2xl bg-violet-50 p-2 ring-1 ring-violet-100">
            <DateRangeFilter
              dense
              dateFrom={dateFrom}
              dateTo={dateTo}
              onFromChange={(value) => {
                setDateFrom(value);
                setShowLines(false);
              }}
              onToChange={(value) => {
                setDateTo(value);
                setShowLines(false);
              }}
              onClear={() => {
                setDateMode(false);
                setDateFrom("");
                setDateTo("");
                setPeriod("day");
              }}
            />
          </div>
        ) : null}
      </section>


      <div className="mb-4 grid grid-cols-3 gap-2">
        {canViewInvestmentCapital ? (
          <Link
            href="/dashboard/capital"
            className="touch-btn h-12 min-w-0 gap-1.5 whitespace-nowrap border border-white/70 bg-white/45 !px-1 text-sm font-bold text-brand-900 shadow-[inset_0_1px_0_rgb(255_255_255_/_0.85)] backdrop-blur-md"
          >
            <Landmark className="h-4 w-4 shrink-0" aria-hidden />
            Vốn
          </Link>
        ) : null}
        <Link
          href="/dashboard/monthly"
          className="touch-btn h-12 min-w-0 gap-1.5 whitespace-nowrap border border-amber-200/80 bg-amber-100/55 !px-1 text-sm font-bold text-amber-950 shadow-[inset_0_1px_0_rgb(255_255_255_/_0.8)] backdrop-blur-md"
        >
          <CalendarDays className="h-4 w-4 shrink-0" aria-hidden />
          {canViewDividends ? "Cổ tức" : "Theo tháng"}
        </Link>
        <Link
          href="/manager/sales"
          className="touch-btn h-12 min-w-0 gap-1.5 whitespace-nowrap border border-white/70 bg-slate-900/75 !px-1 text-sm font-bold text-white shadow-[inset_0_1px_0_rgb(255_255_255_/_0.18)] backdrop-blur-md"
        >
          <Receipt className="h-4 w-4 shrink-0" aria-hidden />
          Sổ bán
        </Link>
      </div>

      {canViewDividends ? (
        <Link
          href="/dashboard/report"
          className="mb-4 flex min-h-16 items-center gap-3 rounded-2xl bg-emerald-700 px-4 py-3 text-white shadow-soft-md active:scale-[0.99]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15">
            <PieChart className="h-5 w-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-base font-bold">Báo cáo lãi</span>
            <span className="block text-xs leading-snug text-white/80">
              Tổng bán · tiền mặt · CK · chi quỹ · chi vốn · lãi thực
            </span>
          </span>
          <ChevronRight className="h-5 w-5 shrink-0 text-white/70" aria-hidden />
        </Link>
      ) : null}

      <section className="glass-panel mb-4 space-y-3 p-3">
        <div className="relative overflow-hidden rounded-[1.25rem] bg-gradient-to-br from-emerald-500/90 to-teal-700/90 px-5 py-6 text-white shadow-[inset_0_1px_0_rgb(255_255_255_/_0.28),0_16px_40px_rgb(6_78_59_/_0.18)] ring-1 ring-white/25 backdrop-blur-md">
          {selectedRange.shortLabel ? (
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-white/80">
              {selectedRange.shortLabel}
            </p>
          ) : null}
          <p className="text-sm font-medium capitalize text-white/90">
            {selectedRange.label}
          </p>
          <p className="money mt-3 text-4xl font-bold leading-none tracking-tight">
            <Money amount={loadingTx ? 0 : selectedGoods.total} />
          </p>
          <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-2xl bg-white/15 px-3 py-3">
              <p className="text-white/75">Tiền mặt</p>
              <p className="money mt-0.5 text-base font-bold">
                <Money amount={loadingTx ? 0 : selectedGoods.cash} />
              </p>
            </div>
            <div className="rounded-2xl bg-white/15 px-3 py-3">
              <p className="text-white/75">Chuyển khoản</p>
              <p className="money mt-0.5 text-base font-bold">
                <Money amount={loadingTx ? 0 : selectedGoods.banking} />
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="glass-panel mb-4 space-y-3 border-sky-200/70 p-3">
        <SectionHeader
          title="Két cửa hàng"
          hint={selectedRange.shortLabel || "Theo kỳ đã chọn"}
        />

        <div className="grid grid-cols-2 gap-2">
          <StatCard
            label="Chi quỹ"
            value={loadingTx ? 0 : periodTotals.expense}
            tone="danger"
          />
          <StatCard
            label="Tiền két"
            value={loadingTx ? 0 : periodTotals.till}
            tone="brand"
          />
        </div>
        <p className="text-xs leading-snug text-slate-600">
          Két = nạp quỹ + thu tiền mặt − chi. Thu CK (ô trên) vào vốn, không vào
          két.
          {periodTotals.fundIn > 0 ? (
            <>
              {" "}
              Nạp quỹ kỳ này:{" "}
              <span className="font-semibold text-emerald-700">
                <Money amount={periodTotals.fundIn} />
              </span>
              .
            </>
          ) : null}
        </p>
      </section>

      <section className="glass-panel mb-4 space-y-3 border-amber-200/70 p-3">
        <SectionHeader
          title="Lãi theo giá lúc bán"
          hint={
            selectedRange.shortLabel
              ? `${selectedRange.shortLabel} · giá bán và giá vốn đã lưu trên từng bill`
              : "Giá bán và giá vốn đã lưu trên từng bill"
          }
        />
        <div className="grid grid-cols-2 gap-2">
          <StatCard
            label="Giá vốn (COGS)"
            value={loadingTx ? 0 : periodPnl.cogs}
            tone="danger"
          />
          <StatCard
            label="Lãi gộp"
            value={loadingTx ? 0 : periodPnl.grossMargin}
            tone="success"
          />
        </div>
        <div className="card-panel space-y-1.5 text-sm">
          <div className="flex justify-between gap-2">
            <Link
              href="/manager/stock-out"
              className="font-semibold text-brand-800 underline-offset-2 hover:underline"
            >
              Hao hụt (ngoại giao, hủy/hỏng/hết hạn)
            </Link>
            <span className="money font-bold text-rose-700">
              − <Money amount={loadingTx ? 0 : periodLosses.stockOutTotal} />
            </span>
          </div>
          {!loadingTx && periodLosses.staffPaid > 0 ? (
            <div className="flex justify-between gap-2">
              <span className="text-slate-600">
                Nhân viên sử dụng · đã thu giá gốc
              </span>
              <span className="money font-bold text-emerald-700">
                <Money amount={periodLosses.staffPaid} />
              </span>
            </div>
          ) : null}
          <div className="flex justify-between gap-2">
            <span className="text-slate-600">Thiếu khi kiểm kho</span>
            <span
              className={`money font-bold ${
                periodLosses.stocktakeLoss < 0 ? "text-emerald-700" : "text-rose-700"
              }`}
            >
              {periodLosses.stocktakeLoss < 0 ? "+ " : "− "}
              <Money
                amount={loadingTx ? 0 : Math.abs(periodLosses.stocktakeLoss)}
              />
            </span>
          </div>
          <div className="flex justify-between gap-2 border-t border-slate-100 pt-1.5">
            <span className="font-bold text-slate-900">Lãi sau hao hụt</span>
            <span
              className={`money font-bold ${
                periodLosses.profit < 0 ? "text-rose-700" : "text-emerald-700"
              }`}
            >
              <Money amount={loadingTx ? 0 : periodLosses.profit} />
            </span>
          </div>
        </div>
        {!loadingTx && periodPnl.revenue > 0 && periodPnl.cogs === 0 ? (
          <p className="alert-soft text-xs">
            Giá vốn = 0 — kiểm tra cost món (Món · công thức).
          </p>
        ) : null}
        {!loadingTx && periodPnl.cogsEstimated ? (
          <p className="rounded-2xl bg-slate-50 px-3 py-2.5 text-xs text-slate-600 ring-1 ring-slate-100">
            Một phần bill cũ thiếu giá lúc bán nên tạm lấy giá trên sổ.
          </p>
        ) : null}
      </section>

      <section className="glass-panel mb-4 space-y-3 p-3">
        <SectionHeader
          title="Thu gần đây"
          hint={
            recentIncome.length
              ? `${recentIncome.length} giao dịch${
                  recentIncome.length > RECENT_PAGE_SIZE
                    ? ` · ${recentSafePage}/${recentTotalPages}`
                    : ""
                }`
              : selectedRange.shortLabel
          }
          action={
            <Link
              href="/manager/sales"
              className="min-h-11 inline-flex items-center text-sm font-bold text-brand-800"
            >
              Sổ →
            </Link>
          }
        />
        {dateMode && !customRangeActive ? (
          <p className="text-sm text-slate-500">
            Chọn từ ngày và đến ngày để xem kỳ đó.
          </p>
        ) : !showLines ? (
          <button
            type="button"
            onClick={() => setShowLines(true)}
            className="touch-btn h-12 w-full rounded-2xl bg-slate-900 text-sm font-bold text-white"
          >
            Hiện danh sách phiếu
          </button>
        ) : loadingTx ? (
          <div className="card-panel h-20 animate-pulse bg-white/80" />
        ) : recentIncome.length === 0 ? (
          <EmptyState
            icon={Receipt}
            title="Chưa có khoản thu"
            description="Ghi thu tiền mặt hoặc chuyển khoản để thấy ở đây."
            action={
              <Link
                href="/manager/pos"
                className="touch-btn h-12 w-full bg-emerald-600 text-white"
              >
                Vào thu tiền
              </Link>
            }
          />
        ) : (
          <>
            {recentPageRows.map((row) => {
              const ms = row.timestamp?.toMillis?.() ?? 0;
              const timeLabel = ms
                ? new Date(ms).toLocaleString("vi-VN", {
                    day: "2-digit",
                    month: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "—";
              const isCk = row.paymentMethod === "banking";
              const dayLabel = row.businessDate || null;
              return (
                <article key={row.id} className="card-panel !py-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-base font-bold text-slate-900">
                        {row.note || row.category || "Thu"}
                      </p>
                      <p className="mt-0.5 text-sm text-slate-500">
                        {dayLabel ? `Ngày ${dayLabel} · ` : ""}
                        {timeLabel}
                      </p>
                      <p className="mt-1 text-xs font-semibold text-slate-700">
                        <span className="font-bold text-brand-800">
                          {formatActorLabel(row)}
                        </span>
                        {row.createdByRole
                          ? ` · ${roleLabel(row.createdByRole)}`
                          : ""}
                        {" · "}
                        <span
                          className={
                            isCk ? "text-brand-700" : "text-emerald-700"
                          }
                        >
                          {isCk ? "Chuyển khoản" : "Tiền mặt"}
                        </span>
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <p className="money text-lg font-bold text-emerald-700">
                        <Money amount={row.amount} />
                      </p>
                      {canDeleteSales ? (
                        <button
                          type="button"
                          disabled={deletingId === row.id}
                          onClick={() => handleDeleteSale(row)}
                          className="touch-btn h-11 min-w-[4.5rem] gap-1.5 rounded-2xl bg-rose-50 px-3 text-sm font-bold text-rose-700 ring-1 ring-rose-100 disabled:opacity-50"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden />
                          {deletingId === row.id ? "…" : "Xóa"}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}

            {recentTotalPages > 1 ? (
              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={recentSafePage <= 1}
                  onClick={() => setRecentPage((p) => Math.max(1, p - 1))}
                  className="touch-btn h-12 flex-1 gap-1 bg-white text-sm font-semibold text-slate-700 ring-1 ring-slate-200 disabled:opacity-35"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                  Trước
                </button>
                <p className="shrink-0 text-xs font-semibold text-slate-500">
                  {recentSafePage} / {recentTotalPages}
                </p>
                <button
                  type="button"
                  disabled={recentSafePage >= recentTotalPages}
                  onClick={() =>
                    setRecentPage((p) => Math.min(recentTotalPages, p + 1))
                  }
                  className="touch-btn h-12 flex-1 gap-1 bg-white text-sm font-semibold text-slate-700 ring-1 ring-slate-200 disabled:opacity-35"
                >
                  Sau
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>

    </AppShell>
  );
}

export default function DashboardPage() {
  return (
    <ProtectedRoute allowRoles={["manager", "investor", "superadmin"]}>
      <DashboardContent />
    </ProtectedRoute>
  );
}
