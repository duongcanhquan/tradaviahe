/**
 * Chuyển lỗi Firestore sang câu tiếng Việt dễ hiểu cho người vận hành.
 */
export function firestoreErrorCode(error) {
  return String(error?.code || "")
    .replace(/^firestore\//, "")
    .replace(/^auth\//, "");
}

export function firestoreErrorMessage(error, fallback = "Không tải được dữ liệu") {
  const code = firestoreErrorCode(error);
  const msg = String(error?.message || "").trim();
  // Lỗi nghiệp vụ (validate form) — hiện đúng nội dung, không nuốt bằng fallback
  if (!code && msg && !/^(Firebase|Firestore)/i.test(msg)) {
    return msg;
  }

  if (code === "failed-precondition" || msg.includes("requires an index")) {
    return "Thiếu Firestore index — chạy npm run firebase:firestore trong thư mục tradaviahe.";
  }
  if (code === "permission-denied" || /insufficient permissions/i.test(msg)) {
    return (
      fallback && fallback !== "Không tải được dữ liệu"
        ? fallback
        : "Không đủ quyền ghi/đọc Firestore. Đăng xuất rồi đăng nhập lại. Kiểm tra role trong users (manager / investor / superadmin)."
    );
  }
  if (code === "unavailable" || code === "deadline-exceeded") {
    return "Firestore tạm không phản hồi — thử lại sau vài giây.";
  }
  if (code === "unauthenticated") {
    return "Phiên đăng nhập chưa gắn với Firestore — đăng xuất rồi đăng nhập lại.";
  }
  if (code === "invalid-argument") {
    return msg && msg.length < 180 ? msg : "Dữ liệu gửi lên không hợp lệ — kiểm tra số lượng / đơn vị / kiện.";
  }
  if (code) {
    return msg && msg.length < 160 ? `${fallback} (${code}: ${msg})` : `${fallback} (${code})`;
  }
  return msg || fallback;
}
