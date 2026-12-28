'use client';

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Coffee,
  Handshake,
  Loader2,
  Minus,
  PackageMinus,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import AppShell from "@/components/AppShell";
import ProtectedRoute from "@/components/ProtectedRoute";
import { Money, StatCard } from "@/components/StatusBadges";
import { useAuth } from "@/context/AuthContext";
import { useToast } from "@/components/Toast";
import {
  ChipRow,
  EmptyState,
  FieldLabel,
  FilterChip,
  SectionHeader,
} from "@/components/ui/MobileUI";
import { formatActorLabel } from "@/lib/audit";
import { presetRange } from "@/lib/dateRange";
import { firestoreErrorMessage } from "@/lib/firestoreErrors";
import {
  patchCachedProducts,
  productsByIdMap,
  refreshProducts,
  subscribeProducts,
} from "@/lib/products";
import { productUsesRecipe } from "@/lib/recipe";
import {
  STOCK_OUT_REASONS,
  buildStockOutLine,
  isStockOutTarget,
  matchesStockOutSearch,
  parseStockOutQty,
  stepStockOutQty,
  stockOutNoteRequired,
  stockOutReason,
  stockOutReasonLabel,
  summarizeStockOuts,
} from "@/lib/stockOut";
import {
  commitStockOut,
  readStockOutsInRange,
  voidStockOut,
} from "@/lib/stockOutWrite";
import { subscribeUsers } from "@/lib/users";
import { cn, formatCurrency } from "@/lib/utils";

const SEARCH_LIMIT = 8;

const REASON_ICONS = {
  staff_meal: Coffee,
  hospitality: Handshake,
  spoilage: Trash2,
};

const PERIODS = [
  { id: "day", label: "Hôm nay" },
  { id: "week", label: "Tuần" },
  { id: "month", label: "Tháng" },
];

function formatUnitCount(value) {
  const rounded = Math.round((Number(value) || 0) * 100) / 100;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toLocaleString("vi-VN", { maximumFractionDigits: 2 });
}

function rowTimeLabel(row) {
  const ms = row?.timestamp?.toMillis?.() ?? 0;
  if (!ms) return row?.businessDate || "—";
  return new Date(ms).toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function StockOutContent() {
  const { showToast } = useToast();
  const { user, profile, isSuperAdmin } = useAuth();
  const [products, setProducts] = useState([]);
  const [users, setUsers] = useState([]);
  const [reason, setReason] = useState("");
  const [takenBy, setTakenBy] = useState("");
  const [note, setNote] = useState("");
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState([]);
  const [saving, setSaving] = useState(false);
  const [period, setPeriod] = useState("day");
  const [history, setHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [voidingId, setVoidingId] = useState(null);

  useEffect(() => {
    const unsub = subscribeProducts(
      (list) => setProducts(list),
      (error) => {
        console.error(error);
        showToast(firestoreErrorMessage(error, "Không tải được hàng"), "error");
      }
    );
    return () => unsub();
  }, [showToast]);

  useEffect(() => {
    const unsub = subscribeUsers(
      (rows) => setUsers(rows.filter((u) => u.active !== false)),
      () => setUsers([])
    );
    return () => unsub();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadingHistory(true);
    const { from, to } = presetRange(period);
    readStockOutsInRange(from, to)
      .then((rows) => {
        if (!cancelled) setHistory(rows);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error(error);
        showToast(
          firestoreErrorMessage(error, "Không tải được phiếu hao hụt"),
          "error"
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false);
      });
    return () => {
      cancelled = true;
    };
  }, [period, reloadKey, showToast]);

  const productsById = useMemo(() => productsByIdMap(products), [products]);

  const peopleNames = useMemo(() => {
    const names = users
      .map((u) => String(u.name || u.username || "").trim())
      .filter(Boolean);
    return [...new Set(names)];
  }, [users]);

  const matches = useMemo(() => {
    if (!search.trim()) return [];
    const inCart = new Set(cart.map((c) => c.productId));
    return products
      .filter(
        (p) =>
          isStockOutTarget(p) &&
          !inCart.has(p.id) &&
          matchesStockOutSearch(p, search)
      )
      .slice(0, SEARCH_LIMIT);
  }, [products, search, cart]);

  const cartLines = useMemo(
    () =>
      cart.map((entry) => {
        const product = productsById[entry.productId];
        const qty = parseStockOutQty(entry.qty);
        if (!product || qty <= 0) {
          return { entry, product, line: null };
        }
        return {
          entry,
          product,
          line: buildStockOutLine(product, qty, productsById),
        };
      }),
    [cart, productsById]
  );

  const totalCost = cartLines.reduce(
    (sum, row) => sum + (row.line?.lineCost || 0),
    0
  );
  const reasonDef = stockOutReason(reason);
  const collectsCash = Boolean(reasonDef?.collectsCash);
  const noteRequired = stockOutNoteRequired(reason, totalCost);
  const summary = useMemo(() => summarizeStockOuts(history), [history]);

  const addProduct = (product) => {
    setCart((list) => [...list, { productId: product.id, qty: "1" }]);
    setSearch("");
  };

  const setQty = (productId, qty) => {
    setCart((list) =>
      list.map((c) => (c.productId === productId ? { ...c, qty } : c))
    );
  };

  const stepQty = (productId, delta) => {
    setCart((list) =>
      list.map((c) => {
        if (c.productId !== productId) return c;
        return { ...c, qty: String(stepStockOutQty(c.qty, delta)) };
      })
    );
  };

  const removeLine = (productId) => {
    setCart((list) => list.filter((c) => c.productId !== productId));
  };

  const handleSave = async () => {
    const entries = cartLines
      .filter((row) => row.product && row.line)
      .map((row) => ({ product: row.product, qty: row.line.qty }));
    if (entries.length !== cart.length) {
      showToast("Nhập số lượng > 0 cho từng món", "error");
      return;
    }
    setSaving(true);
    try {
      const result = await commitStockOut({
        entries,
        reason,
        takenBy,
        note,
        productsById,
        user,
        profile,
      });
      const patches = {};
      for (const [id, qty] of Object.entries(result.nextStock || {})) {
        patches[id] = { inStock: qty };
      }
      if (Object.keys(patches).length) patchCachedProducts(patches);
      showToast(
        result.paidAmount > 0
          ? `Đã thu ${formatCurrency(result.paidAmount)} tiền mặt của ${takenBy.trim()} · trừ kho`
          : `Đã trừ hao hụt · ${stockOutReasonLabel(reason)} · giá vốn ${formatCurrency(result.totalCost)}`,
        "success"
      );
      setCart([]);
      setNote("");
      setReason("");
      setTakenBy("");
      setReloadKey((k) => k + 1);
    } catch (error) {
      console.error(error);
      showToast(firestoreErrorMessage(error, error?.message || "Ghi thất bại"), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleVoid = async (row) => {
    if (!row?.id) return;
    const ok = window.confirm(
      row.paidAmount > 0
        ? `Hủy phiếu “${stockOutReasonLabel(row.reason)}”? Tồn được trả lại và khoản thu ${formatCurrency(row.paidAmount)} bị xóa khỏi két — nhớ trả tiền lại cho nhân viên.`
        : `Hủy phiếu hao hụt “${stockOutReasonLabel(row.reason)}”? Tồn đã trừ sẽ được trả lại.`
    );
    if (!ok) return;
    setVoidingId(row.id);
    try {
      const result = await voidStockOut(row.id, { user, profile });
      const patches = {};
      for (const [id, qty] of Object.entries(result?.nextStock || {})) {
        patches[id] = { inStock: qty };
      }
      if (Object.keys(patches).length) patchCachedProducts(patches);
      showToast("Đã hủy phiếu, trả lại tồn", "success");
      setReloadKey((k) => k + 1);
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Hủy thất bại", "error");
    } finally {
      setVoidingId(null);
    }
  };

  return (
    <AppShell
      title="Khai báo hao hụt"
      subtitle="Tìm món → số lượng → lý do"
    >
      <Link
        href="/manager/expenses"
        className="mb-3 inline-flex min-h-11 items-center gap-1.5 text-sm font-bold text-brand-800"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Về Quỹ quán
      </Link>

      <section className="card-panel mb-4 space-y-4">
        <p className="hint-line">
          Trừ tồn theo giá vốn. Nhân viên sử dụng thì trả tiền mặt giá gốc vào
          két. Ngoại giao và hủy hàng không trừ két (tiền đã chi lúc nhập), chỉ
          trừ vào lãi trên báo cáo.
        </p>

        <label className="block">
          <FieldLabel>1. Tìm món</FieldLabel>
          <input
            type="search"
            className="field-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Gõ tên: trứng, mì tôm, Sting…"
            autoFocus
          />
        </label>
        {matches.length ? (
          <div className="flex flex-wrap gap-2">
            {matches.map((p) => (
              <FilterChip key={p.id} onClick={() => addProduct(p)}>
                {p.name}
                {productUsesRecipe(p) ? " (món pha)" : ""}
              </FilterChip>
            ))}
          </div>
        ) : search.trim() ? (
          <p className="text-sm text-slate-500">Không thấy món phù hợp.</p>
        ) : null}

        {cartLines.length ? (
          <ul className="space-y-2">
            {cartLines.map(({ entry, product, line }) => {
              const unit =
                product?.packaging?.baseUnit || product?.unit || "đv";
              const usesRecipe = product ? productUsesRecipe(product) : false;
              return (
                <li
                  key={entry.productId}
                  className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-100"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-bold text-slate-900">
                        {product?.name || "Món đã xóa"}
                      </p>
                      <p className="text-xs text-slate-500">
                        {usesRecipe
                          ? "Món pha · trừ nguyên liệu theo công thức"
                          : `Tồn ${formatUnitCount(Number(product?.inStock) || 0)} ${unit}`}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label="Bỏ món"
                      onClick={() => removeLine(entry.productId)}
                      className="touch-btn h-11 w-11 shrink-0 rounded-2xl bg-white p-0 text-slate-600 ring-1 ring-slate-200"
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Bớt 1"
                      onClick={() => stepQty(entry.productId, -1)}
                      className="touch-btn h-11 w-11 shrink-0 rounded-2xl bg-white p-0 text-slate-700 ring-1 ring-slate-200"
                    >
                      <Minus className="h-4 w-4" aria-hidden />
                    </button>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      className="field-input money w-20 text-center"
                      value={entry.qty}
                      onChange={(e) => setQty(entry.productId, e.target.value)}
                    />
                    <button
                      type="button"
                      aria-label="Thêm 1"
                      onClick={() => stepQty(entry.productId, 1)}
                      className="touch-btn h-11 w-11 shrink-0 rounded-2xl bg-white p-0 text-slate-700 ring-1 ring-slate-200"
                    >
                      <Plus className="h-4 w-4" aria-hidden />
                    </button>
                    <span className="text-sm font-semibold text-slate-600">
                      {usesRecipe ? product?.unit || "suất" : unit}
                    </span>
                    <span className="money ml-auto text-sm font-bold text-rose-700">
                      <Money amount={line?.lineCost || 0} />
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">
            Chưa chọn món. Gõ tên rồi chạm vào món để thêm.
          </p>
        )}

        <div className="space-y-2">
          <FieldLabel>2. Lý do</FieldLabel>
          <div className="grid grid-cols-3 gap-2" role="radiogroup">
            {STOCK_OUT_REASONS.map((r) => {
              const Icon = REASON_ICONS[r.id] || PackageMinus;
              const selected = reason === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setReason(r.id)}
                  className={cn(
                    "flex min-h-[5.5rem] flex-col items-center justify-center gap-1.5 rounded-2xl border-2 px-1.5 py-2 text-center text-sm font-bold leading-tight transition active:scale-[0.97]",
                    selected
                      ? "border-rose-600 bg-rose-600 text-white shadow-sm"
                      : "border-slate-200 bg-white text-slate-800"
                  )}
                >
                  <Icon
                    className={cn(
                      "h-6 w-6",
                      selected ? "text-white" : "text-rose-600"
                    )}
                    aria-hidden
                  />
                  {r.label}
                </button>
              );
            })}
          </div>
          {reasonDef ? (
            <p className="text-sm text-slate-600">{reasonDef.hint}</p>
          ) : null}
        </div>

        {reason ? (
          <>
            <label className="block">
              <FieldLabel optional={!reasonDef?.needsPerson}>
                {reasonDef?.collectsCash
                  ? "Nhân viên sử dụng"
                  : "Người lấy / người nhận"}
              </FieldLabel>
              <input
                className="field-input"
                list="stock-out-people"
                value={takenBy}
                onChange={(e) => setTakenBy(e.target.value)}
                placeholder="VD: Lan, anh Quân"
              />
              <datalist id="stock-out-people">
                {peopleNames.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </label>

            <label className="block">
              <FieldLabel optional={!noteRequired}>Ghi chú</FieldLabel>
              <textarea
                className="field-input min-h-[5rem]"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={
                  reason === "hospitality"
                    ? "Ghi rõ: biếu ai, dịp gì"
                    : reason === "spoilage"
                      ? "VD: hết hạn 25/12, hỏng do ẩm"
                      : "VD: cơm trưa ca sáng"
                }
              />
              {noteRequired ? (
                <p className="mt-1 text-xs font-semibold text-amber-800">
                  Bắt buộc ghi rõ (ít nhất 8 ký tự).
                </p>
              ) : null}
            </label>
          </>
        ) : null}

        {collectsCash ? (
          <div className="flex items-center justify-between rounded-2xl bg-emerald-50 px-3 py-3 ring-1 ring-emerald-100">
            <span className="text-sm font-bold text-emerald-950">
              Nhân viên trả tiền mặt (giá gốc)
            </span>
            <span className="money text-lg font-bold text-emerald-700">
              <Money amount={totalCost} />
            </span>
          </div>
        ) : (
          <div className="flex items-center justify-between rounded-2xl bg-rose-50 px-3 py-3 ring-1 ring-rose-100">
            <span className="text-sm font-bold text-rose-950">
              Tổng giá vốn hao hụt
            </span>
            <span className="money text-lg font-bold text-rose-700">
              <Money amount={totalCost} />
            </span>
          </div>
        )}

        <button
          type="button"
          disabled={saving || !cart.length || !reason}
          onClick={handleSave}
          className={`touch-btn h-14 w-full gap-2 text-white disabled:opacity-50 ${
            collectsCash ? "bg-emerald-700" : "bg-rose-700"
          }`}
        >
          {saving ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <PackageMinus className="h-5 w-5" aria-hidden />
          )}
          {saving
            ? "Đang ghi..."
            : !cart.length
              ? "Chọn món trước"
              : !reason
                ? "Chọn lý do"
                : collectsCash
                  ? `Thu ${formatCurrency(totalCost)} · trừ kho`
                  : "Trừ hao hụt khỏi kho"}
        </button>
      </section>

      <section className="mb-8 space-y-3">
        <SectionHeader
          title="Phiếu hao hụt đã ghi"
          hint="Tính theo giá vốn lúc trừ"
        />
        <ChipRow>
          {PERIODS.map((p) => (
            <FilterChip
              key={p.id}
              active={period === p.id}
              onClick={() => setPeriod(p.id)}
            >
              {p.label}
            </FilterChip>
          ))}
        </ChipRow>

        <StatCard
          label="Quán mất (trừ vào lãi)"
          value={summary.total}
          tone="danger"
        />
        {summary.count ? (
          <div className="card-panel space-y-1.5 text-sm">
            {STOCK_OUT_REASONS.filter((r) => summary.byReason[r.id]).map(
              (r) => (
                <div key={r.id} className="flex justify-between gap-2">
                  <span className="text-slate-600">
                    {r.label}
                    {r.collectsCash ? " · đã thu tiền" : ""}
                  </span>
                  <span
                    className={`money font-bold ${
                      r.collectsCash ? "text-emerald-700" : "text-rose-700"
                    }`}
                  >
                    <Money
                      amount={
                        r.collectsCash
                          ? summary.byReason[r.id]
                          : summary.lossByReason[r.id]
                      }
                    />
                  </span>
                </div>
              )
            )}
            {summary.lossByReason.staff_meal > 0 ? (
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">
                  Nhân viên dùng chưa thu (phiếu cũ)
                </span>
                <span className="money font-bold text-rose-700">
                  <Money amount={summary.lossByReason.staff_meal} />
                </span>
              </div>
            ) : null}
            {Object.keys(summary.byPerson).length ? (
              <div className="mt-2 border-t border-slate-100 pt-2">
                <p className="mb-1 text-xs font-bold uppercase tracking-wide text-slate-500">
                  Theo người
                </p>
                {Object.entries(summary.byPerson)
                  .sort((a, b) => b[1] - a[1])
                  .map(([name, value]) => (
                    <div key={name} className="flex justify-between gap-2">
                      <span className="text-slate-600">{name}</span>
                      <span className="money font-bold text-slate-900">
                        <Money amount={value} />
                      </span>
                    </div>
                  ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {loadingHistory ? (
          <div className="card-panel h-20 animate-pulse bg-white/80" />
        ) : history.length === 0 ? (
          <EmptyState
            icon={PackageMinus}
            title="Chưa có phiếu hao hụt"
            description="Ghi khi nhân viên sử dụng, biếu khách hoặc hủy hàng hỏng, hết hạn."
          />
        ) : (
          history.map((row) => (
            <article
              key={row.id}
              className={`card-panel space-y-1.5 !py-3.5 ${row.voided ? "opacity-60" : ""}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-bold text-slate-900">
                    {stockOutReasonLabel(row.reason)}
                    {row.takenBy ? ` · ${row.takenBy}` : ""}
                    {row.voided ? " · ĐÃ HỦY" : ""}
                  </p>
                  <p className="text-sm text-slate-600">
                    {(row.items || [])
                      .map(
                        (item) =>
                          `${item.name} ×${formatUnitCount(item.qty)}${item.unit ? ` ${item.unit}` : ""}`
                      )
                      .join(", ")}
                  </p>
                  {row.note ? (
                    <p className="text-sm italic text-slate-500">{row.note}</p>
                  ) : null}
                  <p className="text-xs text-slate-500">
                    {rowTimeLabel(row)} · ghi bởi {formatActorLabel(row)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2">
                  <p
                    className={`money font-bold ${
                      row.paidAmount > 0 ? "text-emerald-700" : "text-rose-700"
                    }`}
                  >
                    <Money amount={row.totalCost} />
                  </p>
                  {row.paidAmount > 0 ? (
                    <p className="text-xs font-semibold text-emerald-700">
                      Đã thu tiền mặt
                    </p>
                  ) : null}
                  {isSuperAdmin && !row.voided ? (
                    <button
                      type="button"
                      disabled={voidingId === row.id}
                      onClick={() => handleVoid(row)}
                      className="touch-btn h-11 gap-1.5 rounded-2xl bg-rose-50 px-3 text-sm font-bold text-rose-700 ring-1 ring-rose-100 disabled:opacity-50"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                      {voidingId === row.id ? "…" : "Hủy"}
                    </button>
                  ) : null}
                </div>
              </div>
            </article>
          ))
        )}
        <button
          type="button"
          onClick={() => {
            refreshProducts().catch(() => {});
            setReloadKey((k) => k + 1);
          }}
          className="touch-btn h-12 w-full bg-white text-sm font-bold text-slate-700 ring-1 ring-slate-200"
        >
          Tải lại
        </button>
      </section>
    </AppShell>
  );
}

export default function StockOutPage() {
  return (
    <ProtectedRoute allowRoles={["manager"]}>
      <StockOutContent />
    </ProtectedRoute>
  );
}
