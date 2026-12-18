'use client';

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { ensureUserProfile } from "@/lib/users";
import {
  extractUsername,
  usernameToEmail,
} from "@/lib/authIdentity";
import {
  clearDeviceLogin,
  peekCachedRole,
  rememberCachedRole,
  rememberLastUsername,
  saveDeviceLogin,
} from "@/lib/deviceSession";
import {
  canCloseShift,
  canEnterIncome,
  canAdjustShopFund,
  canDeleteSales,
  canEditSales,
  canDeleteProductGroups,
  canManageAssets,
  canManageEmployees,
  canManageProducts,
  canSetInventoryCost,
  canSetSellPrice,
  canStocktake,
  canManageShop,
  canDeleteShopFundEntry,
  canManageSystem,
  canManageUsers,
  canOperateShop,
  canManageShareholderCapital,
  canChooseInventoryFundSource,
  canManageShareholderReceipts,
  canViewDashboard,
  canViewDividends,
  canViewInvestmentCapital,
  homePathForRole,
  normalizeRole,
  roleAtLeast,
} from "@/lib/roles";

const AuthContext = createContext(null);

function fallbackProfile(firebaseUser) {
  const email = firebaseUser?.email || "";
  const username = extractUsername(email) || "user";
  const cachedRole = peekCachedRole(username);
  const role =
    username === "canhquan"
      ? "superadmin"
      : cachedRole || "employee";
  return {
    uid: firebaseUser.uid,
    email,
    username,
    name: username,
    role,
    active: true,
  };
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      try {
        if (!firebaseUser) {
          setUser(null);
          setProfile(null);
          return;
        }

        setUser(firebaseUser);
        try {
          const data = await ensureUserProfile(firebaseUser);
          if (data.blocked) {
            clearDeviceLogin();
            await signOut(auth);
            setUser(null);
            setProfile(null);
            return;
          }
          const normalized = {
            ...data,
            role: normalizeRole(data.role) || data.role,
          };
          rememberCachedRole(
            normalized.username || extractUsername(firebaseUser.email),
            normalized.role
          );
          setProfile(normalized);
        } catch (profileError) {
          // Firestore lỗi vẫn cho vào app với hồ sơ tạm — giữ role đã nhớ
          console.error("Auth profile fetch error:", profileError);
          setProfile(fallbackProfile(firebaseUser));
        }
      } catch (error) {
        console.error("Auth state error:", error);
        setProfile(null);
      } finally {
        setLoading(false);
      }
    });

    return () => unsubscribe();
  }, []);

  /**
   * Đăng nhập bằng TÊN — map sang email nội bộ, không hỏi email.
   * Super Admin lần đầu (chưa có Auth): chỉ tạo khi gõ đúng canhquan + MK mặc định.
   * Không còn nút vào một chạm.
   */
  const login = async (identifier, password, options = {}) => {
    const { remember = true } = options;
    const username = extractUsername(identifier);
    if (!username) {
      throw new Error("Nhập tên đăng nhập");
    }
    const authEmail = usernameToEmail(username);

    let credential;
    try {
      credential = await signInWithEmailAndPassword(
        auth,
        authEmail,
        password
      );
    } catch (error) {
      const code = error?.code || "";
      const { SUPERADMIN_USERNAME, SUPERADMIN_DEFAULT_PASSWORD } =
        await import("@/lib/authIdentity");
      const isDefaultSa =
        username === SUPERADMIN_USERNAME &&
        String(password) === SUPERADMIN_DEFAULT_PASSWORD;
      const maybeMissing =
        code === "auth/user-not-found" ||
        code === "auth/invalid-credential" ||
        code === "auth/invalid-login-credentials" ||
        code === "auth/wrong-password";

      if (isDefaultSa && maybeMissing) {
        const { loginAsDefaultSuperAdmin } = await import("@/lib/bootstrap");
        const result = await loginAsDefaultSuperAdmin();
        credential = { user: result.user };
      } else {
        throw error;
      }
    }

    rememberLastUsername(username);
    if (remember) {
      saveDeviceLogin({ username, password });
    } else {
      clearDeviceLogin();
    }
    return credential.user;
  };

  const changePassword = async (currentPassword, newPassword) => {
    const { changeCurrentUserPassword } = await import("@/lib/bootstrap");
    await changeCurrentUserPassword(currentPassword, newPassword);
    const username =
      profile?.username || extractUsername(user?.email || "") || "";
    if (username) {
      saveDeviceLogin({ username, password: newPassword });
    }
  };

  const logout = async () => {
    clearDeviceLogin();
    await signOut(auth);
    setUser(null);
    setProfile(null);
  };

  const role = normalizeRole(profile?.role) || null;

  const value = useMemo(
    () => ({
      user,
      profile,
      role,
      loading,
      login,
      logout,
      changePassword,
      isSuperAdmin: role === "superadmin",
      isManager: role === "manager",
      isEmployee: role === "employee",
      isInvestor: role === "investor",
      /** QL+ / Chủ ĐT / SA — chỉnh tồn trên form sửa (cùng bậc Kiểm kho) */
      canEditStockQty: roleAtLeast(role, "manager"),
      /** Kế thừa: Chủ ĐT có quyền admin; Quản lý có quyền nhân viên */
      hasAdminAccess: canManageUsers(role),
      hasManagerAccess: roleAtLeast(role, "manager"),
      hasEmployeeAccess: roleAtLeast(role, "employee"),
      canManageUsers: canManageUsers(role),
      canManageEmployees: canManageEmployees(role),
      canManageSystem: canManageSystem(role),
      canManageShop: canManageShop(role),
      canAdjustShopFund: canAdjustShopFund(role),
      canDeleteShopFundEntry: canDeleteShopFundEntry(role),
      canManageProducts: canManageProducts(role),
      canSetInventoryCost: canSetInventoryCost(role),
      canSetSellPrice: canSetSellPrice(role),
      canStocktake: canStocktake(role),
      canDeleteProductGroups: canDeleteProductGroups(role),
      canManageAssets: canManageAssets(role),
      canViewInvestmentCapital: canViewInvestmentCapital(role),
      canViewDividends: canViewDividends(role),
      canManageShareholderCapital: canManageShareholderCapital(role),
      canChooseInventoryFundSource: canChooseInventoryFundSource(role),
      canManageShareholderReceipts: canManageShareholderReceipts(role),
      canOperateShop: canOperateShop(role),
      canEnterIncome: canEnterIncome(role),
      canDeleteSales: canDeleteSales(role),
      canEditSales: canEditSales(role),
      canCloseShift: canCloseShift(role),
      canViewDashboard: canViewDashboard(role),
      homePath: homePathForRole(role),
    }),
    [user, profile, role, loading]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}
