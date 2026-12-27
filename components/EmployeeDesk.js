'use client';

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Banknote,
  CupSoda,
  LayoutGrid,
  Loader2,
  Minus,
  Package,
  Plus,
  QrCode,
  RefreshCw,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Tag,
  Trash2,
  UtensilsCrossed,
  X,
} from "lucide-react";
import AppShell from "@/components/AppShell";
import { Money } from "@/components/StatusBadges";
import { BottomSheet, EmptyState } from "@/components/ui/MobileUI";
import { useAuth } from "@/context/AuthContext";
import { useToast } from "@/components/Toast";
import { formatActorLabel } from "@/lib/audit";
import { buildSaleLineFromProduct } from "@/lib/cogs";
import { buildVietQrUrl, prefetchVietQrImage } from "@/lib/bank";
import { firestoreErrorMessage } from "@/lib/firestoreErrors";
import { isGoodsIncome } from "@/lib/receipts";
import { getCachedBank, subscribeGlobalSettings } from "@/lib/settings";
import {
  DEFAULT_PRODUCT_GROUPS,
  subscribeProductGroups,
} from "@/lib/productGroups";
import { readTransactionsInRange } from "@/lib/liveCollection";
import {
  comparePosOrder,
  isSellable,
  moveProductInOrder,
  patchCachedProducts,
  refreshProducts,
  refreshProductsIfStale,
  subscribeProducts,
} from "@/lib/products";
import { productUsesRecipe } from "@/lib/recipe";
import { deleteSaleTransaction, recordPosSale } from "@/lib/sales";
import {
  defaultSellUnit,
  getSellableUnits,
} from "@/lib/packaging";
import {
  estimateRecipeServingsLeft,
  recipeServingsBottleneck,
} from "@/lib/stock";
import { cn, dateInfoCode, formatCurrency, todayKey } from "@/lib/utils";

/**
 * Bàn thu siêu nhanh (POS):
 * - Danh mục nhóm nằm trong header (nút nhỏ) — ưu tiên diện tích món
 * - Mỗi món: chạm / + / − chỉnh SL
 * - Thanh dưới: Tiền mặt · Chuyển khoản · QR chuyển
 */
function getDefaultCartUnitId(product) {
  return defaultSellUnit(product)?.id || "base";
}

const GROUP_ICONS = {
  drinks: CupSoda,
  food: UtensilsCrossed,
  goods: Package,
  service: Sparkles,
  __ungrouped: LayoutGrid,
};

function groupIcon(groupId) {
  return GROUP_ICONS[groupId] || Tag;
}

export default function EmployeeDesk() {
  const {
    user,
    profile,
    role,
    canDeleteSales,
    canManageProducts,
  } = useAuth();
  const { showToast } = useToast();
  const [catalog, setCatalog] = useState([]);
  const [groups, setGroups] = useState(DEFAULT_PRODUCT_GROUPS);
  const [activeGroupId, setActiveGroupId] = useState("drinks");
  const [cart, setCart] = useState({});
  const [unitPrefs, setUnitPrefs] = useState({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [showCart, setShowCart] = useState(false);
  const [bank, setBank] = useState(getCachedBank);
  const [myRecent, setMyRecent] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [flashId, setFlashId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [sortMode, setSortMode] = useState(false);
  const flashTimer = useRef(null);

  useEffect(() => {
    const unsub = subscribeProductGroups(
      (rows) => {
        const active = rows.filter((g) => g.active !== false);
        setGroups(active.length ? active : DEFAULT_PRODUCT_GROUPS);
        setActiveGroupId((prev) => {
          if (prev === "__ungrouped") return prev;
          if (active.some((g) => g.id === prev)) return prev;
          return active[0]?.id || DEFAULT_PRODUCT_GROUPS[0].id;
        });
      },
      () => setGroups(DEFAULT_PRODUCT_GROUPS)
    );
    return () => unsub();
  }, []);

  useEffect(() => {
    const unsub = subscribeProducts(
      (list) => {
        setCatalog(list);
        setLoading(false);
      },
      (error) => {
        console.error(error);
        showToast(firestoreErrorMessage(error, "Không tải được món"), "error");
        setLoading(false);
      }
    );
    // Làm mới tồn nếu cache máy > 30 phút — tránh báo hết oan (Comy/cafe…).
    refreshProductsIfStale().catch(() => {});
    return () => unsub();
  }, [showToast]);

  useEffect(() => {
    const unsub = subscribeGlobalSettings(
      (settings) => setBank(settings.bank),
      () => setBank(getCachedBank())
    );
    return () => unsub();
  }, []);

  // Chỉ tải lịch sử khi mở — POS lần đầu nhẹ hơn trên điện thoại.
  useEffect(() => {
    if (!showHistory || !user?.uid) return;
    let cancelled = false;
    const today = new Date();
    const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    readTransactionsInRange(key, key)
      .then((list) => {
        if (cancelled) return;
        let rows = list
          .filter(isGoodsIncome)
          .sort(
            (a, b) =>
              (b.timestamp?.toMillis?.() || 0) -
              (a.timestamp?.toMillis?.() || 0)
          );
        if (canDeleteSales) {
          rows = rows.slice(0, 20);
        } else {
          rows = rows
            .filter((t) => t.createdBy === user.uid)
            .slice(0, 6);
        }
        setMyRecent(rows);
      })
      .catch(() => {
        if (!cancelled) {
          setMyRecent([]);
          showToast("Không tải được lịch sử bán hàng", "error");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [showHistory, user?.uid, canDeleteSales, showToast]);

  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
    },
    []
  );

  const knownGroupIds = useMemo(
    () => new Set(groups.map((g) => g.id)),
    [groups]
  );

  const isUngroupedProduct = (p) =>
    !p.groupId || !knownGroupIds.has(p.groupId);

  const products = useMemo(
    () => catalog.filter(isSellable),
    [catalog]
  );
  const productsById = useMemo(
    () => Object.fromEntries(catalog.map((p) => [p.id, p])),
    [catalog]
  );

  const UNGROUPED_ID = "__ungrouped";

  const visibleProducts = useMemo(() => {
    const rows =
      activeGroupId === UNGROUPED_ID
        ? products.filter(isUngroupedProduct)
        : products.filter((p) => p.groupId === activeGroupId);
    return [...rows].sort(comparePosOrder);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isUngroupedProduct uses knownGroupIds
  }, [products, activeGroupId, knownGroupIds]);

  const resolveCartUnitId = (product, line) => {
    if (!product) return "base";
    const preferred =
      line?.unitId || unitPrefs[product.id] || getDefaultCartUnitId(product);
    const sellable = getSellableUnits(product);
    if (sellable.some((u) => u.id === preferred)) return preferred;
    return getDefaultCartUnitId(product);
  };

  const pickSellUnit = (productId, unitId) => {
    setUnitPrefs((prev) => ({ ...prev, [productId]: unitId }));
    setCart((prev) => {
      if (!prev[productId]) return prev;
      return {
        ...prev,
        [productId]: { ...prev[productId], unitId },
      };
    });
  };

  const cartItems = useMemo(() => {
    return Object.entries(cart)
      .map(([productId, line]) => {
        const product = productsById[productId];
        const qty = Number(line?.qty) || 0;
        if (!product || qty <= 0) return null;

        const unitId = resolveCartUnitId(product, line);
        let saleLine;
        try {
          saleLine = buildSaleLineFromProduct(product, {
            qty,
            unitId,
            productsById,
          });
        } catch {
          try {
            saleLine = buildSaleLineFromProduct(product, {
              qty,
              productsById,
            });
          } catch (fallbackError) {
            console.error(fallbackError);
            return null;
          }
        }

        return {
          product,
          ...saleLine,
        };
      })
      .filter(Boolean);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unitPrefs via resolveCartUnitId
  }, [cart, productsById, unitPrefs]);

  const total = cartItems.reduce((sum, item) => sum + item.lineRevenue, 0);
  const totalQty = cartItems.reduce((sum, item) => sum + item.qty, 0);

  const countInGroup = (groupId) =>
    products.filter((p) => p.groupId === groupId).length;

  const ungroupedCount = products.filter(isUngroupedProduct).length;

  const bumpFlash = (id) => {
    setFlashId(id);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlashId(null), 220);
  };

  const changeQty = (id, delta) => {
    setCart((prev) => {
      const next = { ...prev };
      const product = productsById[id];
      const current = next[id];
      const value = (Number(current?.qty) || 0) + delta;
      if (value <= 0) {
        delete next[id];
      } else {
        next[id] = {
          qty: value,
          unitId: resolveCartUnitId(product, current),
        };
      }
      return next;
    });
    if (delta > 0) bumpFlash(id);
  };

  const setCartUnit = (productId, unitId) => {
    pickSellUnit(productId, unitId);
  };

  const clearCart = () => {
    setCart({});
    setShowCart(false);
  };

  const writeSale = async ({ items, amount, paymentMethod }) => {
    const result = await recordPosSale({
      amount,
      paymentMethod,
      items,
      productsById,
      user,
      profile,
    });
    const nextStock = result?.nextStock || {};
    const patches = {};
    for (const [id, qty] of Object.entries(nextStock)) {
      patches[id] = { inStock: qty };
    }
    if (!Object.keys(patches).length) {
      for (const [id, delta] of Object.entries(result?.stockAdjustments || {})) {
        const current = productsById[id];
        patches[id] = {
          inStock: (Number(current?.inStock) || 0) + (Number(delta) || 0),
        };
      }
    }
    if (Object.keys(patches).length) patchCachedProducts(patches);
  };

  const recordSale = async (paymentMethod) => {
    if (!cartItems.length) {
      showToast("Chạm món trước", "error");
      return;
    }

    let saleItems;
    let amount;
    try {
      saleItems = cartItems.map((item) =>
        buildSaleLineFromProduct(item.product, {
          qty: item.qty,
          unitId: item.unitId,
          productsById,
        })
      );
      amount = saleItems.reduce(
        (sum, line) => sum + (Number(line.lineRevenue) || 0),
        0
      );
      if (amount <= 0) {
        throw new Error("Số tiền phải > 0");
      }
      for (const line of saleItems) {
        const unitCost = Number(line.unitCost) || 0;
        const unitPrice = Number(line.unitPrice) || 0;
        if (unitCost > 0 && unitPrice < unitCost) {
          throw new Error(
            `Giá bán “${line.name || "món"}” thấp hơn giá vốn — cấm bán dưới vốn`
          );
        }
      }
      // Không chặn bán khi sổ tồn lệch — trừ kho mềm phía server (kẹp ≥ 0).
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Ghi thu thất bại — thử lại", "error");
      return;
    }

    const cartSnapshot = cart;
    const snapshot = { items: saleItems, amount };
    setSubmitting(true);
    setCart({});
    setShowQr(false);
    setShowCart(false);
    try {
      await writeSale({ ...snapshot, paymentMethod });
      const via = paymentMethod === "banking" ? "Chuyển khoản" : "Tiền mặt";
      showToast(
        `Đã thu ${via} · ${formatCurrency(snapshot.amount)}`,
        "success"
      );
    } catch (error) {
      console.error(error);
      setCart(cartSnapshot);
      showToast(
        error?.message || "Ghi thu thất bại — thử lại",
        "error"
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteSale = async (row) => {
    if (!canDeleteSales || !row?.id) return;
    const ok = window.confirm(
      `Xóa "${row.note || "khoản thu"}" · ${formatCurrency(row.amount)}?\nChỉ xóa khi ghi nhầm.`
    );
    if (!ok) return;
    setDeletingId(row.id);
    try {
      await deleteSaleTransaction(row.id, role);
      showToast("Đã xóa khoản thu", "success");
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Xóa thất bại", "error");
    } finally {
      setDeletingId(null);
    }
  };

  const handleMoveProduct = async (productId, direction) => {
    if (!canManageProducts || submitting) return;
    setSubmitting(true);
    try {
      const ok = await moveProductInOrder(
        visibleProducts,
        productId,
        direction
      );
      if (ok) {
        showToast(direction === "up" ? "Đã đưa lên" : "Đã đưa xuống", "success");
      }
    } catch (error) {
      console.error(error);
      showToast("Không đổi được thứ tự", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const qrUrl = useMemo(
    () =>
      buildVietQrUrl({
        ...bank,
        amount: total > 0 ? total : undefined,
        addInfo: `Trada_${dateInfoCode()}`,
      }),
    [bank, total]
  );

  const displayName = profile?.name || profile?.username || "Nhân viên";

  const groupTabs = [
    ...groups.map((g) => ({
      id: g.id,
      name: g.name,
      count: countInGroup(g.id),
    })),
    ...(ungroupedCount > 0
      ? [{ id: UNGROUPED_ID, name: "Chưa nhóm", count: ungroupedCount }]
      : []),
  ];

  const groupHeader = (
    <div
      role="tablist"
      aria-label="Nhóm món"
      className="grid gap-1.5"
      style={{
        gridTemplateColumns: `repeat(${Math.min(
          Math.max(groupTabs.length, 1),
          4
        )}, minmax(0, 1fr))`,
      }}
    >
      {groupTabs.map((tab) => {
        const active = activeGroupId === tab.id;
        const Icon = groupIcon(tab.id);
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setActiveGroupId(tab.id)}
            className={cn(
              "relative flex min-h-[3.5rem] min-w-0 flex-col items-center justify-center gap-0.5 rounded-2xl px-1 py-1.5 transition duration-150 active:scale-[0.97]",
              active
                ? "bg-brand-700 text-white shadow-[inset_0_1px_0_rgb(255_255_255_/_0.22)]"
                : "bg-white text-slate-700 ring-1 ring-slate-200"
            )}
          >
            <Icon className="h-5 w-5 shrink-0" strokeWidth={2.25} aria-hidden />
            <span className="w-full truncate text-center text-sm font-extrabold leading-tight">
              {tab.name}
            </span>
            <span
              className={cn(
                "absolute right-1.5 top-1 rounded-full px-1.5 text-[11px] font-bold tabular-nums leading-4",
                active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-500"
              )}
            >
              {tab.count}
            </span>
          </button>
        );
      })}
    </div>
  );

  const headerTools = (
    <>
      <button
        type="button"
        aria-label="Cập nhật tồn"
        title="Cập nhật tồn"
        onClick={() => {
          refreshProducts()
            .then(() => showToast("Đã cập nhật tồn", "success"))
            .catch(() => showToast("Không cập nhật được kho", "error"));
        }}
        className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-slate-700 ring-1 ring-slate-200 active:scale-95"
      >
        <RefreshCw className="h-5 w-5" aria-hidden />
      </button>
      {canManageProducts ? (
        <button
          type="button"
          aria-label={sortMode ? "Xong sắp xếp" : "Sắp xếp món"}
          title={sortMode ? "Xong sắp xếp" : "Sắp xếp món"}
          onClick={() => setSortMode((v) => !v)}
          className={cn(
            "flex h-11 w-11 items-center justify-center rounded-2xl active:scale-95",
            sortMode
              ? "bg-brand-700 text-white"
              : "bg-white text-slate-700 ring-1 ring-slate-200"
          )}
        >
          <ArrowUpDown className="h-5 w-5" aria-hidden />
        </button>
      ) : null}
    </>
  );

  return (
    <AppShell
      title="Thu tiền"
      subtitle={displayName}
      dense
      employeeMode
      headerExtra={groupHeader}
      headerActions={headerTools}
    >
      {sortMode ? (
        <p className="mb-2 text-sm font-bold text-brand-800">
          ↑↓ đưa món gọi nhiều lên trên
        </p>
      ) : null}

      {/* Lưới món — tối đa diện tích màn hình */}
      <div className="grid grid-cols-2 gap-2 pb-1">
        {loading
          ? Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-24 animate-pulse rounded-2xl bg-white/80"
              />
            ))
          : visibleProducts.map((product, index) => {
              const qty = Number(cart[product.id]?.qty) || 0;
              const sellableUnits = getSellableUnits(product);
              const multiUnit =
                Boolean(product?.packaging?.enabled) &&
                sellableUnits.length > 1;
              const unitId = resolveCartUnitId(
                product,
                cart[product.id]
              );
              const selectedUnit =
                sellableUnits.find((u) => u.id === unitId) ||
                defaultSellUnit(product);
              const price = Math.round(
                Number(selectedUnit?.sellPrice) || Number(product.price) || 0
              );
              const active = qty > 0;
              const flashing = flashId === product.id;
              const recipeItem = productUsesRecipe(product);
              const stockQty = Number(product.inStock) || 0;
              const recipeLeft = recipeItem
                ? estimateRecipeServingsLeft(product, productsById)
                : null;
              const recipeGap = recipeItem
                ? recipeServingsBottleneck(product, productsById)
                : null;
              // Cảnh báo sổ tồn — không chặn bán (quán vẫn bán khi sổ lệch).
              const bookLow = recipeItem
                ? recipeLeft === 0
                : stockQty <= 0;
              const stockLow =
                (!recipeItem && stockQty > 0 && stockQty <= 5) ||
                (recipeItem &&
                  recipeLeft != null &&
                  recipeLeft > 0 &&
                  recipeLeft <= 5);
              const stockLabel = recipeItem
                ? recipeLeft == null
                  ? null
                  : String(recipeLeft)
                : String(stockQty);
              // Chỉ làm mờ hàng bán nguyên hết sổ — món pha (cafe…) vẫn sáng để bán.
              const dimCard = !recipeItem && bookLow;

              return (
                <div
                  key={product.id}
                  className={cn(
                    "relative flex overflow-hidden rounded-2xl bg-white ring-1 transition duration-150",
                    multiUnit ? "min-h-[8rem]" : "min-h-[6.25rem]",
                    active
                      ? "bg-brand-50/60 ring-2 ring-brand-700 shadow-soft"
                      : dimCard
                        ? "ring-amber-200"
                        : "ring-slate-200",
                    flashing && "scale-[0.98] bg-brand-50"
                  )}
                >
                  {sortMode ? (
                    <>
                      <div className="flex min-w-0 flex-1 flex-col justify-center px-3 py-2">
                        <p className="truncate text-base font-bold leading-tight text-slate-900">
                          {product.name}
                          {stockLabel != null ? (
                            <span
                              className={cn(
                                "ml-1 font-semibold",
                                bookLow || stockLow
                                  ? "text-amber-700"
                                  : "text-slate-500"
                              )}
                            >
                              ({stockLabel})
                            </span>
                          ) : null}
                        </p>
                        <p className="money mt-1 text-sm font-bold text-brand-700">
                          <Money amount={price} />
                          <span className="ml-1 font-semibold text-slate-400">
                            #{index + 1}
                          </span>
                        </p>
                      </div>
                      <div className="flex w-11 flex-col border-l border-slate-100">
                        <button
                          type="button"
                          aria-label="Đưa lên"
                          disabled={submitting || index === 0}
                          onClick={() => handleMoveProduct(product.id, "up")}
                          className="flex flex-1 items-center justify-center bg-brand-700 text-white disabled:opacity-25"
                        >
                          <ArrowUp className="h-5 w-5" strokeWidth={2.5} />
                        </button>
                        <button
                          type="button"
                          aria-label="Đưa xuống"
                          disabled={
                            submitting || index >= visibleProducts.length - 1
                          }
                          onClick={() => handleMoveProduct(product.id, "down")}
                          className="flex flex-1 items-center justify-center bg-slate-200 text-slate-700 disabled:opacity-25"
                        >
                          <ArrowDown className="h-5 w-5" strokeWidth={2.5} />
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="flex min-w-0 flex-1 flex-col">
                      <button
                        type="button"
                        aria-label={`Thêm ${product.name}`}
                        disabled={submitting}
                        onClick={() => {
                          if (bookLow) {
                            showToast(
                              `“${product.name}” sổ tồn thấp — vẫn bán được. Nhớ nhập hàng / kiểm kho sau.`,
                              "info"
                            );
                          }
                          changeQty(product.id, 1);
                        }}
                        className="flex w-full flex-1 flex-col items-start px-3 pb-2 pt-2.5 text-left active:bg-brand-50 disabled:opacity-60"
                      >
                        <p className="line-clamp-2 w-full pr-8 text-base font-bold leading-snug text-slate-900">
                          {product.name}
                        </p>
                        <p className="money mt-auto pt-1 text-base font-extrabold leading-tight text-brand-700">
                          <Money amount={price} />
                          {selectedUnit?.label ? (
                            <span className="ml-0.5 text-xs font-semibold text-slate-400">
                              /{selectedUnit.label}
                            </span>
                          ) : null}
                        </p>
                        <p
                          className={cn(
                            "mt-0.5 pr-11 text-xs font-semibold leading-tight",
                            bookLow || stockLow
                              ? "text-amber-700"
                              : "text-slate-400"
                          )}
                        >
                          {bookLow
                            ? recipeItem && recipeGap?.name
                              ? `${recipeGap.name} sổ còn ${recipeGap.have} · vẫn bán`
                              : "Sổ hết · vẫn bán"
                            : stockLabel != null
                              ? `Còn ${stockLabel}`
                              : "\u00a0"}
                        </p>
                      </button>
                      {multiUnit ? (
                        <div className="flex flex-wrap gap-1 px-2 pb-2 pr-12">
                          {sellableUnits.map((unit) => (
                            <button
                              key={unit.id}
                              type="button"
                              onClick={() => pickSellUnit(product.id, unit.id)}
                              className={cn(
                                "h-10 min-w-[2.75rem] rounded-xl px-2.5 text-sm font-bold ring-1",
                                unit.id === unitId
                                  ? "bg-brand-700 text-white ring-brand-700"
                                  : "bg-slate-50 text-slate-600 ring-slate-200"
                              )}
                            >
                              {unit.label}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {active ? (
                        <>
                          <span
                            className="money pointer-events-none absolute right-2 top-2 flex h-7 min-w-[1.75rem] items-center justify-center rounded-full bg-brand-700 px-2 text-sm font-extrabold text-white shadow-sm"
                            aria-label={`Đã chọn ${qty}`}
                          >
                            {qty}
                          </span>
                          <button
                            type="button"
                            aria-label={`Bớt ${product.name}`}
                            disabled={submitting}
                            onClick={() => changeQty(product.id, -1)}
                            className="absolute bottom-1.5 right-1.5 flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-700 ring-1 ring-slate-200 active:bg-slate-200 disabled:opacity-40"
                          >
                            <Minus className="h-5 w-5" strokeWidth={2.5} />
                          </button>
                        </>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
      </div>

      {!loading && products.length === 0 ? (
        <EmptyState
          title="Chưa có món bán"
          description="Nhờ quản lý thêm món ở mục Món."
        />
      ) : null}

      {!loading && products.length > 0 && visibleProducts.length === 0 ? (
        <EmptyState
          title="Nhóm trống"
          description="Chọn nhóm khác ở phía trên."
        />
      ) : null}

      <button
        type="button"
        onClick={() => setShowHistory((v) => !v)}
        className="touch-btn mt-3 h-11 w-full bg-white text-sm font-semibold text-slate-600 ring-1 ring-slate-200"
      >
        {showHistory
          ? "Ẩn lịch sử"
          : canDeleteSales
            ? "Lịch sử bán hôm nay"
            : "Lịch sử vừa thu"}
      </button>

      {showHistory ? (
        <div className="mb-36 mt-3 space-y-2">
          {myRecent.length === 0 ? (
            <EmptyState title="Chưa có khoản thu" description="Thu món sẽ hiện ở đây." />
          ) : (
            myRecent.map((row) => {
              const ms = row.timestamp?.toMillis?.() ?? 0;
              const timeLabel = ms
                ? new Date(ms).toLocaleString("vi-VN", {
                    day: "2-digit",
                    month: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })
                : "—";
              const isCk = row.paymentMethod === "banking";
              return (
                <div
                  key={row.id}
                  className="flex items-center justify-between gap-2 rounded-2xl bg-white px-3 py-3 ring-1 ring-slate-100"
                >
                  <div className="min-w-0">
                    <p className="money text-lg font-extrabold text-emerald-700">
                      {formatCurrency(row.amount)}
                    </p>
                    <p className="truncate text-sm font-semibold text-slate-800">
                      {row.note || "Thu"}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {timeLabel}
                      {" · "}
                      <span
                        className={
                          isCk
                            ? "font-bold text-brand-700"
                            : "font-bold text-emerald-700"
                        }
                      >
                        {isCk ? "CK" : "TM"}
                      </span>
                      {canDeleteSales ? (
                        <>
                          {" · "}
                          <span className="font-semibold text-slate-600">
                            {formatActorLabel(row)}
                          </span>
                        </>
                      ) : null}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {canDeleteSales ? (
                      <button
                        type="button"
                        aria-label="Xóa khoản thu"
                        disabled={deletingId === row.id}
                        onClick={() => handleDeleteSale(row)}
                        className="touch-btn h-11 w-11 bg-rose-50 p-0 text-rose-700 ring-1 ring-rose-100 disabled:opacity-50"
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
              );
            })
          )}
          {canDeleteSales ? (
            <Link
              href="/manager/sales"
              className="touch-btn mt-1 h-11 w-full bg-brand-50 text-sm font-bold text-brand-800"
            >
              Sổ món đã bán →
            </Link>
          ) : (
            <p className="pt-1 text-center text-xs text-slate-400">
              {formatActorLabel({
                createdByName: displayName,
                createdByUsername: profile?.username,
              })}
            </p>
          )}
        </div>
      ) : (
        <div className="h-32" aria-hidden />
      )}

      {/* Thanh thu — thumb zone */}
      <div className="fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] z-[45] border-t border-slate-200/90 bg-white/95 px-3 py-2 shadow-[0_-8px_24px_rgb(15_23_42_/_0.08)] backdrop-blur-xl">
        <div className="mx-auto max-w-lg space-y-2">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <p className="money min-w-0 truncate text-3xl font-extrabold leading-none tracking-tight text-slate-900">
              <Money amount={total} />
            </p>
            {totalQty > 0 ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowCart(true)}
                  className="flex h-11 items-center gap-1.5 rounded-xl bg-brand-50 px-3 text-sm font-bold text-brand-800 ring-1 ring-brand-200 active:scale-95"
                >
                  <ShoppingBag className="h-4 w-4" aria-hidden />
                  {totalQty} phần
                </button>
                <button
                  type="button"
                  aria-label="Xóa hết món đã chọn"
                  disabled={submitting}
                  onClick={clearCart}
                  className="flex h-11 w-11 items-center justify-center rounded-xl bg-rose-50 text-rose-700 ring-1 ring-rose-100 active:scale-95 disabled:opacity-40"
                >
                  <X className="h-5 w-5" aria-hidden />
                </button>
              </div>
            ) : (
              <p className="shrink-0 text-sm font-bold text-slate-400">
                Chạm món để thêm
              </p>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              disabled={submitting || totalQty === 0}
              onClick={() => recordSale("cash")}
              className="touch-btn h-14 flex-col gap-0.5 bg-emerald-600 text-xs font-bold text-white shadow-[inset_0_1px_0_rgb(255_255_255_/_0.18)] disabled:opacity-35"
            >
              {submitting ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <>
                  <Banknote className="h-5 w-5" aria-hidden />
                  Tiền mặt
                </>
              )}
            </button>
            <button
              type="button"
              disabled={submitting || totalQty === 0}
              onClick={() => recordSale("banking")}
              className="touch-btn h-14 flex-col gap-0.5 bg-brand-700 text-xs font-bold text-white shadow-[inset_0_1px_0_rgb(255_255_255_/_0.18)] disabled:opacity-35"
            >
              {submitting ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <>
                  <Smartphone className="h-5 w-5" aria-hidden />
                  CK
                </>
              )}
            </button>
            <button
              type="button"
              disabled={submitting || totalQty === 0}
              onClick={() => {
                prefetchVietQrImage(qrUrl);
                setShowQr(true);
              }}
              className="touch-btn h-14 flex-col gap-0.5 bg-brand-50 text-xs font-bold text-brand-900 ring-1 ring-brand-700/15 disabled:opacity-35"
            >
              <QrCode className="h-5 w-5" aria-hidden />
              QR
            </button>
          </div>
        </div>
      </div>

      <BottomSheet
        open={showCart && totalQty > 0}
        onClose={() => setShowCart(false)}
        title={`Món đã chọn · ${totalQty} phần`}
        subtitle={formatCurrency(total)}
        lookMoney
        labelledBy="employee-cart-title"
        footer={
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={clearCart}
              className="touch-btn h-12 gap-1.5 bg-rose-50 text-sm font-bold text-rose-700 ring-1 ring-rose-100"
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              Xóa hết
            </button>
            <button
              type="button"
              onClick={() => setShowCart(false)}
              className="touch-btn h-12 bg-brand-700 text-sm font-bold text-white"
            >
              Xong
            </button>
          </div>
        }
      >
        <div className="space-y-2">
          {cartItems.map((item) => {
            const sellableUnits = getSellableUnits(item.product);
            const showUnitPicker =
              Boolean(item.product?.packaging?.enabled) &&
              sellableUnits.length > 1;
            return (
              <div
                key={item.productId}
                className="rounded-2xl bg-white px-3 py-2.5 ring-1 ring-slate-200"
              >
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-base font-bold leading-snug text-slate-900">
                      {item.name}
                    </p>
                    <p className="money text-sm font-extrabold text-brand-700">
                      <Money amount={item.lineRevenue} />
                      {!showUnitPicker && item.unitLabel ? (
                        <span className="ml-1 text-xs font-semibold text-slate-400">
                          · {item.unitLabel}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Bớt ${item.name}`}
                      onClick={() => changeQty(item.productId, -1)}
                      className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-700 active:bg-slate-200"
                    >
                      <Minus className="h-5 w-5" strokeWidth={2.5} />
                    </button>
                    <span className="money w-8 text-center text-lg font-extrabold text-slate-900">
                      {item.qty}
                    </span>
                    <button
                      type="button"
                      aria-label={`Thêm ${item.name}`}
                      onClick={() => changeQty(item.productId, 1)}
                      className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-700 text-white active:bg-brand-800"
                    >
                      <Plus className="h-5 w-5" strokeWidth={2.5} />
                    </button>
                  </div>
                </div>
                {showUnitPicker ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {sellableUnits.map((unit) => (
                      <button
                        key={unit.id}
                        type="button"
                        onClick={() => setCartUnit(item.productId, unit.id)}
                        className={cn(
                          "h-10 min-w-[3rem] rounded-xl px-3 text-sm font-bold ring-1",
                          unit.id === item.unitId
                            ? "bg-brand-700 text-white ring-brand-700"
                            : "bg-white text-slate-600 ring-slate-200"
                        )}
                      >
                        {unit.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </BottomSheet>

      <BottomSheet
        open={showQr}
        onClose={() => setShowQr(false)}
        title="Đưa QR cho khách"
        subtitle={formatCurrency(total)}
        lookMoney
        labelledBy="employee-qr-title"
        footer={
          <div className="space-y-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => recordSale("banking")}
              className="touch-btn h-14 w-full bg-emerald-600 text-base font-bold text-white"
            >
              {submitting ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                "Đã nhận — ghi thu"
              )}
            </button>
            <button
              type="button"
              onClick={() => setShowQr(false)}
              className="touch-btn h-12 w-full bg-slate-100 text-slate-700"
            >
              Quay lại
            </button>
          </div>
        }
      >
        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={qrUrl}
            alt="VietQR chuyển khoản"
            width={360}
            height={360}
            decoding="async"
            fetchPriority="high"
            className="mx-auto h-auto w-full max-w-[340px]"
          />
        </div>
      </BottomSheet>
    </AppShell>
  );
}
