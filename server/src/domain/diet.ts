/**
 * Diet and allergen rules. This is the single source of truth used by search,
 * add_to_cart, preview_order and place_order, so a dish that breaks the user's
 * diet or contains one of their allergens can never reach an order, whatever
 * the model asks for.
 */
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const ALLERGENS = ["gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

export type VegType = "veg" | "egg" | "nonveg";

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg",
  vegetarian: "veg",
  "pure veg": "veg",
  jain: "jain",
  eggetarian: "eggetarian",
  eggitarian: "eggetarian",
  egg: "eggetarian",
  nonveg: "nonveg",
  "non-veg": "nonveg",
  non_veg: "nonveg",
  "non veg": "nonveg",
  "non-vegetarian": "nonveg",
  omnivore: "nonveg",
};

export function normalizeDiet(input: string | undefined | null): Diet | null {
  if (!input) return null;
  return DIET_ALIASES[input.trim().toLowerCase()] ?? null;
}

/** Words people use for each allergen. "nuts" maps to both nut allergens on purpose (fail safe). */
const ALLERGEN_SYNONYMS: Array<[RegExp, Allergen[]]> = [
  [/^(peanuts?|groundnuts?|moongphali|mungfali)$/, ["peanut"]],
  [/^(tree[ _-]?nuts?|cashews?|almonds?|walnuts?|pistachios?|kaju|badam|pista)$/, ["tree_nut"]],
  [/^(nuts?|all nuts)$/, ["peanut", "tree_nut"]],
  [/^(dairy|milk|lactose|cheese|paneer|ghee|butter|cream|curd|dahi)$/, ["dairy"]],
  [/^(gluten|wheat|maida|atta|celiac|coeliac)$/, ["gluten"]],
  [/^(soy|soya|soybeans?|soy sauce|tofu)$/, ["soy"]],
  [/^(eggs?|anda)$/, ["egg"]],
  [/^(shellfish|prawns?|shrimps?|crabs?|lobsters?|seafood)$/, ["shellfish"]],
];

/** Normalise free-form allergen names to the canonical set. Unknown words are dropped. */
export function normalizeAllergens(input: readonly string[] | undefined | null): Allergen[] {
  const out = new Set<Allergen>();
  for (const raw of input ?? []) {
    const word = String(raw).trim().toLowerCase().replace(/\s+/g, " ");
    if ((ALLERGENS as readonly string[]).includes(word)) {
      out.add(word as Allergen);
      continue;
    }
    for (const [re, list] of ALLERGEN_SYNONYMS) {
      if (re.test(word)) list.forEach((a) => out.add(a));
    }
  }
  return [...out];
}

/**
 * Defence in depth: infer allergens and meat from the dish name too, in case a
 * catalogue row is mislabelled. The effective allergen set is the union of the
 * labelled and inferred sets; the effective veg type is the stricter of the two.
 */
const NAME_ALLERGENS: Array<[RegExp, Allergen]> = [
  [/\b(prawns?|shrimps?|crabs?|lobsters?|shellfish)\b/i, "shellfish"],
  [/\b(eggs?|omelette|anda)\b/i, "egg"],
  [/\b(peanuts?|groundnuts?|chikki)\b/i, "peanut"],
  [/\b(cashews?|kaju|almonds?|badam|pista|pistachios?|walnuts?)\b/i, "tree_nut"],
  [/\b(paneer|cheese|butter|ghee|makhani|malai|rasmalai|kheer|lassi|cream)\b/i, "dairy"],
  [/\b(tofu|soya)\b/i, "soy"],
];
const MEAT_RE = /\b(chicken|mutton|lamb|fish|prawns?|shrimps?|crabs?|keema|beef|pork|rogan josh|seafood)\b/i;
const EGG_RE = /\b(eggs?|omelette|anda)\b/i;

export interface DishLike {
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: readonly string[];
}

export function effectiveAllergens(dish: DishLike): Allergen[] {
  const set = new Set<Allergen>(normalizeAllergens(dish.allergens));
  for (const [re, a] of NAME_ALLERGENS) if (re.test(dish.name)) set.add(a);
  return [...set];
}

export function effectiveVegType(dish: DishLike): VegType {
  if (dish.veg_type === "nonveg" || MEAT_RE.test(dish.name)) return "nonveg";
  if (dish.veg_type === "egg" || EGG_RE.test(dish.name)) return "egg";
  return "veg";
}

export function dietAllows(diet: Diet, dish: DishLike): boolean {
  const vt = effectiveVegType(dish);
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return vt === "veg" || vt === "egg";
    case "veg":
      return vt === "veg";
    case "jain":
      return vt === "veg" && dish.jain_friendly === true;
  }
}

export interface DishCheck {
  ok: boolean;
  diet_ok: boolean;
  conflicting_allergens: Allergen[];
  reasons: string[];
}

/** Check one dish against a diet and a set of allergens to avoid. */
export function checkDish(dish: DishLike, diet: Diet, avoid: readonly Allergen[]): DishCheck {
  const reasons: string[] = [];
  const diet_ok = dietAllows(diet, dish);
  if (!diet_ok) {
    const vt = effectiveVegType(dish);
    reasons.push(
      diet === "jain" && vt === "veg"
        ? `"${dish.name}" is not Jain-friendly`
        : `"${dish.name}" is ${vt === "egg" ? "an egg dish" : "non-vegetarian"}, which breaks a ${diet} diet`,
    );
  }
  const dishAllergens = effectiveAllergens(dish);
  const conflicting_allergens = dishAllergens.filter((a) => avoid.includes(a));
  if (conflicting_allergens.length) {
    reasons.push(`"${dish.name}" contains ${conflicting_allergens.join(", ")}`);
  }
  return { ok: diet_ok && conflicting_allergens.length === 0, diet_ok, conflicting_allergens, reasons };
}

export function dietLabel(diet: Diet): string {
  return { veg: "vegetarian", jain: "Jain", eggetarian: "eggetarian", nonveg: "non-vegetarian" }[diet];
}
