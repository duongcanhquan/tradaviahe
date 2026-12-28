'use client';

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { vi } from "date-fns/locale";
import { doc, serverTimestamp, updateDoc } from "firebase/firestore";
import {
  ClipboardList,
  Download,
  History,
  Loader2,
  PackageMinus,
  Pencil,
  Plus,
  Save,
  Trash2,
} from "lucide-react";
import AppShell from "@/components/AppShell";
import PeriodPresetBar from "@/components/PeriodPresetBar";
import ProtectedRoute from "@/components/ProtectedRoute";
import { Money, MetricTile, StatCard } from "@/components/StatusBadges";
import { useAuth } from "@/context/AuthContext";
import { useToast } from "@/components/Toast";
import {
  BottomSheet,
  ChipRow,
  EmptyState,
  FieldLabel,
  FilterChip,
  SectionHeader,
} from "@/components/ui/MobileUI";
import {
  receiveInventoryPaid,
  receiveVoidBlockedByStock,
  releaseInventoryReceiveMoney,
  voidInventoryReceive,
} from "@/lib/expenses";
import {
  fundSourceLabel,
  listProductReceiveHistory,
  paymentMethodLabel,
  summarizeProductReceiveHistory,
} from "@/lib/inventoryReceiveHistory";
import {
  readTransactionsInRange,
  subscribeWhere,
} from "@/lib/liveCollection";
import { activePreset, presetRange, rowInDateRange } from "@/lib/dateRange";
import { db } from "@/lib/firebase";
import { CAPITAL_COLLECTION } from "@/lib/shareholderCapital";
import {
  buildIngredientPackUnits,
  catalogReceiveUnitPrice,
  defaultIngredientPackHint,
  deriveReceiveCostUpdate,
  findUnit,
  largestPackUnit,
  normalizeProductUnits,
  receiveUnitChoices,
  receiveUnitNeedsPackFactor,
  withReceivePack,
  applyCatalogPricesToUnits,
} from "@/lib/packaging";
import {
  COST_MODE,
  PRODUCT_KIND,
  PRODUCT_UNITS,
  createProduct,
  deleteProduct,
  isSellable,
  recomputeRecipeCosts,
  patchCachedProducts,
  refreshProducts,
  removeCachedProduct,
  subscribeProducts,
  setProductInStock,
  updateProduct,
  zeroRecipeProductStocks,
} from "@/lib/products";
import { isInventoryReceivable, productUsesRecipe } from "@/lib/recipe";
import {
  DEFAULT_PRODUCT_GROUPS,
  ensureDefaultProductGroups,
  subscribeProductGroups,
} from "@/lib/productGroups";
import {
  downloadInventoryCsv,
  openInventoryPdf,
} from "@/lib/inventoryExport";
import { lineStockCostValue, summarizeInventory } from "@/lib/stock";
import {
  buildStocktakeLine,
  isStocktakeTarget,
  summarizeStocktake,
} from "@/lib/stocktake";
import { commitStocktake } from "@/lib/stocktakeWrite";
import { firestoreErrorMessage } from "@/lib/firestoreErrors";
import { cn, formatCurrency, todayInputValue } from "@/lib/utils";

/** Parse số tiền/giá nhập — giữ thập phân (0.5), bỏ khoảng trắng. */
function parseUnitCostInput(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/\s/g, "")
    .replace(/,/g, ".");
  if (!cleaned) return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function formatUnitCount(value) {
  const rounded = Math.round((Number(value) || 0) * 100) / 100;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toLocaleString("vi-VN", { maximumFractionDigits: 2 });
}

function resolvePackPayload({
  packEnabled,
  packLabel,
  packFactor,
  unit,
  cost,
  canSell = false,
  sellPrice = 0,
}) {
  if (!packEnabled) return {};
  const factor = Math.max(0, Math.round(Number(packFactor) || 0));
  if (factor < 2) {
    throw new Error("Nhập hệ số kiện (vd 24 chai / thùng, 30 gói / thùng)");
  }
  const base = String(unit || "gói").trim() || "gói";
  const pack = String(packLabel || "thùng").trim() || "thùng";
  if (base.toLowerCase() === pack.toLowerCase()) {
    throw new Error("Đơn vị gốc phải khác kiện nhập (vd gốc chai, kiện thùng)");
  }
  return buildIngredientPackUnits({
    baseUnit: base,
    packLabel: pack,
    packFactor: factor,
    baseCost: cost,
    canSell,
    sellPrice,
  });
}

function isRecipeFinished(product) {
  return productUsesRecipe(product);
}

function catalogChoices(groups) {
  const list = groups?.length ? groups : DEFAULT_PRODUCT_GROUPS;
  return [
    {
      key: "ingredient",
      label: "Nguyên liệu",
      kind: PRODUCT_KIND.INGREDIENT,
      groupId: "",
    },
    ...list.map((g) => ({
      key: g.id,
      label: g.name,
      kind: PRODUCT_KIND.FINISHED,
      groupId: g.id,
    })),
  ];
}

function choiceIsActive(choice, kind, groupId) {
  if (choice.kind === PRODUCT_KIND.INGREDIENT) {
    return kind === PRODUCT_KIND.INGREDIENT;
  }
  return kind === PRODUCT_KIND.FINISHED && groupId === choice.groupId;
}

function stockLine(product) {
  const qty = Number(product.inStock) || 0;
  const base = product.packaging?.baseUnit || product.unit || "đv";
  const pack = largestPackUnit(product);
  if (!pack) return `${formatUnitCount(qty)} ${base}`;
  return `${formatUnitCount(qty)} ${base} ≈ ${formatUnitCount(qty / pack.factor)} ${pack.label}`;
}

function formatReceiveHistoryTime(row) {
  if (row?.dateMs) {
    try {
      return format(new Date(row.dateMs), "HH:mm · dd/MM/yyyy", { locale: vi });
    } catch {
      /* fall through */
    }
  }
  return row?.businessDate || "—";
}

const emptyForm = (kind = "") => {
  const isFin = kind === PRODUCT_KIND.FINISHED;
  const isIng = kind === PRODUCT_KIND.INGREDIENT;
  const unit = isFin ? "chai" : "g";
  const hint = defaultIngredientPackHint(unit);
  return {
    kind: isFin
      ? PRODUCT_KIND.FINISHED
      : isIng
        ? PRODUCT_KIND.INGREDIENT
        : "",
    name: "",
    unit,
    inStock: "",
    cost: "",
    price: "",
    groupId: "",
    packEnabled: false,
    packLabel: hint.packLabel,
    packFactor: hint.packFactor,
    receiveQty: "",
    fundSource: "shop",
    payMethod: "cash",
  };
};

function InventoryContent() {
  const { showToast } = useToast();
  const {
    user,
    profile,
    role,
    canChooseInventoryFundSource,
    canManageProducts,
    canSetInventoryCost,
    canStocktake,
    isSuperAdmin,
    canEditStockQty,
  } = useAuth();
  const [products, setProducts] = useState([]);
  const [groups, setGroups] = useState([]);
  const [filter, setFilter] = useState("ingredient"); // all | ingredient | finished
  const [nameQuery, setNameQuery] = useState("");
  const [loading, setLoading] = useState(true);
  /** Phone: không render hết form nhập cùng lúc */
  const [listLimit, setListLimit] = useState(12);

  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [savingAdd, setSavingAdd] = useState(false);
  const [editing, setEditing] = useState(null);
  const [editForm, setEditForm] = useState({
    name: "",
    kind: PRODUCT_KIND.INGREDIENT,
    unit: "g",
    cost: "",
    price: "",
    groupId: "",
    inStock: "",
    packEnabled: false,
    packLabel: "thùng",
    packFactor: "30",
  });
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [stocktakeOn, setStocktakeOn] = useState(false);
  const [stockCounts, setStockCounts] = useState({});
  const [stocktakeNote, setStocktakeNote] = useState("");
  const [onlyMismatch, setOnlyMismatch] = useState(false);
  const [savingTake, setSavingTake] = useState(false);

  /** per product: { addQty, cost, payMethod, fundSource } */
  const [drafts, setDrafts] = useState({});
  const [savingId, setSavingId] = useState(null);
  const [historyTx, setHistoryTx] = useState([]);
  const [capitalEntries, setCapitalEntries] = useState([]);
  const [historyProduct, setHistoryProduct] = useState(null);
  const [voidingId, setVoidingId] = useState(null);
  const [historyFrom, setHistoryFrom] = useState(() => todayInputValue());
  const [historyTo, setHistoryTo] = useState(() => todayInputValue());
  const [historyTick, setHistoryTick] = useState(0);

  useEffect(() => {
    const unsub = subscribeProducts(
      (list) => {
        setProducts(list.filter((p) => p.active !== false));
        setLoading(false);
      },
      (error) => {
        console.error(error);
        showToast("Không tải được hàng hóa", "error");
        setLoading(false);
      }
    );
    return () => unsub();
  }, [showToast]);

  useEffect(() => {
    ensureDefaultProductGroups().catch(() => {});
    const unsub = subscribeProductGroups(
      (list) => setGroups(list.filter((g) => g.active !== false)),
      () => setGroups([])
    );
    return () => unsub();
  }, []);

  useEffect(() => {
    const productId = historyProduct?.id;
    if (!productId) {
      setHistoryTx([]);
      setCapitalEntries([]);
      return undefined;
    }
    let cancelled = false;
    readTransactionsInRange(historyFrom, historyTo)
      .then((rows) => {
        if (!cancelled) {
          setHistoryTx(rows.filter((row) => row.productId === productId));
        }
      })
      .catch(() => {
        if (!cancelled) setHistoryTx([]);
      });
    const unsubTx = () => {
      cancelled = true;
    };
    const unsubCap = subscribeWhere(
      CAPITAL_COLLECTION,
      "productId",
      productId,
      (rows) =>
        setCapitalEntries(
          rows.filter((row) => rowInDateRange(row, historyFrom, historyTo))
        ),
      () => setCapitalEntries([])
    );
    return () => {
      unsubTx();
      unsubCap();
    };
  }, [historyProduct?.id, historyFrom, historyTo, historyTick]);

  const productReceiveHistory = useMemo(() => {
    if (!historyProduct?.id) return [];
    return listProductReceiveHistory(historyProduct.id, {
      transactions: historyTx,
      capitalEntries,
    });
  }, [historyProduct, historyTx, capitalEntries]);

  const productReceiveSummary = useMemo(
    () => summarizeProductReceiveHistory(productReceiveHistory),
    [productReceiveHistory]
  );

  const visible = useMemo(() => {
    const q = nameQuery.trim().toLowerCase();
    // Chỉ NL + thành phẩm nhập — ẩn món POS công thức (bát mì…)
    let list = products.filter(isInventoryReceivable);
    if (filter === "ingredient") {
      list = list.filter((p) => p.kind === PRODUCT_KIND.INGREDIENT);
    } else if (filter === "finished") {
      list = list.filter((p) => p.kind === PRODUCT_KIND.FINISHED);
    }
    if (!q) return list;
    return list.filter((p) => String(p.name || "").toLowerCase().includes(q));
  }, [products, filter, nameQuery]);

  useEffect(() => {
    setListLimit(12);
  }, [filter, nameQuery]);

  const visiblePage = useMemo(
    () => visible.slice(0, listLimit),
    [visible, listLimit]
  );

  const stocktakeAllLines = useMemo(
    () =>
      visible
        .filter(isStocktakeTarget)
        .map((p) => buildStocktakeLine(p, stockCounts[p.id])),
    [visible, stockCounts]
  );

  const stocktakeRows = useMemo(
    () =>
      stocktakeAllLines.filter(
        (line) => !onlyMismatch || (!line.skipped && line.delta !== 0)
      ),
    [stocktakeAllLines, onlyMismatch]
  );

  const stocktakeSummary = useMemo(
    () => summarizeStocktake(stocktakeAllLines),
    [stocktakeAllLines]
  );

  const inventorySummary = useMemo(
    () => summarizeInventory(visible),
    [visible]
  );

  const allInventorySummary = useMemo(
    () => summarizeInventory(products),
    [products]
  );

  const setDraft = (id, patch) => {
    setDrafts((prev) => ({
      ...prev,
      [id]: {
        addQty: "",
        cost: "",
        payMethod: "cash",
        fundSource: "shop",
        ...prev[id],
        ...patch,
      },
    }));
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    if (
      form.kind !== PRODUCT_KIND.INGREDIENT &&
      form.kind !== PRODUCT_KIND.FINISHED
    ) {
      showToast("Chọn loại: nguyên liệu, đồ ăn, nước uống hoặc đồ dùng", "error");
      return;
    }
    if (!form.name.trim()) {
      showToast("Nhập tên hàng", "error");
      return;
    }
    const nameKey = String(form.name || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
    const dup = products.find(
      (p) =>
        p.active !== false &&
        String(p.name || "")
          .trim()
          .toLowerCase()
          .replace(/\s+/g, " ") === nameKey
    );
    if (dup) {
      showToast(
        `Đã có “${dup.name}” trong danh mục — tìm và nhập trên hàng đó, đừng tạo trùng`,
        "error"
      );
      setShowAdd(false);
      setNameQuery(dup.name);
      return;
    }
    const isFin = form.kind === PRODUCT_KIND.FINISHED;
    if (isFin && !String(form.groupId || "").trim()) {
      showToast("Chọn loại: nguyên liệu, đồ ăn, nước uống hoặc đồ dùng", "error");
      return;
    }
    const sellPrice = isFin ? parseUnitCostInput(form.price) : 0;
    if (isFin && sellPrice <= 0) {
      showToast("Thành phẩm cần giá bán (POS)", "error");
      return;
    }
    const packOn = Boolean(form.packEnabled);
    const factor = packOn
      ? Math.max(0, Math.round(Number(form.packFactor) || 0))
      : 1;
    const receiveQty = Number(form.receiveQty) || 0;
    const receivePrice = parseUnitCostInput(form.cost);
    const baseCost =
      packOn && factor > 0 ? receivePrice / factor : receivePrice;

    if (receiveQty > 0) {
      if (receivePrice <= 0) {
        showToast("Nhập giá > 0 để trừ quỹ khi cộng tồn lần đầu", "error");
        return;
      }
      if (packOn && factor < 2) {
        showToast("Nhập số lẻ trong 1 kiện (vd 24 chai, 30 gói)", "error");
        return;
      }
    }

    const fundSource =
      canChooseInventoryFundSource && form.fundSource === "capital"
        ? "capital"
        : "shop";
    const payMethod = form.payMethod === "banking" ? "banking" : "cash";

    setSavingAdd(true);
    try {
      const pack = resolvePackPayload({
        packEnabled: packOn,
        packLabel: form.packLabel,
        packFactor: form.packFactor,
        unit: form.unit,
        cost: baseCost,
        canSell: isFin,
        sellPrice,
      });
      const name = form.name.trim();
      const productId = await createProduct({
        name,
        kind: isFin ? PRODUCT_KIND.FINISHED : PRODUCT_KIND.INGREDIENT,
        unit: form.unit || (isFin ? "chai" : "g"),
        inStock: 0,
        cost: baseCost,
        costMode: COST_MODE.MANUAL,
        price: sellPrice,
        groupId: isFin ? form.groupId : null,
        recipe: [],
        active: true,
        ...pack,
      });

      if (receiveQty > 0) {
        const created = {
          id: productId,
          name,
          kind: isFin ? PRODUCT_KIND.FINISHED : PRODUCT_KIND.INGREDIENT,
          unit: form.unit || (isFin ? "chai" : "g"),
          inStock: 0,
          cost: baseCost,
          costMode: COST_MODE.MANUAL,
          price: sellPrice,
          ...pack,
        };
        const { product: ready, unitId } = withReceivePack(created, {
          unitLabel: packOn ? form.packLabel || "thùng" : created.unit,
          packFactor: packOn ? factor : 1,
        });
        const result = await receiveInventoryPaid({
          fundSource,
          product: ready,
          addQty: receiveQty,
          unitId,
          unitCost: receivePrice,
          paymentMethod: payMethod,
          updateCost: true,
          user,
          profile,
        });
        await recomputeRecipeCosts(products);
        if (ready?.id && result?.after != null) {
          patchCachedProducts({
            [ready.id]: {
              inStock: result.after,
              cost: result.baseUnitCost ?? ready.cost,
            },
          });
        }
        const via = result.paymentMethod === "banking" ? "CK" : "TM";
        const fundLabel =
          result.fundSource === "capital" ? "quỹ đầu tư" : "quỹ cửa hàng";
        showToast(
          `Đã thêm “${name}” · +${result.qty} · trừ ${fundLabel} ${via} ${formatCurrency(result.amount)}`,
          "success"
        );
      } else {
        showToast(
          `Đã thêm “${name}” · tồn 0 · nhập số lượng bên dưới để cộng tồn + trừ quỹ`,
          "success"
        );
      }
      setForm(emptyForm());
      setShowAdd(false);
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Thêm nguyên liệu thất bại", "error");
    } finally {
      setSavingAdd(false);
    }
  };

  const openEditProduct = (product) => {
    // Món pha (Trứng luộc, mì…) — không sửa ở Kho kẻo mất CT trừ NL
    if (productUsesRecipe(product)) {
      showToast(
        `“${product.name}” là món pha — sửa công thức ở Danh mục món (POS)`,
        "info"
      );
      return;
    }
    setShowAdd(false);
    setStocktakeOn(false);
    setEditing(product);
    const pack = largestPackUnit(product);
    setEditForm({
      name: product.name || "",
      kind:
        product.kind === PRODUCT_KIND.FINISHED
          ? PRODUCT_KIND.FINISHED
          : PRODUCT_KIND.INGREDIENT,
      unit: product.unit || "g",
      cost:
        product.cost != null && product.cost !== ""
          ? String(product.cost)
          : "",
      inStock:
        product.inStock != null ? String(product.inStock) : "0",
      price:
        product.price != null && product.price !== ""
          ? String(product.price)
          : "",
      groupId: product.groupId || "",
      packEnabled: Boolean(pack),
      packLabel: pack?.label || defaultIngredientPackHint(product.unit).packLabel,
      packFactor: pack
        ? String(pack.factor)
        : defaultIngredientPackHint(product.unit).packFactor,
    });
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editing?.id) return;
    if (!editForm.name.trim()) {
      showToast("Nhập tên hàng", "error");
      return;
    }
    const isFin = editForm.kind === PRODUCT_KIND.FINISHED;
    if (isFin && !String(editForm.groupId || "").trim()) {
      showToast("Chọn loại: nguyên liệu, đồ ăn, nước uống hoặc đồ dùng", "error");
      return;
    }
    const sellPrice = parseUnitCostInput(editForm.price);
    if (isFin && sellPrice <= 0) {
      showToast("Thành phẩm cần giá bán (POS)", "error");
      return;
    }
    if (isRecipeFinished(editing)) {
      const ok = window.confirm(
        `“${editing.name}” đang có công thức (trừ NL lúc bán). Lưu trên kho sẽ đổi thành hàng nhập — tồn trừ khi bán, bỏ CT. Tiếp tục?`
      );
      if (!ok) return;
    }
    setSavingEdit(true);
    const roleHint = role || profile?.role || "?";
    let stockSaved = false;
    const stockQty = canEditStockQty
      ? Math.max(0, Number(editForm.inStock) || 0)
      : null;
    try {
      // 1) Ghi tồn riêng trước — thành công là đủ nếu chỉ cần đổi SL (vd Comy)
      if (stockQty != null) {
        await setProductInStock(editing.id, stockQty);
        stockSaved = true;
      }

      const baseCost = canSetInventoryCost
        ? parseUnitCostInput(editForm.cost)
        : Number(editing.cost) || 0;

      // Giữ kiện đang có trên sổ nếu bật kiện — tránh rebuild lỗi / mất giá thùng
      let packaging = { enabled: false };
      let units = [];
      if (editForm.packEnabled) {
        if (
          editing.packaging?.enabled &&
          Array.isArray(editing.units) &&
          editing.units.length
        ) {
          packaging = {
            enabled: true,
            baseUnit:
              String(
                editing.packaging?.baseUnit || editForm.unit || "gói"
              ).trim() || "gói",
          };
          units = applyCatalogPricesToUnits(editing.units, {
            cost: baseCost,
            price: sellPrice,
            previousPrice: Number(editing.price) || 0,
          });
        } else {
          const pack = resolvePackPayload({
            packEnabled: true,
            packLabel: editForm.packLabel,
            packFactor: editForm.packFactor,
            unit: editForm.unit,
            cost: baseCost,
            canSell: isFin,
            sellPrice,
          });
          packaging = pack.packaging || { enabled: true };
          units = pack.units || [];
        }
      }

      const payload = {
        name: editForm.name.trim(),
        kind: isFin ? PRODUCT_KIND.FINISHED : PRODUCT_KIND.INGREDIENT,
        unit: editForm.unit || (isFin ? "chai" : "g"),
        cost: baseCost,
        costMode: COST_MODE.MANUAL,
        price: sellPrice,
        groupId: isFin ? editForm.groupId : null,
        recipe: [],
        active: editing.active !== false,
        packaging,
        units,
      };
      await updateProduct(editing.id, payload);
      try {
        await recomputeRecipeCosts(products);
      } catch (recomputeErr) {
        console.warn("recomputeRecipeCosts", recomputeErr);
      }
      showToast(isFin ? "Đã sửa thành phẩm" : "Đã sửa nguyên liệu", "success");
      setEditing(null);
    } catch (error) {
      console.error(error);
      if (stockSaved) {
        showToast(
          `Đã lưu tồn = ${stockQty}. Phần khác lỗi: ${firestoreErrorMessage(
            error,
            error?.message || "không rõ"
          )}`,
          "info"
        );
        setEditing(null);
        return;
      }
      showToast(
        firestoreErrorMessage(
          error,
          `Sửa thất bại (role: ${roleHint}) — đăng xuất rồi đăng nhập lại`
        ),
        "error"
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteProduct = async (product) => {
    if (!isSuperAdmin || !product?.id) return;
    const used = products.some(
      (p) =>
        p.id !== product.id &&
        p.costMode === COST_MODE.RECIPE &&
        Array.isArray(p.recipe) &&
        p.recipe.some((l) => l.productId === product.id)
    );
    const ok = window.confirm(
      used
        ? `“${product.name}” đang dùng trong công thức. Xóa sẽ làm cost lệch — vẫn xóa?`
        : `Xóa “${product.name}” khỏi kho?`
    );
    if (!ok) return;
    setDeletingId(product.id);
    try {
      await deleteProduct(product.id);
      await recomputeRecipeCosts(
        products.filter((p) => p.id !== product.id)
      );
      if (editing?.id === product.id) setEditing(null);
      showToast("Đã xóa nguyên liệu", "info");
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Xóa thất bại", "error");
    } finally {
      setDeletingId(null);
    }
  };

  const handleReceive = async (product) => {
    if (productUsesRecipe(product)) {
      showToast(
        "Món công thức POS không nhập kho — nhập nguyên liệu / thành phẩm mua về",
        "error"
      );
      return;
    }
    const d = drafts[product.id] || {};
    const addQty = Number(d.addQty) || 0;
    const choices = receiveUnitChoices(product);
    const unitIdRaw = String(d.unitId || "").trim();
    if (addQty > 0 && !unitIdRaw) {
      showToast("Chọn đơn vị nhập (lẻ / thùng / kiện) — không để trống", "error");
      return;
    }
    const picked = choices.find((u) => u.id === unitIdRaw);
    if (addQty > 0 && !picked) {
      showToast("Chọn đơn vị nhập hợp lệ", "error");
      return;
    }
    const isPack = receiveUnitNeedsPackFactor(picked);
    const typedFactor = Math.round(Number(d.packFactor) || 0);
    const factor = isPack ? typedFactor : 1;
    if (addQty > 0 && isPack && factor < 2) {
      showToast(
        `Nhập 1 ${picked?.label || "kiện"} = bao nhiêu ${
          product.packaging?.baseUnit || product.unit || "đv"
        } (vd 24, 30) — không để trống`,
        "error"
      );
      return;
    }
    const { product: ready, unitId } = withReceivePack(product, {
      unitLabel: picked?.label,
      packFactor: factor,
    });
    const selectedUnit = findUnit(ready, unitId) || picked;
    const hasCost =
      canSetInventoryCost &&
      d.cost !== undefined &&
      String(d.cost).trim() !== "";
    const catalogCost = catalogReceiveUnitPrice(product, selectedUnit);
    const nextCost = hasCost ? parseUnitCostInput(d.cost) : catalogCost;
    const payMethod = d.payMethod === "banking" ? "banking" : "cash";
    const fundSource =
      canChooseInventoryFundSource && d.fundSource === "capital"
        ? "capital"
        : "shop";

    if (addQty <= 0) {
      if (!canSetInventoryCost || !hasCost) {
        showToast(
          canSetInventoryCost
            ? "Nhập số lượng nhập thêm hoặc giá nhập mới"
            : "Nhập số lượng để nhập hàng",
          "error"
        );
        return;
      }
    }

    if (addQty > 0 && nextCost <= 0) {
      showToast(
        canSetInventoryCost
          ? "Nhập giá nhập > 0 để trừ quỹ (TM/CK)"
          : "Chưa có giá vốn trên sổ — nhờ Chủ đầu tư / Super Admin ghi giá trước",
        "error"
      );
      return;
    }

    if (addQty > 0 && !selectedUnit) {
      showToast("Đơn vị nhập không hợp lệ", "error");
      return;
    }

    setSavingId(product.id);
    try {
      if (addQty > 0) {
        const result = await receiveInventoryPaid({
          fundSource,
          product: ready,
          addQty,
          unitId: selectedUnit?.id,
          unitCost: nextCost,
          paymentMethod: payMethod,
          updateCost: true, // WAC / giá vốn BQ always
          user,
          profile,
        });
        await recomputeRecipeCosts(products);
        if (ready?.id && result?.after != null) {
          patchCachedProducts({
            [ready.id]: {
              inStock: result.after,
              cost: result.baseUnitCost ?? ready.cost,
            },
          });
        }
        const via = result.paymentMethod === "banking" ? "CK" : "TM";
        const fundLabel =
          result.fundSource === "capital" ? "quỹ đầu tư" : "quỹ cửa hàng";
        showToast(
          `Đã nhập +${result.qty} · trừ ${fundLabel} ${via} ${formatCurrency(result.amount)}` +
            (result.baseUnitCost != null
              ? result.costMethod === "wac"
                ? ` · Giá vốn BQ ${formatCurrency(result.baseUnitCost)}`
                : ` · Giá vốn ${formatCurrency(result.baseUnitCost)}`
              : ""),
          "success"
        );
      } else {
        if (!canSetInventoryCost || !hasCost) {
          showToast("Không có quyền chỉ sửa giá vốn", "error");
          return;
        }
        const payload = {
          updatedAt: serverTimestamp(),
        };
        const unitFactor = Math.max(1, Number(selectedUnit?.factor) || 1);
        const baseCost = Math.round(nextCost / unitFactor);
        payload.cost = baseCost;
        payload.costMode = COST_MODE.MANUAL;
        const norm = normalizeProductUnits(product);
        if (norm.enabled && norm.units.length) {
          payload.units = applyCatalogPricesToUnits(norm.units, {
            cost: baseCost,
            price: Number(product.price) || 0,
            previousPrice: Number(product.price) || 0,
          });
          payload.packaging = {
            enabled: true,
            baseUnit: norm.baseUnit,
          };
          payload.unit = norm.baseUnit;
        }
        await updateDoc(doc(db, "products", product.id), payload);
        patchCachedProducts({
          [product.id]: {
            cost: baseCost,
            costMode: COST_MODE.MANUAL,
            ...(payload.units
              ? {
                  units: payload.units,
                  packaging: payload.packaging,
                  unit: payload.unit,
                }
              : {}),
          },
        });
        await recomputeRecipeCosts(products);
        showToast(
          hasCost
            ? `Đã cập nhật giá vốn · ${product.name}`
            : `Đã cập nhật · ${product.name}`,
          "success"
        );
      }
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[product.id];
        return next;
      });
    } catch (error) {
      console.error(error);
      const missing =
        error?.message === "Món không tồn tại" ||
        error?.message === "Món không còn trong kho";
      if (missing) {
        removeCachedProduct(product.id);
        showToast(
          "Món đã bị xóa trên máy chủ. Đã gỡ khỏi danh sách trên máy này.",
          "error"
        );
      } else {
        showToast(error?.message || "Nhập hàng thất bại", "error");
      }
    } finally {
      setSavingId(null);
    }
  };

  const handleStocktake = async () => {
    if (!canStocktake) {
      showToast("Quản lý mới được kiểm kho", "error");
      return;
    }
    if (stocktakeSummary.mismatch > 0 && String(stocktakeNote || "").trim().length < 8) {
      showToast(
        "Có lệch tồn — ghi rõ lý do kiểm kho (ít nhất 8 ký tự)",
        "error"
      );
      return;
    }
    const targets = visible.filter(isStocktakeTarget);
    const ok = window.confirm(
      `Ghi số đếm ${stocktakeSummary.mismatch} món?\n\n` +
        `Thừa ${formatUnitCount(stocktakeSummary.surplusQty)} · Thiếu ${formatUnitCount(stocktakeSummary.shortageQty)}\n\n` +
        `Chỉ đổi số lượng trên sổ kho. Không đổi tiền, không đổi giá vốn.`
    );
    if (!ok) return;
    setSavingTake(true);
    try {
      const result = await commitStocktake({
        products: targets,
        counts: stockCounts,
        note: stocktakeNote,
        user,
        profile,
      });
      patchCachedProducts(
        Object.fromEntries(
          (result.lines || []).map((line) => [
            line.productId,
            { inStock: line.actual },
          ])
        )
      );
      const named = (result.lines || [])
        .slice(0, 4)
        .map((line) => `${line.name}: ${line.actual} ${line.unit}`)
        .join(" · ");
      showToast(
        named
          ? `Đã ghi tồn, không trừ tiền. ${named}`
          : "Đã ghi tồn thực tế, không trừ tiền.",
        "success"
      );
      setStockCounts({});
      setStocktakeNote("");
      setOnlyMismatch(false);
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Kiểm kho thất bại", "error");
    } finally {
      setSavingTake(false);
    }
  };

  const handleVoidReceive = async (row) => {
    if (!isSuperAdmin || !row?.id || voidingId) return;
    const fund = fundSourceLabel(row.fundSource);
    const ok = window.confirm(
      `Hủy phiếu nhập ${formatCurrency(row.amount)}?\n` +
        `+${formatUnitCount(row.receiveQty)} ${row.unit} · ${fund}\n\n` +
        `Tồn sẽ trừ lại, tiền trả về ${fund}, giá vốn được tính lại.\n` +
        `Chỉ dùng khi nhập nhầm món hoặc số tiền.`
    );
    if (!ok) return;
    setVoidingId(row.id);
    try {
      await voidInventoryReceive({
        id: row.id,
        fundSource: row.fundSource,
        role,
      });
      showToast("Đã hủy phiếu. Tồn, quỹ và giá vốn đã đảo.", "success");
      setHistoryTick((n) => n + 1);
    } catch (error) {
      console.error(error);
      if (receiveVoidBlockedByStock(error)) {
        const force = window.confirm(
          `${error.message}\n\n` +
            `Vẫn xóa phiếu ${formatCurrency(row.amount)}? Tiền trả về quỹ, giá vốn về trước phiếu,\n` +
            `tồn trừ phần còn lại (tối đa ${formatUnitCount(row.receiveQty)} ${row.unit}, không âm).`
        );
        if (force) {
          try {
            const released = await releaseInventoryReceiveMoney({
              id: row.id,
              fundSource: row.fundSource,
              role,
            });
            showToast(
              released?.removeQty > 0
                ? `Đã xóa phiếu · tồn −${formatUnitCount(released.removeQty)} · tiền về quỹ.`
                : "Đã xóa phiếu, tiền về quỹ. Tồn đã hết từ trước.",
              "success"
            );
            setHistoryTick((n) => n + 1);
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
      showToast(error?.message || "Không hủy được phiếu", "error");
    } finally {
      setVoidingId(null);
    }
  };

  const handleZeroRecipeStocks = async () => {
    if (!isSuperAdmin) return;
    const ghost = products.filter(
      (p) => productUsesRecipe(p) && (Number(p.inStock) || 0) !== 0
    );
    if (!ghost.length) {
      showToast("Không có món CT nào còn tồn ảo", "info");
      return;
    }
    const ok = window.confirm(
      `Đưa tồn về 0 cho ${ghost.length} món công thức?\n\n` +
        ghost
          .slice(0, 8)
          .map((p) => `• ${p.name}: ${p.inStock}`)
          .join("\n") +
        (ghost.length > 8 ? `\n… (+${ghost.length - 8})` : "") +
        `\n\nMón nấu không nhập kho — tồn chỉ trừ NL/thành phẩm trong CT.`
    );
    if (!ok) return;
    try {
      const n = await zeroRecipeProductStocks(products);
      showToast(`Đã xóa tồn ảo ${n} món công thức`, "success");
    } catch (error) {
      console.error(error);
      showToast(error?.message || "Không xóa được tồn ảo", "error");
    }
  };

  return (
    <AppShell
      title="Nhập hàng"
      subtitle="Chọn hàng có sẵn · cộng tồn · trừ quỹ"
      dense
    >
      <div className="mb-3 grid grid-cols-2 gap-2">
        <span className="touch-btn h-12 rounded-2xl bg-brand-700 text-sm font-bold text-white">
          Nhập hàng
        </span>
        <Link
          href="/manager/products"
          className="touch-btn h-12 rounded-2xl bg-white text-sm font-bold text-slate-800 ring-1 ring-slate-200"
        >
          Món bán
        </Link>
      </div>
      <div className="mb-3">
        <PeriodPresetBar
          active={activePreset(historyFrom, historyTo)}
          onChange={(id) => {
            const next = presetRange(id);
            setHistoryFrom(next.from);
            setHistoryTo(next.to);
          }}
        />
      </div>
      <p className="mb-3 text-sm text-slate-500">
        Chọn hàng có sẵn rồi nhập SL · món nấu tại{" "}
        <Link
          href="/manager/products"
          className="font-semibold text-brand-800 underline"
        >
          Món · giá
        </Link>
        .
      </p>

      {isSuperAdmin &&
      products.some(
        (p) => productUsesRecipe(p) && (Number(p.inStock) || 0) !== 0
      ) ? (
        <section className="card-panel mb-4 space-y-2">
          <p className="text-sm font-bold text-slate-900">
            Tồn ảo món CT — đưa về 0
          </p>
          <button
            type="button"
            onClick={handleZeroRecipeStocks}
            className="touch-btn h-12 w-full bg-brand-700 text-sm font-bold text-white"
          >
            Đưa tồn món CT về 0
          </button>
        </section>
      ) : null}

      {/* Giá trị tồn + xuất file: chỉ khi đang nhập hàng — tránh lẫn với kiểm kho */}
      {!stocktakeOn ? (
      <section className="mb-4 grid grid-cols-1 gap-2">
        <StatCard
          label={
            filter === "all"
              ? "Tổng giá trị tồn (giá nhập)"
              : "Giá trị tồn (theo bộ lọc)"
          }
          value={loading ? 0 : inventorySummary.costValue}
          tone="brand"
        />
        <div className="grid grid-cols-3 gap-2">
          <MetricTile
            label="Số món"
            value={loading ? "—" : inventorySummary.skuCount}
          />
          <MetricTile
            label="Tổng SL tồn"
            value={loading ? "—" : formatUnitCount(inventorySummary.totalQty)}
          />
          <MetricTile
            label="Sắp hết ≤5"
            value={
              loading ? (
                "—"
              ) : (
                <span
                  className={
                    inventorySummary.lowStockCount > 0
                      ? "text-amber-800"
                      : undefined
                  }
                >
                  {inventorySummary.lowStockCount}
                </span>
              )
            }
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="card-panel !p-3">
            <p className="text-xs font-semibold text-slate-500">
              Nguyên liệu
            </p>
            <p className="mt-1 text-sm font-bold text-slate-900">
              SL {loading ? "—" : formatUnitCount(inventorySummary.ingredientQty)}
            </p>
            <p className="money mt-0.5 text-xs font-bold text-slate-700">
              {loading ? (
                "—"
              ) : (
                <Money amount={inventorySummary.ingredientValue} />
              )}
            </p>
          </div>
          <div className="card-panel !p-3">
            <p className="text-xs font-semibold text-slate-500">
              Thành phẩm
            </p>
            <p className="mt-1 text-sm font-bold text-slate-900">
              SL {loading ? "—" : formatUnitCount(inventorySummary.finishedQty)}
            </p>
            <p className="money mt-0.5 text-xs font-bold text-slate-700">
              Nhập{" "}
              {loading ? (
                "—"
              ) : (
                <Money amount={inventorySummary.finishedCostValue} />
              )}
            </p>
            {inventorySummary.finishedSellValue > 0 ? (
              <p className="money mt-0.5 text-xs text-slate-500">
                Bán ước tính{" "}
                <Money amount={inventorySummary.finishedSellValue} />
              </p>
            ) : null}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={loading || !products.length}
            onClick={() => {
              try {
                const result = openInventoryPdf(products);
                if (!result.rows.length) {
                  showToast("Chưa có hàng tồn để xuất", "info");
                  return;
                }
                if (result.blocked) {
                  showToast(
                    `Đã tải ${result.filename} · mở file rồi In → Lưu PDF`,
                    "info"
                  );
                  return;
                }
                showToast(
                  `Đã mở báo cáo ${result.rows.length} món · chọn Lưu thành PDF`,
                  "success"
                );
              } catch (error) {
                console.error(error);
                showToast(error?.message || "Không xuất được PDF", "error");
              }
            }}
            className="touch-btn flex h-11 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl bg-white !px-2 text-sm font-bold text-slate-700 ring-1 ring-slate-200 disabled:opacity-50"
          >
            <Download className="h-4 w-4" aria-hidden />
            Xuất PDF
          </button>
          <button
            type="button"
            disabled={loading || !products.length}
            onClick={() => {
              try {
                const { rows, filename } = downloadInventoryCsv(products);
                if (!rows.length) {
                  showToast("Chưa có hàng tồn để xuất", "info");
                  return;
                }
                showToast(
                  `Đã tải ${filename} · ${rows.length} món (cột ; )`,
                  "success"
                );
              } catch (error) {
                console.error(error);
                showToast(error?.message || "Không xuất được file", "error");
              }
            }}
            className="touch-btn flex h-11 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl bg-white !px-2 text-sm font-bold text-slate-700 ring-1 ring-slate-200 disabled:opacity-50"
          >
            <Download className="h-4 w-4" aria-hidden />
            Xuất Excel
          </button>
        </div>
        {filter !== "all" && !loading ? (
          <p className="hint-line">
            Toàn kho (không lọc):{" "}
            <span className="font-semibold text-slate-700">
              {allInventorySummary.skuCount} món
            </span>
            {" · "}
            SL {formatUnitCount(allInventorySummary.totalQty)}
            {" · "}
            <span className="money font-semibold text-brand-800">
              <Money amount={allInventorySummary.costValue} />
            </span>
          </p>
        ) : null}
      </section>
      ) : null}

      {canManageProducts && !stocktakeOn ? (
        <button
          type="button"
          onClick={() => {
            setShowAdd(true);
            setForm(emptyForm());
          }}
          className="touch-btn mb-3 h-12 w-full gap-2 bg-white text-sm font-bold text-slate-700 ring-1 ring-slate-200"
        >
          <Plus className="h-4 w-4" aria-hidden />
          Thêm hàng kho mới
        </button>
      ) : null}

      <BottomSheet
        open={showAdd}
        onClose={() => setShowAdd(false)}
        title="Thêm hàng kho"
        subtitle="Chọn loại: nguyên liệu, đồ ăn, nước uống…"
        labelledBy="inventory-add-sheet"
        footer={
          <button
            type="submit"
            form="inventory-add-form"
            disabled={savingAdd}
            className="touch-btn h-14 w-full gap-2 bg-brand-700 text-white"
          >
            {savingAdd ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Save className="h-5 w-5" aria-hidden />
            )}
            {savingAdd
              ? "Đang lưu..."
              : (Number(form.receiveQty) || 0) > 0
                ? "Lưu + nhập hàng + trừ quỹ"
                : form.kind === PRODUCT_KIND.FINISHED
                  ? "Lưu thành phẩm (tồn 0)"
                  : form.kind === PRODUCT_KIND.INGREDIENT
                    ? "Lưu nguyên liệu (tồn 0)"
                    : "Lưu"}
          </button>
        }
      >
          <form id="inventory-add-form" onSubmit={handleAdd} className="space-y-3">
            <div className="space-y-2">
              <FieldLabel>Loại hàng</FieldLabel>
              <div className="flex flex-wrap gap-2">
                {catalogChoices(groups).map((choice) => (
                  <FilterChip
                    key={choice.key}
                    active={choiceIsActive(choice, form.kind, form.groupId)}
                    onClick={() => {
                      const next = emptyForm(choice.kind);
                      setForm((f) => ({
                        ...next,
                        name: f.name,
                        inStock: f.inStock,
                        cost: f.cost,
                        price: f.price,
                        receiveQty: f.receiveQty,
                        fundSource: f.fundSource,
                        payMethod: f.payMethod,
                        groupId: choice.groupId,
                      }));
                    }}
                  >
                    {choice.label}
                  </FilterChip>
                ))}
              </div>
            </div>
            <label className="block">
              <FieldLabel>Tên</FieldLabel>
              <input
                className="field-input"
                value={form.name}
                onChange={(e) =>
                  setForm((f) => ({ ...f, name: e.target.value }))
                }
                placeholder={
                  form.kind === PRODUCT_KIND.FINISHED
                    ? "VD: AVIA, Sting"
                    : "VD: Đường, Mì tôm, Trứng"
                }
                required
              />
            </label>

            <label className="block">
              <FieldLabel>Đơn vị gốc (tồn / bán lẻ)</FieldLabel>
              <select
                className="field-input"
                value={form.unit}
                onChange={(e) => {
                  const unit = e.target.value;
                  const hint = defaultIngredientPackHint(unit);
                  setForm((f) => ({
                    ...f,
                    unit,
                    ...(f.packEnabled
                      ? { packLabel: hint.packLabel, packFactor: hint.packFactor }
                      : {}),
                  }));
                }}
              >
                {PRODUCT_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-3 rounded-2xl bg-slate-50 px-3 py-3 ring-1 ring-slate-200">
              <input
                type="checkbox"
                className="h-5 w-5 accent-brand-700"
                checked={form.packEnabled}
                onChange={(e) => {
                  const on = e.target.checked;
                  setForm((f) => {
                    const hint = defaultIngredientPackHint(f.unit);
                    return {
                      ...f,
                      packEnabled: on,
                      ...(on
                        ? {
                            packLabel: hint.packLabel,
                            packFactor: hint.packFactor,
                          }
                        : {}),
                    };
                  });
                }}
              />
              <span className="text-sm font-semibold text-slate-800">
                {form.kind === PRODUCT_KIND.FINISHED
                  ? "Nhập theo thùng"
                  : "Nhập theo kiện"}
              </span>
            </label>

            {form.packEnabled ? (
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <FieldLabel>Tên kiện</FieldLabel>
                  <input
                    className="field-input"
                    value={form.packLabel}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, packLabel: e.target.value }))
                    }
                    placeholder="thùng"
                  />
                </label>
                <label className="block">
                  <FieldLabel>
                    1 {form.packLabel || "kiện"} = ? ({form.unit})
                  </FieldLabel>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="2"
                    className="field-input money"
                    value={form.packFactor}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, packFactor: e.target.value }))
                    }
                    placeholder="30"
                  />
                </label>
              </div>
            ) : null}

            <label className="block">
              <FieldLabel>
                {form.packEnabled
                  ? `Giá vốn / ${form.packLabel || "kiện"}`
                  : "Giá vốn / ĐV"}
              </FieldLabel>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                className="field-input money"
                value={form.cost}
                onChange={(e) =>
                  setForm((f) => ({ ...f, cost: e.target.value }))
                }
                placeholder="0"
              />
            </label>

            <label className="block">
              <FieldLabel optional>Số lượng nhập lần đầu</FieldLabel>
              <input
                type="number"
                inputMode="numeric"
                min="0"
                className="field-input money"
                value={form.receiveQty}
                onChange={(e) =>
                  setForm((f) => ({ ...f, receiveQty: e.target.value }))
                }
                placeholder={
                  form.packEnabled
                    ? `Số ${form.packLabel || "kiện"}`
                    : `Số ${form.unit || "đv"}`
                }
              />
            </label>

            <div className="space-y-2 rounded-2xl bg-rose-50 p-3 ring-1 ring-rose-100">
              <p className="text-sm font-bold text-rose-950">
                Trừ tiền từ đâu?
              </p>
              {canChooseInventoryFundSource ? (
                <ChipRow>
                  <FilterChip
                    active={(form.fundSource || "shop") === "shop"}
                    onClick={() =>
                      setForm((f) => ({ ...f, fundSource: "shop" }))
                    }
                  >
                    Quỹ cửa hàng
                  </FilterChip>
                  <FilterChip
                    active={form.fundSource === "capital"}
                    onClick={() =>
                      setForm((f) => ({ ...f, fundSource: "capital" }))
                    }
                  >
                    Quỹ đầu tư
                  </FilterChip>
                </ChipRow>
              ) : (
                <p className="text-sm font-semibold text-rose-900">
                  Quản lý chỉ trừ quỹ cửa hàng.
                </p>
              )}
              <p className="text-sm font-semibold text-rose-800/80">
                Hình thức thanh toán
              </p>
              <ChipRow>
                <FilterChip
                  active={(form.payMethod || "cash") === "cash"}
                  onClick={() =>
                    setForm((f) => ({ ...f, payMethod: "cash" }))
                  }
                >
                  Tiền mặt
                </FilterChip>
                <FilterChip
                  active={form.payMethod === "banking"}
                  onClick={() =>
                    setForm((f) => ({ ...f, payMethod: "banking" }))
                  }
                >
                  Chuyển khoản
                </FilterChip>
              </ChipRow>
              {(Number(form.receiveQty) || 0) > 0 ? (
                <p className="text-sm font-bold text-rose-800">
                  Lưu sẽ cộng tồn và trừ{" "}
                  {canChooseInventoryFundSource &&
                  form.fundSource === "capital"
                    ? "quỹ đầu tư"
                    : "quỹ cửa hàng"}{" "}
                  ≈{" "}
                  <Money
                    amount={Math.round(
                      (Number(form.receiveQty) || 0) *
                        (parseUnitCostInput(form.cost) || 0)
                    )}
                  />
                </p>
              ) : (
                <p className="text-sm text-rose-900/80">
                  Để trống SL = chỉ tạo tên (tồn 0).
                </p>
              )}
            </div>

            {form.kind === PRODUCT_KIND.FINISHED ? (
              <label className="block">
                <FieldLabel>Giá bán / {form.unit || "chai"} (POS)</FieldLabel>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  required
                  className="field-input money"
                  value={form.price}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, price: e.target.value }))
                  }
                  placeholder="8000"
                />
              </label>
            ) : null}
          </form>
      </BottomSheet>

      <BottomSheet
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={
          editing?.kind === PRODUCT_KIND.FINISHED
            ? "Sửa thành phẩm nhập"
            : "Sửa nguyên liệu"
        }
        labelledBy="inventory-edit-sheet"
        footer={
          <button
            type="submit"
            form="inventory-edit-form"
            disabled={savingEdit}
            className="touch-btn h-14 w-full gap-2 bg-brand-700 text-white"
          >
            {savingEdit ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Save className="h-5 w-5" aria-hidden />
            )}
            {savingEdit ? "Đang lưu..." : "Lưu"}
          </button>
        }
      >
          <form id="inventory-edit-form" onSubmit={handleSaveEdit} className="space-y-3">
            <div className="space-y-2">
              <FieldLabel>Loại hàng</FieldLabel>
              <div className="flex flex-wrap gap-2">
                {catalogChoices(groups).map((choice) => (
                  <FilterChip
                    key={choice.key}
                    active={choiceIsActive(
                      choice,
                      editForm.kind,
                      editForm.groupId
                    )}
                    onClick={() =>
                      setEditForm((f) => ({
                        ...f,
                        kind: choice.kind,
                        groupId: choice.groupId,
                      }))
                    }
                  >
                    {choice.label}
                  </FilterChip>
                ))}
              </div>
            </div>
            <label className="block">
              <FieldLabel>Tên</FieldLabel>
              <input
                className="field-input"
                value={editForm.name}
                onChange={(e) =>
                  setEditForm((f) => ({ ...f, name: e.target.value }))
                }
                required
              />
            </label>
            <label className="block">
              <FieldLabel>Đơn vị gốc (tồn / CT)</FieldLabel>
              <select
                className="field-input"
                value={editForm.unit}
                onChange={(e) => {
                  const unit = e.target.value;
                  const hint = defaultIngredientPackHint(unit);
                  setEditForm((f) => ({
                    ...f,
                    unit,
                    ...(f.packEnabled
                      ? { packLabel: hint.packLabel, packFactor: hint.packFactor }
                      : {}),
                  }));
                }}
              >
                {PRODUCT_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-3 rounded-2xl bg-slate-50 px-3 py-3 ring-1 ring-slate-200">
              <input
                type="checkbox"
                className="h-5 w-5 accent-brand-700"
                checked={editForm.packEnabled}
                onChange={(e) => {
                  const on = e.target.checked;
                  setEditForm((f) => {
                    const hint = defaultIngredientPackHint(f.unit);
                    return {
                      ...f,
                      packEnabled: on,
                      ...(on
                        ? {
                            packLabel: hint.packLabel,
                            packFactor: hint.packFactor,
                          }
                        : {}),
                    };
                  });
                }}
              />
              <span className="text-sm font-semibold text-slate-800">
                {editForm.kind === PRODUCT_KIND.FINISHED
                  ? "Nhập theo thùng"
                  : "Nhập theo kiện"}
              </span>
            </label>
            {editForm.packEnabled ? (
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <FieldLabel>Tên kiện</FieldLabel>
                  <input
                    className="field-input"
                    value={editForm.packLabel}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, packLabel: e.target.value }))
                    }
                    placeholder="thùng"
                  />
                </label>
                <label className="block">
                  <FieldLabel>
                    1 {editForm.packLabel || "kiện"} = ? {editForm.unit}
                  </FieldLabel>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="2"
                    className="field-input money"
                    value={editForm.packFactor}
                    onChange={(e) =>
                      setEditForm((f) => ({
                        ...f,
                        packFactor: e.target.value,
                      }))
                    }
                    placeholder="30"
                  />
                </label>
              </div>
            ) : null}
            <label className="block">
              <FieldLabel>
                Giá vốn / {editForm.unit || "đơn vị gốc"}
              </FieldLabel>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                className="field-input money"
                value={editForm.cost}
                disabled={!canSetInventoryCost}
                onChange={(e) =>
                  setEditForm((f) => ({ ...f, cost: e.target.value }))
                }
              />
              {!canSetInventoryCost ? (
                <p className="mt-1 text-xs text-slate-500">
                  Chỉ Chủ đầu tư / Super Admin đổi giá vốn.
                </p>
              ) : null}
            </label>
            {editForm.kind === PRODUCT_KIND.FINISHED ? (
              <label className="block">
                <FieldLabel>
                  Giá bán / {editForm.unit || "chai"} (POS)
                </FieldLabel>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  className="field-input money"
                  value={editForm.price}
                onChange={(e) =>
                  setEditForm((f) => ({ ...f, price: e.target.value }))
                }
              />
              </label>
            ) : null}
            {canEditStockQty ? (
              <label className="block">
                <FieldLabel>
                  Tồn kho (theo {editForm.unit || "gốc"}
                  {editForm.packEnabled
                    ? `, không phải ${editForm.packLabel || "kiện"}`
                    : ""}
                  )
                </FieldLabel>
                <input
                  type="number"
                  min="0"
                  step="any"
                  className="field-input money"
                  value={editForm.inStock}
                  onChange={(e) =>
                    setEditForm((f) => ({ ...f, inStock: e.target.value }))
                  }
                />
              </label>
            ) : (
              <p className="text-sm text-slate-500">
                Đổi tồn: dùng tab <span className="font-bold">Kiểm kho</span>{" "}
                (QL) hoặc nhờ Chủ ĐT / Super Admin.
              </p>
            )}
          </form>
      </BottomSheet>

      <ChipRow className="mb-3">
        <FilterChip
          active={!stocktakeOn}
          onClick={() => setStocktakeOn(false)}
        >
          Nhập hàng
        </FilterChip>
        {canStocktake ? (
          <FilterChip
            active={stocktakeOn}
            onClick={() => {
              setStocktakeOn(true);
              setShowAdd(false);
              setEditing(null);
              refreshProducts().catch((error) => {
                console.error(error);
                showToast(
                  error?.message || "Không đọc được tồn từ máy chủ",
                  "error"
                );
              });
            }}
          >
            Kiểm kho
          </FilterChip>
        ) : null}
      </ChipRow>

      {canStocktake ? (
        <Link
          href="/manager/stock-out"
          className="touch-btn mb-3 h-12 w-full gap-2 bg-rose-600 text-sm font-bold text-white"
        >
          <PackageMinus className="h-5 w-5" aria-hidden />
          Khai báo hao hụt
        </Link>
      ) : null}

      <ChipRow className="mb-3">
        {[
          { id: "all", label: "Tất cả" },
          { id: "ingredient", label: "Nguyên liệu" },
          { id: "finished", label: "Hàng bán nguyên" },
        ].map((f) => (
          <FilterChip
            key={f.id}
            active={filter === f.id}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
          </FilterChip>
        ))}
      </ChipRow>

      <label className="mb-3 block">
        <FieldLabel>Chọn / tìm tên hàng</FieldLabel>
        <input
          type="search"
          className="field-input"
          placeholder="VD: AVIA, mì tôm, đường…"
          value={nameQuery}
          onChange={(e) => setNameQuery(e.target.value)}
        />
      </label>

      {stocktakeOn ? (
        <section className="mb-8 space-y-3">
          <SectionHeader
            title="Kiểm kho"
            hint="Chỉ đếm số lượng · không trừ tiền"
          />
          <p className="hint-line">
            Đếm theo đơn vị gốc. Ô trống = bỏ qua món đó. Có lệch phải ghi lý do.
            Món pha không đếm — đếm NL / hàng bán nguyên.
          </p>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <MetricTile label="Đã đếm" value={stocktakeSummary.counted} />
            <MetricTile
              label="Món lệch"
              value={
                <span
                  className={
                    stocktakeSummary.mismatch > 0 ? "text-amber-800" : undefined
                  }
                >
                  {stocktakeSummary.mismatch}
                </span>
              }
            />
          </div>
          <p className="text-sm font-semibold text-slate-600">
            Thừa {formatUnitCount(stocktakeSummary.surplusQty)} · Thiếu{" "}
            {formatUnitCount(stocktakeSummary.shortageQty)}
          </p>
          <label className="flex items-center gap-3 rounded-2xl bg-white px-3 py-3 ring-1 ring-slate-200">
            <input
              type="checkbox"
              className="h-5 w-5 accent-brand-700"
              checked={onlyMismatch}
              onChange={(e) => setOnlyMismatch(e.target.checked)}
            />
            <span className="text-sm font-semibold text-slate-800">
              Chỉ hiện món đã lệch
            </span>
          </label>
          {loading ? (
            <div className="card-panel h-24 animate-pulse bg-white/80" />
          ) : stocktakeRows.length === 0 ? (
            <EmptyState
              icon={ClipboardList}
              title="Chưa có hàng để kiểm"
              description="Món pha không đếm. Tồn nằm ở nguyên liệu và hàng bán nguyên."
            />
          ) : (
            stocktakeRows.map((line) => {
              const product = products.find((p) => p.id === line.productId);
              if (!product) return null;
              const delta = line.skipped ? null : line.delta;
              return (
                <article key={line.productId} className="card-panel space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-base font-bold text-slate-900">
                        {product.name}
                      </p>
                      <p className="text-sm text-slate-500">
                        Sổ:{" "}
                        <span className="font-bold text-slate-800">
                          {stockLine(product)}
                        </span>
                        {" · Đếm theo "}
                        {line.unit}
                      </p>
                    </div>
                    {delta != null && delta !== 0 ? (
                      <p
                        className={cn(
                          "shrink-0 text-sm font-bold",
                          delta > 0 ? "text-emerald-700" : "text-rose-700"
                        )}
                      >
                        {delta > 0 ? "+" : ""}
                        {formatUnitCount(delta)} {line.unit}
                      </p>
                    ) : null}
                  </div>
                  <label className="block">
                    <FieldLabel>Thực tế ({line.unit})</FieldLabel>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      className="field-input money"
                      placeholder={`Sổ ${line.book}`}
                      value={stockCounts[product.id] ?? ""}
                      onChange={(e) =>
                        setStockCounts((prev) => ({
                          ...prev,
                          [product.id]: e.target.value,
                        }))
                      }
                    />
                  </label>
                  {delta != null && delta !== 0 ? (
                    <p className="text-sm font-semibold text-slate-600">
                      Lệch {delta > 0 ? "thừa" : "thiếu"}{" "}
                      {formatUnitCount(Math.abs(delta))} {line.unit}
                    </p>
                  ) : null}
                </article>
              );
            })
          )}
          <label className="block">
            <FieldLabel>
              Lý do kiểm kho
              {stocktakeSummary.mismatch > 0 ? " (bắt buộc)" : ""}
            </FieldLabel>
            <input
              className="field-input"
              value={stocktakeNote}
              onChange={(e) => setStocktakeNote(e.target.value)}
              placeholder="VD: Đếm lại sau nhập sáng / vỡ / thất thoát"
              required={stocktakeSummary.mismatch > 0}
            />
            {stocktakeSummary.mismatch > 0 &&
            String(stocktakeNote || "").trim().length < 8 ? (
              <p className="mt-1 text-xs font-medium text-rose-600">
                Có lệch — ghi rõ lý do (≥ 8 ký tự) trước khi lưu.
              </p>
            ) : null}
          </label>
          <button
            type="button"
            disabled={
              savingTake ||
              stocktakeSummary.mismatch === 0 ||
              (stocktakeSummary.mismatch > 0 &&
                String(stocktakeNote || "").trim().length < 8)
            }
            onClick={handleStocktake}
            className="touch-btn h-14 w-full gap-2 bg-brand-700 text-sm text-white disabled:opacity-50"
          >
            {savingTake ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <ClipboardList className="h-5 w-5" aria-hidden />
            )}
            {savingTake
              ? "Đang ghi..."
              : stocktakeSummary.mismatch === 0
                ? "Nhập số thực tế để thấy lệch"
                : `Ghi tồn thực tế · ${stocktakeSummary.mismatch} món lệch`}
          </button>
        </section>
      ) : (
      <section className="mb-8 space-y-3">
        <SectionHeader
          title="Nhập hàng"
          hint="Chọn đơn vị lẻ/thùng rồi nhập SL — không để trống"
        />
        {loading ? (
          <div className="card-panel h-24 animate-pulse bg-white/80" />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={Plus}
            title="Chưa có hàng trong bộ lọc"
            description="Đổi lọc / tìm tên, hoặc thêm hàng kho mới."
            action={
              canManageProducts ? (
                <button
                  type="button"
                  onClick={() => {
                    setShowAdd(true);
                    setForm(emptyForm());
                  }}
                  className="touch-btn h-12 w-full gap-2 bg-brand-700 text-white"
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  Thêm hàng kho mới
                </button>
              ) : null
            }
          />
        ) : (
          visiblePage.map((product) => {
            const d = drafts[product.id] || {};
            const isIng = product.kind === PRODUCT_KIND.INGREDIENT;
            const busy = savingId === product.id;
            const packaging = normalizeProductUnits(product);
            const receiveUnits = receiveUnitChoices(product);
            const selectedUnit = receiveUnits.find(
              (unit) => unit.id === d.unitId
            );
            const isPackUnit = receiveUnitNeedsPackFactor(selectedUnit);
            const packFactorTyped = Math.round(Number(d.packFactor) || 0);
            const packFactor = isPackUnit
              ? packFactorTyped
              : selectedUnit
                ? 1
                : 0;
            const baseQtyPreview =
              selectedUnit && packFactor > 0
                ? Math.round((Number(d.addQty) || 0) * packFactor)
                : 0;
            const previewUnit =
              selectedUnit && isPackUnit && packFactorTyped >= 2
                ? { ...selectedUnit, factor: packFactorTyped }
                : selectedUnit;
            const previewCost =
              canSetInventoryCost &&
              d.cost !== undefined &&
              String(d.cost).trim() !== ""
                ? parseUnitCostInput(d.cost)
                : catalogReceiveUnitPrice(product, previewUnit);
            return (
              <article key={product.id} className="card-panel space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => setHistoryProduct(product)}
                      className="text-left text-lg font-bold text-slate-900 underline decoration-slate-300 underline-offset-2 hover:text-brand-800 hover:decoration-brand-400"
                    >
                      {product.name}
                    </button>
                    <p className="mt-0.5 text-sm text-slate-500">
                      {isIng
                        ? "Nguyên liệu"
                        : isRecipeFinished(product)
                          ? "Món pha"
                          : "Hàng bán nguyên"}
                      {" · Tồn "}
                      <span className="font-bold text-slate-800">
                        {stockLine(product)}
                      </span>
                    </p>
                    <p className="mt-1 text-sm font-semibold text-slate-700">
                      Giá vốn BQ: <Money amount={product.cost} />
                      {!isIng ? (
                        <>
                          {" · Bán "}
                          <Money amount={product.price} />
                        </>
                      ) : null}
                    </p>
                    <p className="money mt-1 text-base font-bold text-brand-800">
                      <Money amount={lineStockCostValue(product)} />
                    </p>
                  </div>
                </div>
                <div className="relative z-10 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setHistoryProduct(product)}
                      className="touch-btn h-12 flex-1 bg-slate-50 text-sm font-bold text-slate-800 ring-1 ring-slate-200"
                    >
                      <History className="h-4 w-4" aria-hidden />
                      Lịch sử
                    </button>
                    {canManageProducts ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          openEditProduct(product);
                        }}
                        className="touch-btn h-12 flex-1 bg-slate-100 text-sm font-bold text-slate-800"
                      >
                        <Pencil className="h-4 w-4" aria-hidden />
                        Sửa
                      </button>
                    ) : null}
                    {isSuperAdmin ? (
                      <button
                        type="button"
                        aria-label="Xóa"
                        disabled={deletingId === product.id}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          handleDeleteProduct(product);
                        }}
                        className="touch-btn h-12 w-14 bg-rose-50 p-0 text-rose-700 disabled:opacity-50"
                      >
                        {deletingId === product.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Trash2 className="h-4 w-4" />
                        )}
                      </button>
                    ) : null}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <FieldLabel>Đơn vị nhập</FieldLabel>
                    <select
                      className="field-input"
                      value={d.unitId || ""}
                      onChange={(e) => {
                        const next = receiveUnits.find(
                          (unit) => unit.id === e.target.value
                        );
                        const known =
                          next && Number(next.factor) > 1
                            ? String(Math.round(Number(next.factor)))
                            : "";
                        setDraft(product.id, {
                          unitId: e.target.value,
                          // Prefill từ sổ nếu đã có ×N; kiện mới vẫn để trống
                          packFactor: known,
                          addQty: d.addQty ?? "",
                        });
                      }}
                    >
                      <option value="">— Chọn lẻ / thùng —</option>
                      {receiveUnits.map((unit) => (
                        <option key={unit.id} value={unit.id}>
                          {unit.label}
                          {unit.factor === 1
                            ? " · lẻ"
                            : unit.factor > 1
                              ? ` (sổ ×${unit.factor})`
                              : " · kiện"}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <FieldLabel>
                      Số {selectedUnit?.label || "…"}
                    </FieldLabel>
                    <input
                      type="number"
                      inputMode="numeric"
                      min="0"
                      className="field-input money"
                      placeholder={selectedUnit ? "SL" : "Chọn ĐV trước"}
                      disabled={!selectedUnit}
                      value={d.addQty ?? ""}
                      onChange={(e) =>
                        setDraft(product.id, { addQty: e.target.value })
                      }
                    />
                  </label>
                  {isPackUnit ? (
                    <label className="block col-span-2">
                      <FieldLabel>
                        1 {selectedUnit?.label || "kiện"} = bao nhiêu{" "}
                        {packaging.baseUnit}?
                      </FieldLabel>
                      <input
                        type="number"
                        inputMode="numeric"
                        min="2"
                        className="field-input money"
                        placeholder={
                          Number(selectedUnit?.factor) > 1
                            ? `vd ${selectedUnit.factor} (bắt buộc nhập)`
                            : "vd 24, 30 — bắt buộc nhập"
                        }
                        value={d.packFactor ?? ""}
                        onChange={(e) =>
                          setDraft(product.id, { packFactor: e.target.value })
                        }
                      />
                    </label>
                  ) : null}
                  <div className="col-span-2 space-y-1">
                    {canSetInventoryCost ? (
                      <label className="block">
                        <FieldLabel>
                          Giá nhập lần này / {selectedUnit?.label || "đv"}
                        </FieldLabel>
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          className="field-input money"
                          placeholder={String(previewCost)}
                          value={d.cost ?? ""}
                          onChange={(e) =>
                            setDraft(product.id, { cost: e.target.value })
                          }
                        />
                      </label>
                    ) : (
                      <p className="rounded-2xl bg-slate-50 px-3 py-3 text-sm font-semibold text-slate-700 ring-1 ring-slate-200">
                        Giá vốn trên sổ:{" "}
                        <span className="money text-brand-800">
                          {formatCurrency(previewCost)}
                        </span>
                        {" / "}
                        {selectedUnit?.label || "đv"}
                        <span className="mt-1 block text-xs font-medium text-slate-500">
                          Quản lý không đổi giá — nhờ Chủ đầu tư nếu giá sai.
                        </span>
                      </p>
                    )}
                    {(() => {
                      const qty = Number(d.addQty) || 0;
                      if (
                        qty <= 0 ||
                        !selectedUnit ||
                        previewCost <= 0 ||
                        (isPackUnit && packFactor < 2)
                      ) {
                        return null;
                      }
                      let preview = null;
                      try {
                        const { product: ready, unitId } = withReceivePack(
                          product,
                          {
                            unitLabel: selectedUnit.label,
                            packFactor,
                          }
                        );
                        preview = deriveReceiveCostUpdate(ready, {
                          unit: findUnit(ready, unitId) || {
                            ...selectedUnit,
                            factor: packFactor,
                          },
                          receiveQty: qty,
                          unitReceivePrice: previewCost,
                        });
                      } catch {
                        return null;
                      }
                      return (
                        <p className="text-sm font-semibold leading-snug text-emerald-800">
                          {qty} {selectedUnit.label}
                          {packFactor > 1
                            ? ` × ${packFactor} ${packaging.baseUnit}`
                            : ""}
                          {" × "}
                          {formatCurrency(previewCost)}
                          {" → +"}
                          {preview.baseQty} {packaging.baseUnit}
                          {" · Trừ quỹ "}
                          {formatCurrency(preview.amount)}
                          {preview.costMethod === "wac" ? (
                            <>
                              {" · Giá vốn BQ "}
                              {formatCurrency(preview.baseUnitCost)}/
                              {packaging.baseUnit}
                            </>
                          ) : (
                            <>
                              {" · Giá vốn "}
                              {formatCurrency(preview.baseUnitCost)}/
                              {packaging.baseUnit}
                            </>
                          )}
                        </p>
                      );
                    })()}
                  </div>
                </div>

                <div className="space-y-2 rounded-2xl bg-rose-50 p-3 ring-1 ring-rose-100">
                  <p className="text-sm font-bold text-rose-950">
                    Trừ tiền từ đâu?
                  </p>
                  {canChooseInventoryFundSource ? (
                    <ChipRow>
                      <FilterChip
                        active={(d.fundSource || "shop") === "shop"}
                        onClick={() =>
                          setDraft(product.id, { fundSource: "shop" })
                        }
                      >
                        Quỹ cửa hàng
                      </FilterChip>
                      <FilterChip
                        active={d.fundSource === "capital"}
                        onClick={() =>
                          setDraft(product.id, { fundSource: "capital" })
                        }
                      >
                        Quỹ đầu tư
                      </FilterChip>
                    </ChipRow>
                  ) : (
                    <p className="text-sm font-semibold text-rose-900">
                      Quản lý chỉ trừ quỹ cửa hàng.
                    </p>
                  )}
                  <p className="text-sm font-semibold text-rose-800/80">
                    Hình thức thanh toán
                  </p>
                  <ChipRow>
                    <FilterChip
                      active={(d.payMethod || "cash") === "cash"}
                      onClick={() =>
                        setDraft(product.id, { payMethod: "cash" })
                      }
                    >
                      Tiền mặt
                    </FilterChip>
                    <FilterChip
                      active={d.payMethod === "banking"}
                      onClick={() =>
                        setDraft(product.id, { payMethod: "banking" })
                      }
                    >
                      Chuyển khoản
                    </FilterChip>
                  </ChipRow>
                  {Number(d.addQty) > 0 && selectedUnit && (!isPackUnit || packFactor >= 2) ? (
                    <p className="text-sm font-bold text-rose-800">
                      Nhập {Number(d.addQty) || 0}{" "}
                      {selectedUnit.label}
                      {packFactor > 1
                        ? ` × ${packFactor} ${packaging.baseUnit}`
                        : ""}{" "}
                      = {formatUnitCount(baseQtyPreview)} {packaging.baseUnit}
                      {" · Sẽ trừ "}
                      {canChooseInventoryFundSource &&
                      d.fundSource === "capital"
                        ? "quỹ đầu tư"
                        : "quỹ cửa hàng"}{" "}
                      ≈{" "}
                      <Money
                        amount={Math.round(
                          (Number(d.addQty) || 0) * previewCost
                        )}
                      />
                    </p>
                  ) : (
                    <p className="text-sm text-rose-900/80">
                      Nhập SL rồi bấm Lưu — trừ quỹ đã chọn.
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleReceive(product)}
                  className="relative z-10 touch-btn h-14 w-full gap-2 bg-brand-700 text-sm text-white disabled:opacity-50"
                >
                  {busy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="h-4 w-4" aria-hidden />
                  )}
                  {busy
                    ? "Đang lưu..."
                    : Number(d.addQty) > 0
                      ? "Lưu nhập + trừ quỹ"
                      : "Lưu nhập hàng"}
                </button>
              </article>
            );
          })
        )}
        {!loading && visible.length > visiblePage.length ? (
          <button
            type="button"
            onClick={() => setListLimit((n) => n + 12)}
            className="touch-btn h-12 w-full bg-white text-sm font-bold text-slate-800 ring-1 ring-slate-200"
          >
            Xem thêm ({visible.length - visiblePage.length} hàng)
          </button>
        ) : null}
      </section>
      )}

      <BottomSheet
        open={Boolean(historyProduct)}
        onClose={() => setHistoryProduct(null)}
        title="Lịch sử nhập"
        subtitle={
          historyProduct
            ? `${historyProduct.name} · ${productReceiveSummary.count} lần · ${formatCurrency(productReceiveSummary.totalAmount)}`
            : null
        }
        labelledBy="receive-history-title"
      >
            {productReceiveHistory.length === 0 ? (
              <EmptyState
                icon={History}
                title="Chưa có lần nhập"
                description="Không có phiếu nhập trong kỳ đang chọn. Đổi Tuần hoặc Tháng nếu cần xem xa hơn."
              />
            ) : (
              <ul className="space-y-2">
                {productReceiveHistory.map((row) => (
                  <li
                    key={`${row.fundSource}-${row.id}`}
                    className="rounded-2xl bg-slate-50 px-3 py-3 ring-1 ring-slate-200"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-500">
                          {formatReceiveHistoryTime(row)}
                        </p>
                        <p className="mt-0.5 text-sm font-bold text-slate-900">
                          +{formatUnitCount(row.receiveQty)} {row.unit}
                          {row.unitReceivePrice > 0 ? (
                            <span className="font-semibold text-slate-600">
                              {" · "}
                              <Money amount={row.unitReceivePrice} />/{row.unit}
                            </span>
                          ) : null}
                        </p>
                        <p className="money mt-1 text-lg font-bold text-rose-800">
                          <Money amount={row.amount} />
                        </p>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 rounded-lg px-2 py-1 text-xs font-bold uppercase tracking-wide",
                          row.fundSource === "capital"
                            ? "bg-brand-50 text-brand-800"
                            : "bg-emerald-50 text-emerald-800"
                        )}
                      >
                        {fundSourceLabel(row.fundSource)}
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-slate-600">
                      <span className="font-bold text-slate-800">
                        {row.actorLabel}
                      </span>
                      {" · "}
                      {paymentMethodLabel(row.paymentMethod)}
                      {row.qtyBefore != null && row.qtyAfter != null ? (
                        <>
                          {" · Tồn "}
                          {formatUnitCount(row.qtyBefore)} →{" "}
                          {formatUnitCount(row.qtyAfter)}
                        </>
                      ) : null}
                    </p>
                    {isSuperAdmin ? (
                      <button
                        type="button"
                        disabled={voidingId === row.id}
                        onClick={() => handleVoidReceive(row)}
                        className="touch-btn mt-3 h-11 w-full gap-2 bg-white text-sm text-rose-800 ring-1 ring-rose-200 disabled:opacity-50"
                      >
                        {voidingId === row.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Trash2 className="h-4 w-4" aria-hidden />
                        )}
                        Hủy phiếu
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
      </BottomSheet>
    </AppShell>
  );
}

export default function InventoryPage() {
  return (
    <ProtectedRoute allowRoles={["manager", "investor", "superadmin"]}>
      <InventoryContent />
    </ProtectedRoute>
  );
}
