/**
 * Hạng mục chi quỹ — dùng chung cho form chi, sổ quỹ và báo cáo lãi.
 * Không Firebase.
 */

export const EXPENSE_CATEGORIES = [
  { value: "nhập hàng", label: "Nhập hàng" },
  { value: "quan hệ", label: "Quan hệ" },
  { value: "thuê nhà", label: "Thuê nhà" },
  { value: "điện nước", label: "Điện nước" },
  { value: "trả lương", label: "Trả lương" },
  { value: "thiết bị", label: "Thiết bị (ngoài CĐT)" },
  { value: "khác", label: "Khác" },
];

/** Hạng mục form chi tay — không gồm nhập hàng (nhập chỉ qua màn Nhập hàng). */
export const MANUAL_EXPENSE_CATEGORIES = EXPENSE_CATEGORIES.filter(
  (c) => c.value !== "nhập hàng"
);

/** Chi vận hành luôn hiện trên báo cáo lãi (kể cả 0đ) để thấy đã trừ. */
export const CORE_OPEX_CATEGORIES = [
  "quan hệ",
  "thuê nhà",
  "điện nước",
  "trả lương",
];

/** Chuẩn hóa category cũ → giá trị mới để lọc / báo cáo */
export const CATEGORY_ALIASES = {
  "nhập nguyên liệu": "nhập hàng",
  "nhập hàng": "nhập hàng",
  "xây dựng": "xây dựng",
  "thiết bị": "thiết bị",
  "quan hệ": "quan hệ",
  "chi phí đối ngoại": "quan hệ",
  "thuê nhà": "thuê nhà",
  "tiền nhà": "thuê nhà",
  "thuê mặt bằng": "thuê nhà",
  "điện nước": "điện nước",
  "tiền điện": "điện nước",
  "tiền nước": "điện nước",
  "điện": "điện nước",
  "nước": "điện nước",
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
