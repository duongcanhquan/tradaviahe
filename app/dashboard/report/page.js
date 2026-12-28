'use client';

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Loader2, RefreshCw } from "lucide-react";
import AppShell from "@/components/AppShell";
import DateRangeFilter from "@/components/DateRangeFilter";
import ProtectedRoute from "@/components/ProtectedRoute";
import { Money } from "@/components/StatusBadges";
import { useToast } from "@/components/Toast";
import { useAuth } from "@/context/AuthContext";
import { activePreset, formatRangeLabel, presetRange } from "@/lib/dateRange";
import {
  CORE_OPEX_CATEGORIES,
  EXPENSE_CATEGORIES,
} from "@/lib/expenseCategories";
import { firestoreErrorMessage } from "@/lib/firestoreErrors";
import { readAllTransactionsInRange } from "@/lib/liveCollection";
import { buildPeriodReport } from "@/lib/periodReport";
import {
  productsByIdMap,
  refreshProductsIfStale,
  subscribeProducts,
} from "@/lib/products";
import { readCapitalEntriesInRange } from "@/lib/shareholderCapital";
import { readShopTillBefore } from "@/lib/shopFundClose";
import { STOCK_OUT_REASONS } from "@/lib/stockOut";
import {
  readStockOutsInRange,
  readStocktakesInRange,
} from "@/lib/stockOutWrite";
import { cn, formatCurrency } from "@/lib/utils";

const PRESETS = [
  { id: "day", label: "Hôm nay" },
  { id: "week", label: "Tuần này" },
  { id: "month", label: "Tháng này" },
];

function Line({ label, amount, sign = "", tone = "default", strong = false, hint }) {
  const color =
    tone === "in"
      ? "text-emerald-700"
      : tone === "out"
        ? "text-rose-700"
        : "text-slate-900";
  return (
    <div
      className={cn(
        "flex items-start justify-between gap-3 py-2",
        strong && "border-t border-slate-200 pt-3"
      )}
    >
      <div className="min-w-0">
        <p
          className={cn(
            "text-sm leading-snug",
            strong ? "font-bold text-slate-900" : "text-slate-600"
          )}
        >
          {label}
        </p>
        {hint ? (
          <p className="mt-0.5 text-xs leading-snug text-slate-400">{hint}</p>
        ) : null}
      </div>
      <p
        className={cn(
          "money shrink-0 whitespace-nowrap text-right",
          strong ? "text-lg font-bold" : "text-base font-bold",
          color
        )}
      >
        {sign}
        <Money amount={Math.abs(Number(amount) || 0)} />
      </p>
    </div>
  );
}

function Section({ title, hint, children }) {
  return (
    <section className="card-panel !px-4 !py-3">
      <h2 className="section-title">{title}</h2>
      {hint ? <p className="hint-line mt-0.5">{hint}</p> : null}
      <div className="mt-1 divide-y divide-slate-100">{children}</div>
    </section>
  );
}

const DATE_INPUT = /^\d{4}-\d{2}-\d{2}$/;

function initialRange(searchParams) {
  const from = searchParams.get("from") || "";
  const to = searchParams.get("to") || "";
  if (DATE_INPUT.test(from) && DATE_INPUT.test(to) && from <= to) {
    return { from, to };
  }
  return presetRange("month");
}

function ReportContent() {
  const { showToast } = useToast();
  const { canViewInvestmentCapital } = useAuth();
  const searchParams = useSearchParams();
  const fromFund = searchParams.get("back") === "quy";
  const [initial] = useState(() => initialRange(searchParams));
  const [dateFrom, setDateFrom] = useState(initial.from);
  const [dateTo, setDateTo] = useState(initial.to);
  const [loading, setLoading] = useState(true);
  const [capitalError, setCapitalError] = useState(false);
  const [tick, setTick] = useState(0);
  const [data, setData] = useState({
    transactions: [],
    capitalEntries: [],
    stockOuts: [],
    stocktakes: [],
  });
  const [products, setProducts] = useState([]);
  const [tillStart, setTillStart] = useState({
    value: null,
    error: false,
    baseline: null,
    markAdjust: 0,
  });

  useEffect(() => {
    const unsub = subscribeProducts(
      (list) => setProducts(list),
      () => setProducts([])
    );
    refreshProductsIfStale().catch(() => {});
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!dateFrom || !dateTo) return undefined;
    let cancelled = false;
    setLoading(true);
    setCapitalError(false);
    Promise.all([
      readAllTransactionsInRange(dateFrom, dateTo),
      readStockOutsInRange(dateFrom, dateTo).catch(() => []),
      readStocktakesInRange(dateFrom, dateTo).catch(() => []),
      canViewInvestmentCapital
        ? readCapitalEntriesInRange(dateFrom, dateTo).catch((error) => {
            console.error(error);
            if (!cancelled) setCapitalError(true);
            return [];
          })
        : Promise.resolve([]),
    ])
      .then(([transactions, stockOuts, stocktakes, capitalEntries]) => {
        if (cancelled) return;
        setData({ transactions, stockOuts, stocktakes, capitalEntries });
      })
      .catch((error) => {
        if (cancelled) return;
        console.error(error);
        showToast(
          firestoreErrorMessage(error, "Không tải được báo cáo"),
          "error"
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [dateFrom, dateTo, canViewInvestmentCapital, showToast, tick]);

  useEffect(() => {
    if (!dateFrom) return undefined;
    let cancelled = false;
    setTillStart({ value: null, error: false, baseline: null, markAdjust: 0 });
    readShopTillBefore(dateFrom)
      .then(({ balance, baseline, markAdjust }) => {
        if (!cancelled) {
          setTillStart({ value: balance, error: false, baseline, markAdjust });
        }
      })
      .catch((error) => {
        console.error(error);
        if (!cancelled) {
          setTillStart({ value: null, error: true, baseline: null, markAdjust: 0 });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [dateFrom, tick]);

  const productsById = useMemo(() => productsByIdMap(products), [products]);

  const report = useMemo(
    () => buildPeriodReport({ ...data, productsById }),
    [data, productsById]
  );
  const tillMarkDate = tillStart.baseline?.date || "";
  const tillMarkInPeriod =
    Boolean(tillMarkDate) && tillMarkDate > dateFrom && tillMarkDate <= dateTo;
  const tillMarkAdjust = tillMarkInPeriod ? tillStart.markAdjust : 0;
  const tillEnd =
    tillStart.value == null
      ? null
      : tillStart.value + report.fund.tillChange + tillMarkAdjust;
  const tillMarkLabel = tillMarkDate
    ? tillMarkDate.split("-").reverse().join("/")
    : "";

  const preset = activePreset(dateFrom, dateTo);
  const rangeLabel = formatRangeLabel(dateFrom, dateTo);
  const { sales, profit, fund, capital, spend } = report;
  const opexRows = EXPENSE_CATEGORIES.filter(
    (c) =>
      c.value !== "nhập hàng" &&
      (CORE_OPEX_CATEGORIES.includes(c.value) ||
        (profit.opexByCategory[c.value] || 0) > 0)
  ).map((c) => [c, profit.opexByCategory[c.value] || 0]);
  const profitTone = profit.cashProfit >= 0 ? "bg-emerald-700" : "bg-rose-700";

  return (
    <AppShell title="Báo cáo lãi" subtitle={rangeLabel}>
      <Link
        href={fromFund ? "/manager/expenses" : "/dashboard"}
        className="mb-3 inline-flex min-h-11 items-center gap-1.5 text-sm font-bold text-brand-800"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        {fromFund ? "Về Quỹ quán" : "Về Đối soát"}
      </Link>

      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                const next = presetRange(p.id);
                setDateFrom(next.from);
                setDateTo(next.to);
              }}
              className={cn(
                "touch-btn h-12 min-w-0 whitespace-nowrap !px-1 text-sm font-bold ring-1",
                preset === p.id
                  ? "bg-brand-700 text-white ring-brand-700"
                  : "bg-white text-slate-700 ring-slate-200"
              )}
            >
              {p.label}
            </button>
          ))}
        </div>

        <DateRangeFilter
          dense
          dateFrom={dateFrom}
          dateTo={dateTo}
          onFromChange={(v) => v && setDateFrom(v)}
          onToChange={(v) => v && setDateTo(v)}
          onClear={() => {
            const next = presetRange("month");
            setDateFrom(next.from);
            setDateTo(next.to);
          }}
        />

        {loading ? (
          <div className="card-panel flex min-h-32 items-center justify-center gap-2 text-sm font-semibold text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin text-brand-700" />
            Đang tính báo cáo…
          </div>
        ) : (
          <>
            <section
              className={cn(
                "relative overflow-hidden rounded-[1.25rem] p-4 text-white shadow-soft-md",
                profitTone
              )}
            >
              <p className="text-xs font-bold uppercase tracking-[0.1em] text-white/75">
                Lãi theo tiền đã chi · {rangeLabel}
              </p>
              <p className="money mt-2 text-3xl font-bold leading-none">
                <Money amount={profit.cashProfit} />
              </p>
              <p className="mt-2 text-xs leading-snug text-white/80">
                Doanh thu − tiền nhập hàng từ quỹ − chi phí (quan hệ, thuê nhà,
                điện nước, lương…).
              </p>
              <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-white/15 px-3 py-2 text-sm">
                <span className="text-white/85">Theo hàng đã bán</span>
                <span className="money font-bold">
                  <Money amount={profit.netProfit} />
                </span>
              </div>
            </section>

            <div className="grid grid-cols-2 gap-2">
              <div className="card-panel col-span-2 flex items-center justify-between gap-3 !px-4 !py-3">
                <p className="text-sm font-semibold text-slate-600">
                  Tổng bán · {sales.count} phiếu
                </p>
                <p className="money whitespace-nowrap text-xl font-bold text-slate-900">
                  <Money amount={sales.revenue} />
                </p>
              </div>
              <div className="card-panel !p-3">
                <p className="text-xs font-semibold text-slate-500">Tiền mặt</p>
                <p className="money mt-1 whitespace-nowrap text-base font-bold text-emerald-700">
                  <Money amount={sales.cash} />
                </p>
              </div>
              <div className="card-panel !p-3">
                <p className="text-xs font-semibold text-slate-500">
                  Chuyển khoản
                </p>
                <p className="money mt-1 whitespace-nowrap text-base font-bold text-sky-700">
                  <Money amount={sales.banking} />
                </p>
              </div>
            </div>

            <Section
              title="Lãi theo tiền đã chi"
              hint="Trừ thẳng tiền nhập hàng và mọi khoản chi trong kỳ"
            >
              <Line label="Doanh thu bán hàng" amount={profit.revenue} tone="in" />
              <Line
                label="Nhập hàng từ quỹ"
                amount={profit.fundInventory}
                sign="− "
                tone="out"
              />
              <p className="pt-3 text-xs font-bold uppercase tracking-wide text-slate-500">
                Chi phí phát sinh trong kỳ
              </p>
              {opexRows.map(([c, value]) => (
                <Line
                  key={c.value}
                  label={c.label}
                  amount={value}
                  sign="− "
                  tone={value > 0 ? "out" : "default"}
                />
              ))}
              <Line
                label="Tổng chi phí vận hành"
                amount={profit.opex}
                sign="− "
                tone="out"
              />
              <Line
                label="Lãi theo tiền đã chi"
                amount={profit.cashProfit}
                sign={profit.cashProfit < 0 ? "− " : ""}
                tone={profit.cashProfit < 0 ? "out" : "in"}
                strong
              />
              {capital.inventory > 0 ? (
                <>
                  <Line
                    label="Nhập hàng trực tiếp từ vốn"
                    hint="Vốn chủ đầu tư bỏ ra mua hàng trong kỳ"
                    amount={capital.inventory}
                    sign="− "
                    tone="out"
                  />
                  <Line
                    label="Lãi nếu trừ cả hàng mua bằng vốn"
                    amount={profit.cashProfitWithCapital}
                    sign={profit.cashProfitWithCapital < 0 ? "− " : ""}
                    tone={profit.cashProfitWithCapital < 0 ? "out" : "in"}
                    strong
                  />
                </>
              ) : null}
            </Section>

            <Section
              title="Lãi theo hàng đã bán · tham khảo"
              hint="Chỉ tính tiền hàng của món đã bán ra; hàng còn tồn chưa trừ"
            >
              <Line label="Doanh thu bán hàng" amount={profit.revenue} tone="in" />
              <Line
                label="Giá vốn hàng đã bán"
                hint="Theo giá nhập lúc bán, gồm hàng mua bằng vốn hay quỹ"
                amount={profit.cogs}
                sign="− "
                tone="out"
              />
              <Line label="Lãi gộp" amount={profit.grossMargin} strong />
              {STOCK_OUT_REASONS.filter((r) => !r.collectsCash).map((r) => (
                <Line
                  key={r.id}
                  label={`Hao hụt · ${r.label}`}
                  amount={profit.stockOutByReason[r.id] || 0}
                  sign="− "
                  tone="out"
                />
              ))}
              {profit.stockOutByReason.staff_meal > 0 ? (
                <Line
                  label="Hao hụt · Nhân viên dùng chưa thu"
                  amount={profit.stockOutByReason.staff_meal}
                  sign="− "
                  tone="out"
                />
              ) : null}
              <Line
                label="Thiếu khi kiểm kho"
                amount={profit.stocktakeLoss}
                sign={profit.stocktakeLoss < 0 ? "+ " : "− "}
                tone={profit.stocktakeLoss < 0 ? "in" : "out"}
              />
              <Line
                label="Chi phí vận hành (như trên)"
                amount={profit.opex}
                sign="− "
                tone="out"
              />
              <Line
                label="Lãi theo hàng đã bán"
                amount={profit.netProfit}
                sign={profit.netProfit < 0 ? "− " : ""}
                tone={profit.netProfit < 0 ? "out" : "in"}
                strong
              />
              <p className="pt-2 text-xs leading-snug text-slate-500">
                Hai số lãi chênh nhau vì tiền nhập hàng trong kỳ khác giá vốn
                của món đã bán: hàng nhập còn tồn chưa bán, hàng tồn từ kỳ
                trước hoặc mua bằng vốn được bán ra trong kỳ, và hao hụt.
              </p>
            </Section>

            <Section
              title="Két tiền mặt quán"
              hint="Két còn lại = thu bán tiền mặt + vốn chủ đầu tư chuyển vào quỹ − nhập hàng − chi tiêu từ quỹ"
            >
              <Line
                label="Két đầu kỳ"
                hint={
                  tillStart.error
                    ? "Không tính được két đầu kỳ — bấm Tải lại số liệu"
                    : tillMarkDate && tillMarkDate <= dateFrom
                      ? `Tính từ mốc két ${tillMarkLabel} (${formatCurrency(tillStart.baseline.amount)}) đến hết ngày trước kỳ này`
                      : "Số dư két hết ngày trước kỳ này"
                }
                amount={tillStart.value ?? 0}
                sign={(tillStart.value ?? 0) < 0 ? "− " : ""}
              />
              <Line
                label="(1) Thu bán hàng tiền mặt"
                amount={fund.cashSales}
                sign="+ "
                tone="in"
              />
              <Line
                label="(2) Vốn chủ đầu tư chuyển vào quỹ"
                hint={
                  fund.capitalInBanking > 0
                    ? `Gồm ${formatCurrency(fund.capitalInBanking)} chuyển khoản`
                    : undefined
                }
                amount={fund.capitalIn}
                sign="+ "
                tone="in"
              />
              {fund.otherIn > 0 ? (
                <Line
                  label="Nạp quỹ khác"
                  amount={fund.otherIn}
                  sign="+ "
                  tone="in"
                />
              ) : null}
              <Line
                label="(3) Nhập hàng từ quỹ quán"
                hint={
                  fund.inventoryBanking > 0
                    ? `Gồm ${formatCurrency(fund.inventoryBanking)} chuyển khoản`
                    : undefined
                }
                amount={fund.inventory}
                sign="− "
                tone="out"
              />
              <Line
                label="(4) Chi tiêu từ quỹ quán"
                hint={
                  [
                    opexRows
                      .filter(([, value]) => value > 0)
                      .map(([c]) => c.label)
                      .join(", "),
                    fund.opexBanking > 0
                      ? `gồm ${formatCurrency(fund.opexBanking)} chuyển khoản`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ") || undefined
                }
                amount={fund.opex}
                sign="− "
                tone="out"
              />
              {fund.transferOut > 0 ? (
                <Line
                  label="Chuyển sang quỹ XD"
                  amount={fund.transferOut}
                  sign="− "
                  tone="out"
                />
              ) : null}
              <Line
                label="Tổng chi ra từ két"
                hint={
                  fund.transferOut > 0
                    ? "(3) + (4) + chuyển sang quỹ XD"
                    : "(3) + (4)"
                }
                amount={fund.tillOut}
                sign="− "
                tone="out"
              />
              <Line
                label="Két tăng / giảm trong kỳ"
                hint="(1) + (2) − tổng chi ra từ két"
                amount={fund.tillChange}
                sign={fund.tillChange < 0 ? "− " : "+ "}
                tone={fund.tillChange < 0 ? "out" : "in"}
              />
              {tillMarkInPeriod ? (
                <Line
                  label={`Điều chỉnh mốc két ${tillMarkLabel}`}
                  hint={`Két sổ trước ${tillMarkLabel} được thay bằng số két thực lúc đó (${formatCurrency(tillStart.baseline.amount)})`}
                  amount={tillMarkAdjust}
                  sign={tillMarkAdjust < 0 ? "− " : "+ "}
                  tone={tillMarkAdjust < 0 ? "out" : "in"}
                />
              ) : null}
              <Line
                label="Tiền mặt ở két quán còn lại"
                hint={
                  tillStart.value == null
                    ? tillStart.error
                      ? "Thiếu két đầu kỳ — chưa tính được số còn lại"
                      : "Đang tính két đầu kỳ…"
                    : `Két đầu kỳ ± biến động · hết ngày ${dateTo.split("-").reverse().join("/")}`
                }
                amount={tillEnd ?? 0}
                sign={(tillEnd ?? 0) < 0 ? "− " : ""}
                tone={(tillEnd ?? 0) < 0 ? "out" : "in"}
                strong
              />
              <p className="pt-2 text-xs leading-snug text-slate-500">
                Bán hàng chuyển khoản{" "}
                <span className="font-semibold text-sky-700">
                  {formatCurrency(fund.bankingSales)}
                </span>{" "}
                không vào két — vào sổ vốn chủ đầu tư.
              </p>
            </Section>

            {canViewInvestmentCapital ? (
              <Section
                title="Vốn chủ đầu tư"
                hint={
                  capitalError
                    ? "Không đọc được sổ vốn — số dưới đây đang là 0"
                    : "Chuyển vào quỹ là chuyển nội bộ, không phải chi phí"
                }
              >
                <Line
                  label="Chuyển vào quỹ cửa hàng"
                  amount={capital.toShop}
                  sign="→ "
                />
                {capital.toConstruction > 0 ? (
                  <Line
                    label="Chuyển vào quỹ XD"
                    amount={capital.toConstruction}
                    sign="→ "
                  />
                ) : null}
                <Line
                  label="Nhập hàng trực tiếp từ vốn"
                  amount={capital.inventory}
                  sign="− "
                  tone="out"
                />
                <Line
                  label="Chi khác từ vốn (thiết bị…)"
                  hint="Đầu tư, không trừ vào lãi"
                  amount={capital.other}
                  sign="− "
                  tone="out"
                />
                {capital.contributed > 0 ? (
                  <Line
                    label="Góp vốn thêm trong kỳ"
                    amount={capital.contributed}
                    sign="+ "
                    tone="in"
                  />
                ) : null}
              </Section>
            ) : null}

            <Section
              title="Tổng tiền đã chi thật"
              hint="Không tính tiền chuyển vốn → quỹ (tránh đếm 2 lần)"
            >
              <Line label="Chi từ quỹ cửa hàng" amount={spend.shop} sign="− " tone="out" />
              {canViewInvestmentCapital && !capitalError ? (
                <Line label="Chi từ vốn" amount={spend.capital} sign="− " tone="out" />
              ) : null}
              <Line
                label="Trong đó tiền nhập hàng"
                amount={spend.inventory}
                hint="Hàng còn tồn chưa bán thì chưa thành giá vốn"
              />
              <Line label="Tổng chi" amount={spend.total} sign="− " tone="out" strong />
            </Section>

            {profit.cogsEstimated ? (
              <p className="hint-line">
                Một số phiếu cũ thiếu giá vốn lúc bán, giá vốn đang ước theo giá
                nhập hiện tại.
              </p>
            ) : null}

            <button
              type="button"
              onClick={() => setTick((n) => n + 1)}
              className="touch-btn h-12 w-full gap-2 bg-white text-sm font-bold text-slate-700 ring-1 ring-slate-200"
            >
              <RefreshCw className="h-4 w-4" aria-hidden />
              Tải lại số liệu
            </button>
          </>
        )}
      </div>
    </AppShell>
  );
}

export default function ReportPage() {
  return (
    <ProtectedRoute allowRoles={["investor"]}>
      <Suspense fallback={null}>
        <ReportContent />
      </Suspense>
    </ProtectedRoute>
  );
}
