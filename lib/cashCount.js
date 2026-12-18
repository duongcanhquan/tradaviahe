/**
 * Chốt ca — đếm tiền mặt thực tế so với két sổ.
 */
import {
  addDoc,
  collection,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  where,
} from "firebase/firestore";
import { actorFields } from "./audit";
import {
  assertCashCountInput,
  CASH_COUNT_WARN_DIFF,
  cashCountDiff,
} from "./cashCountMath.js";
import { db } from "./firebase";
import { canManageShop } from "./roles";
import { dateKeyToInputValue, todayKey } from "./utils";

export {
  assertCashCountInput,
  CASH_COUNT_WARN_DIFF,
  cashCountDiff,
} from "./cashCountMath.js";

export const CASH_COUNTS_COLLECTION = "cash_counts";

/**
 * Lưu phiếu đếm két (không đổi số dư két — chỉ đối chiếu).
 */
export async function recordCashCount({
  expected,
  counted,
  note = "",
  businessDate = null,
  user,
  profile,
} = {}) {
  if (!canManageShop(profile?.role)) {
    throw new Error("Quản lý mới được ghi chốt ca / đếm két");
  }
  const parsed = assertCashCountInput({ expected, counted, note });
  const day = businessDate || todayKey();
  const dateKey = dateKeyToInputValue(day);
  const ref = await addDoc(collection(db, CASH_COUNTS_COLLECTION), {
    ...parsed,
    businessDate: day,
    dateKey,
    source: "shift_cash_count",
    createdAt: serverTimestamp(),
    ...actorFields(user, profile),
  });
  return { id: ref.id, ...parsed, businessDate: day, dateKey };
}

function sortCashCounts(rows = []) {
  return [...rows].sort((a, b) => {
    const am = a?.createdAt?.toMillis?.() || 0;
    const bm = b?.createdAt?.toMillis?.() || 0;
    return bm - am;
  });
}

/** Lắng nghe phiếu đếm két theo ngày nghiệp vụ (dd/MM/yyyy). */
export function subscribeCashCountsForDay(businessDate, callback, onError) {
  if (!businessDate) {
    callback([]);
    return () => {};
  }
  const q = query(
    collection(db, CASH_COUNTS_COLLECTION),
    where("businessDate", "==", businessDate),
    limit(40)
  );
  return onSnapshot(
    q,
    (snap) => {
      callback(
        sortCashCounts(snap.docs.map((d) => ({ id: d.id, ...d.data() }))).slice(
          0,
          20
        )
      );
    },
    (error) => {
      console.error("cash_counts listen:", error);
      onError?.(error);
    }
  );
}

/** Lịch sử chốt ca theo khoảng dateKey yyyy-MM-dd (tuần/tháng). */
export function subscribeCashCountsInRange(
  fromDateKey,
  toDateKey,
  callback,
  onError
) {
  if (!fromDateKey || !toDateKey) {
    callback([]);
    return () => {};
  }
  const q = query(
    collection(db, CASH_COUNTS_COLLECTION),
    where("dateKey", ">=", fromDateKey),
    where("dateKey", "<=", toDateKey),
    limit(80)
  );
  return onSnapshot(
    q,
    (snap) => {
      callback(
        sortCashCounts(snap.docs.map((d) => ({ id: d.id, ...d.data() }))).slice(
          0,
          40
        )
      );
    },
    (error) => {
      console.error("cash_counts range listen:", error);
      onError?.(error);
    }
  );
}
