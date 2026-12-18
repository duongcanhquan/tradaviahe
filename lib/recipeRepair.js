/**
 * Bảo vệ món tự pha: bán Trứng luộc phải trừ Trứng nhập (Trứng gà).
 */
import { doc, serverTimestamp, updateDoc } from "firebase/firestore";
import { db } from "./firebase";
import { COST_MODE, PRODUCT_KIND, resolveUnitCost } from "./products";
import { productUsesRecipe } from "./recipe";
import { patchCachedProducts } from "./products";

function normName(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .normalize("NFC");
}

/** NL trứng nhập kho (không phải trứng luộc / bánh mì trứng). */
export function findEggIngredient(products = []) {
  const rows = (products || []).filter(
    (p) => p && p.active !== false && p.kind === PRODUCT_KIND.INGREDIENT
  );
  const exact = rows.find((p) => {
    const n = normName(p.name);
    return n === "trứng" || n === "trứng gà" || n === "trứng nhập";
  });
  if (exact) return exact;
  return rows.find((p) => {
    const n = normName(p.name);
    return n.startsWith("trứng") && !n.includes("luộc") && !n.includes("bánh");
  });
}

export function findBoiledEggProducts(products = []) {
  return (products || []).filter((p) => {
    if (!p || p.active === false) return false;
    if (p.kind === PRODUCT_KIND.INGREDIENT) return false;
    return /trứng\s*luộc/i.test(String(p.name || ""));
  });
}

function recipeAlreadyLinksEgg(product, eggId) {
  if (!eggId || !productUsesRecipe(product)) return false;
  return (Array.isArray(product.recipe) ? product.recipe : []).some(
    (line) =>
      line &&
      !line.virtual &&
      String(line.productId || "") === String(eggId) &&
      (Number(line.qty) || 0) > 0
  );
}

/**
 * Đảm bảo mỗi “Trứng luộc” có CT: 1 quả Trứng nhập / suất.
 * Giữ dòng ảo (công sức…) nếu đã có. Trả về số món đã sửa.
 */
export async function ensureBoiledEggRecipe(products = []) {
  const egg = findEggIngredient(products);
  if (!egg?.id) return 0;

  const boiled = findBoiledEggProducts(products);
  if (!boiled.length) return 0;

  const byId = Object.fromEntries(
    (products || []).filter((p) => p?.id).map((p) => [p.id, p])
  );
  let fixed = 0;

  for (const dish of boiled) {
    const linked = recipeAlreadyLinksEgg(dish, egg.id);
    const needsMeta =
      dish.costMode !== COST_MODE.RECIPE ||
      (Number(dish.inStock) || 0) !== 0;
    if (linked && !needsMeta) continue;

    let recipe = Array.isArray(dish.recipe) ? [...dish.recipe] : [];
    if (!linked) {
      const priorVirtual = recipe.filter((line) => line && line.virtual === true);
      recipe = [
        {
          productId: egg.id,
          qty: 1,
          unitId: String(egg.unit || "quả"),
          baseQty: 1,
          phase: "serve",
          virtual: false,
        },
        ...priorVirtual.map((line) => ({
          virtual: true,
          name: String(line.name || "").trim() || "Công sức",
          qty: Number(line.qty) || 1,
          unitCost: Math.max(0, Math.round(Number(line.unitCost) || 0)),
          productId: "",
          unitId: "",
          baseQty: Number(line.qty) || 1,
          phase: "serve",
        })),
      ];
    }

    const next = {
      ...dish,
      kind: PRODUCT_KIND.FINISHED,
      costMode: COST_MODE.RECIPE,
      recipe,
      inStock: 0,
    };
    const cost = resolveUnitCost(next, byId);

    await updateDoc(doc(db, "products", dish.id), {
      kind: PRODUCT_KIND.FINISHED,
      costMode: COST_MODE.RECIPE,
      recipe,
      inStock: 0,
      cost,
      packaging: { enabled: false, baseUnit: String(dish.unit || "quả") },
      units: [],
      updatedAt: serverTimestamp(),
    });
    patchCachedProducts({
      [dish.id]: {
        kind: PRODUCT_KIND.FINISHED,
        costMode: COST_MODE.RECIPE,
        recipe,
        inStock: 0,
        cost,
      },
    });
    fixed += 1;
  }

  return fixed;
}
