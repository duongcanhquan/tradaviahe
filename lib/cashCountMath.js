/** Pure helpers — chốt ca đếm tiền mặt vs két sổ. */

/** Ngưỡng lệch cảnh báo mạnh (đ). */
export const CASH_COUNT_WARN_DIFF = 20000;

export function cashCountDiff(expected, counted) {
  return Math.round(Number(counted) || 0) - Math.round(Number(expected) || 0);
}

export function assertCashCountInput({ expected, counted, note }) {
  const exp = Math.round(Number(expected) || 0);
  const cnt = Math.round(Number(counted));
  if (!Number.isFinite(cnt) || cnt < 0) {
    throw new Error("Nhập số tiền đếm được (≥ 0)");
  }
  const diff = cashCountDiff(exp, cnt);
  const noteText = String(note || "").trim();
  if (Math.abs(diff) >= CASH_COUNT_WARN_DIFF && noteText.length < 8) {
    throw new Error(
      `Lệch ≥ ${CASH_COUNT_WARN_DIFF.toLocaleString("vi-VN")}đ — ghi rõ lý do (≥ 8 ký tự)`
    );
  }
  return { expected: exp, counted: cnt, diff, note: noteText };
}
