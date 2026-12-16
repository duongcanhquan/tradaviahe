import { normalizeProductUnits } from "./packaging.js";
import { isInventoryReceivable } from "./recipe.js";

function roundQty(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function formatQty(value) {
  const n = roundQty(value);
  return Number.isInteger(n) ? String(n) : String(n);
}

function formatMoney(value) {
  const n = Math.round(Number(value) || 0);
  return n.toLocaleString("vi-VN");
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

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function stampFilename(date = new Date()) {
  const d =
    date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}${m}${day}-${hh}${mm}`;
}

function formatStamp(date = new Date()) {
  const when =
    date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return when.toLocaleString("vi-VN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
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
  if (/[";\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * CSV UTF-8 + BOM, phân cách `;` — Excel Việt Nam tách cột đúng.
 */
export function inventoryRowsToCsv(rows = [], { exportedAt = new Date() } = {}) {
  const summary = summarizeInventoryExport(rows);
  const stamp = formatStamp(exportedAt);
  const sep = ";";

  const lines = [
    ["Báo cáo tồn kho", stamp].map(csvEscape).join(sep),
    [
      "Số món",
      summary.skuCount,
      "Tổng SL",
      summary.totalQty,
      "Tổng giá trị",
      summary.totalValue,
    ]
      .map(csvEscape)
      .join(sep),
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
      .join(sep),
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
        .join(sep)
    );
  });

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function inventoryExportFilename(date = new Date(), ext = "csv") {
  const safeExt = String(ext || "csv").replace(/^\./, "") || "csv";
  return `ton-kho-${stampFilename(date)}.${safeExt}`;
}

function downloadBlob(content, filename, mime) {
  if (typeof document === "undefined") return false;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}

/** Tải file CSV trên trình duyệt. */
export function downloadInventoryCsv(products = [], options = {}) {
  const rows = buildInventoryExportRows(products);
  const csv = inventoryRowsToCsv(rows, options);
  const filename =
    options.filename || inventoryExportFilename(options.exportedAt, "csv");
  if (typeof document === "undefined") {
    return { rows, csv, filename, skipped: true };
  }
  downloadBlob(csv, filename, "text/csv;charset=utf-8");
  return { rows, csv, filename, skipped: false };
}

/**
 * HTML bảng cột rõ — dùng để in / Lưu thành PDF (font hệ thống, tiếng Việt đầy đủ).
 */
export function inventoryRowsToPrintHtml(
  rows = [],
  { exportedAt = new Date(), title = "Báo cáo tồn kho" } = {}
) {
  const summary = summarizeInventoryExport(rows);
  const stamp = formatStamp(exportedAt);
  const bodyRows = rows
    .map((r, i) => {
      const priceCell =
        r.kind === "finished" ? escapeHtml(formatMoney(r.price)) : "—";
      return `<tr>
  <td class="num">${i + 1}</td>
  <td class="name">${escapeHtml(r.name)}</td>
  <td>${escapeHtml(r.kindLabel)}</td>
  <td>${escapeHtml(r.unit)}</td>
  <td class="num">${escapeHtml(formatQty(r.qty))}</td>
  <td class="num">${escapeHtml(formatMoney(r.cost))}</td>
  <td class="num">${escapeHtml(formatMoney(r.value))}</td>
  <td class="num">${priceCell}</td>
  <td class="hint">${escapeHtml(r.packHint || "—")}</td>
</tr>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} · ${escapeHtml(stamp)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
    color: #0f172a;
    background: #fff;
    font-size: 12px;
    line-height: 1.35;
  }
  h1 { margin: 0 0 4px; font-size: 18px; }
  .meta { margin: 0 0 12px; color: #475569; }
  .summary {
    display: flex; flex-wrap: wrap; gap: 12px 20px;
    margin: 0 0 14px; padding: 10px 12px;
    border: 1px solid #cbd5e1; border-radius: 8px;
    background: #f8fafc;
  }
  .summary strong { display: block; font-size: 14px; }
  .toolbar { margin: 0 0 14px; display: flex; gap: 8px; flex-wrap: wrap; }
  .toolbar button {
    border: 0; border-radius: 8px; padding: 10px 14px;
    font-weight: 700; font-size: 13px; cursor: pointer;
  }
  .btn-print { background: #0f766e; color: #fff; }
  .btn-close { background: #e2e8f0; color: #0f172a; }
  .hint-bar {
    margin: 0 0 12px; padding: 8px 10px; border-radius: 8px;
    background: #ecfeff; color: #155e75; border: 1px solid #a5f3fc;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
  }
  th, td {
    border: 1px solid #94a3b8;
    padding: 6px 7px;
    vertical-align: top;
    word-wrap: break-word;
  }
  th {
    background: #e2e8f0;
    text-align: left;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.name { font-weight: 600; }
  td.hint { color: #475569; font-size: 11px; }
  tfoot td {
    background: #f1f5f9;
    font-weight: 700;
  }
  col.c-stt { width: 36px; }
  col.c-name { width: 22%; }
  col.c-kind { width: 11%; }
  col.c-unit { width: 8%; }
  col.c-qty { width: 9%; }
  col.c-cost { width: 11%; }
  col.c-value { width: 12%; }
  col.c-price { width: 11%; }
  col.c-pack { width: 16%; }
  @media print {
    body { padding: 0; }
    .toolbar, .hint-bar, .no-print { display: none !important; }
    th { background: #e2e8f0 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    tr { break-inside: avoid; }
  }
  @page { size: A4 landscape; margin: 10mm; }
</style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <p class="meta">Xuất lúc ${escapeHtml(stamp)}</p>
  <div class="summary">
    <div>Số món<strong>${summary.skuCount}</strong></div>
    <div>Tổng SL tồn<strong>${escapeHtml(formatQty(summary.totalQty))}</strong></div>
    <div>Tổng giá trị (giá nhập)<strong>${escapeHtml(formatMoney(summary.totalValue))} đ</strong></div>
  </div>
  <div class="toolbar no-print">
    <button type="button" class="btn-print" onclick="window.print()">In / Lưu PDF</button>
    <button type="button" class="btn-close" onclick="window.close()">Đóng</button>
  </div>
  <p class="hint-bar no-print">Trên hộp thoại in: chọn <b>Lưu thành PDF</b> (hoặc Save as PDF) → Lưu file.</p>
  <table>
    <colgroup>
      <col class="c-stt" /><col class="c-name" /><col class="c-kind" />
      <col class="c-unit" /><col class="c-qty" /><col class="c-cost" />
      <col class="c-value" /><col class="c-price" /><col class="c-pack" />
    </colgroup>
    <thead>
      <tr>
        <th class="num">STT</th>
        <th>Tên hàng</th>
        <th>Loại</th>
        <th>Đơn vị</th>
        <th class="num">Tồn (SL)</th>
        <th class="num">Giá nhập</th>
        <th class="num">Giá trị tồn</th>
        <th class="num">Giá bán</th>
        <th>Quy đổi kiện</th>
      </tr>
    </thead>
    <tbody>
${bodyRows || `<tr><td colspan="9">Không có dữ liệu</td></tr>`}
    </tbody>
    <tfoot>
      <tr>
        <td colspan="4">Tổng</td>
        <td class="num">${escapeHtml(formatQty(summary.totalQty))}</td>
        <td></td>
        <td class="num">${escapeHtml(formatMoney(summary.totalValue))}</td>
        <td colspan="2"></td>
      </tr>
    </tfoot>
  </table>
  <script>
    window.addEventListener("load", function () {
      setTimeout(function () {
        try { window.focus(); window.print(); } catch (e) {}
      }, 200);
    });
  </script>
</body>
</html>`;
}

/**
 * Mở báo cáo bảng rõ cột → hộp thoại in để Lưu thành PDF.
 * Nếu trình duyệt chặn popup: tải file HTML cùng nội dung.
 */
export function openInventoryPdf(products = [], options = {}) {
  const rows = buildInventoryExportRows(products);
  const filename =
    options.filename || inventoryExportFilename(options.exportedAt, "pdf");
  const html = inventoryRowsToPrintHtml(rows, options);

  if (typeof window === "undefined" || typeof document === "undefined") {
    return { rows, html, filename, skipped: true, mode: "ssr" };
  }

  const w = window.open("", "_blank");
  if (!w) {
    const htmlName = filename.replace(/\.pdf$/i, ".html");
    downloadBlob(html, htmlName, "text/html;charset=utf-8");
    return {
      rows,
      html,
      filename: htmlName,
      skipped: false,
      mode: "html-download",
      blocked: true,
    };
  }

  w.document.open();
  w.document.write(html);
  w.document.close();
  try {
    w.focus();
  } catch {
    /* ignore */
  }

  return { rows, html, filename, skipped: false, mode: "print" };
}
