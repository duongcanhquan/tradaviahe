import { normalizeProductUnits } from "./packaging.js";
import { isInventoryReceivable } from "./recipe.js";

function roundQty(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function formatQty(value) {
  const n = roundQty(value);
  return Number.isInteger(n) ? String(n) : String(n);
}

function kindLabel(kind) {
  if (kind === "ingredient") return "Nguyên liệu";
  if (kind === "finished") return "Thành phẩm";
  return String(kind || "");
}

function packHint(product, qty) {
  const { enabled, baseUnit, units } = normalizeProductUnits(product);
  if (!enabled) return "";
  const packs = units
    .filter((u) => u.factor > 1 && u.canReceive !== false)
    .sort((a, b) => b.factor - a.factor);
  if (!packs.length) return "";
  const parts = packs.map((u) => {
    const whole = Math.floor(qty / u.factor);
    const rem = roundQty(qty % u.factor);
    if (whole <= 0) return null;
    return rem > 0
      ? `${whole} ${u.label} + ${formatQty(rem)} ${baseUnit}`
      : `${whole} ${u.label}`;
  });
  return parts.filter(Boolean).join(" · ");
}

/**
 * Dòng tồn kho chi tiết (bỏ món CT / inactive).
 */
export function buildInventoryExportRows(products = []) {
  const list = (Array.isArray(products) ? products : []).filter(
    isInventoryReceivable
  );

  const rows = list.map((p) => {
    const qty = roundQty(p.inStock);
    const cost = Number(p.cost) || 0;
    const price = Number(p.price) || 0;
    const { baseUnit } = normalizeProductUnits(p);
    const value = Math.round(qty * cost);
    return {
      id: String(p.id || ""),
      name: String(p.name || "").trim() || "(không tên)",
      kind: String(p.kind || ""),
      kindLabel: kindLabel(p.kind),
      unit: baseUnit,
      qty,
      cost,
      price,
      value,
      packHint: packHint(p, qty),
    };
  });

  rows.sort((a, b) => {
    const kindCmp = String(a.kindLabel).localeCompare(String(b.kindLabel), "vi");
    if (kindCmp !== 0) return kindCmp;
    return a.name.localeCompare(b.name, "vi");
  });

  return rows;
}

export function summarizeInventoryExport(rows = []) {
  let totalQty = 0;
  let totalValue = 0;
  for (const r of rows) {
    totalQty += Number(r.qty) || 0;
    totalValue += Number(r.value) || 0;
  }
  return {
    skuCount: rows.length,
    totalQty: roundQty(totalQty),
    totalValue: Math.round(totalValue),
  };
}

function csvEscape(value) {
  const s = String(value ?? "");
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * CSV UTF-8 + BOM — mở được bằng Excel / Numbers.
 */
export function inventoryRowsToCsv(rows = [], { exportedAt = new Date() } = {}) {
  const summary = summarizeInventoryExport(rows);
  const when =
    exportedAt instanceof Date && !Number.isNaN(exportedAt.getTime())
      ? exportedAt
      : new Date();
  const stamp = when.toLocaleString("vi-VN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  const lines = [
    ["Báo cáo tồn kho", stamp].map(csvEscape).join(","),
    ["Số món", summary.skuCount, "Tổng SL", summary.totalQty, "Tổng giá trị", summary.totalValue]
      .map(csvEscape)
      .join(","),
    "",
    [
      "STT",
      "Tên hàng",
      "Loại",
      "Đơn vị",
      "Tồn (SL)",
      "Giá nhập",
      "Giá trị tồn",
      "Giá bán",
      "Quy đổi kiện",
    ]
      .map(csvEscape)
      .join(","),
  ];

  rows.forEach((r, i) => {
    lines.push(
      [
        i + 1,
        r.name,
        r.kindLabel,
        r.unit,
        formatQty(r.qty),
        Math.round(Number(r.cost) || 0),
        Math.round(Number(r.value) || 0),
        r.kind === "finished" ? Math.round(Number(r.price) || 0) : "",
        r.packHint || "",
      ]
        .map(csvEscape)
        .join(",")
    );
  });

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function inventoryExportFilename(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `ton-kho-${y}${m}${day}-${hh}${mm}.csv`;
}

/** Tải file CSV trên trình duyệt. */
export function downloadInventoryCsv(products = [], options = {}) {
  const rows = buildInventoryExportRows(products);
  const csv = inventoryRowsToCsv(rows, options);
  const filename = options.filename || inventoryExportFilename(options.exportedAt);
  if (typeof document === "undefined") {
    return { rows, csv, filename, skipped: true };
  }
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { rows, csv, filename, skipped: false };
}
