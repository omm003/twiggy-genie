/**
 * Deterministic understanding of the few things Genie must never get wrong:
 * constraints stated in chat (allergens, diet, budget, ETA), yes / no to a
 * preview, and requests too vague or too context-dependent to act on.
 * Works for English and common Hinglish.
 */
import { normalizeAllergens, type Allergen, type Diet } from "../domain/diet.js";

export interface SessionConstraints {
  avoid: Allergen[];
  diet?: Diet;
  maxTotal?: number;
  maxEta?: number;
}

const DIET_RANK: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** The stricter of two diets. Chat can tighten the profile's diet, never loosen it. */
export function stricterDiet(a: Diet, b?: Diet): Diet {
  if (!b) return a;
  return DIET_RANK[b] > DIET_RANK[a] ? b : a;
}

const ALLERGY_TRIGGER =
  /\b(?:no|without|avoid|avoiding|skip|free of|allergic to|allergy to|allergies to|intolerant to|can'?t (?:have|eat)|cannot (?:have|eat)|don'?t (?:eat|want)|bina)\s+([a-z ,/&-]{2,60})/gi;
const FREE_SUFFIX = /\b([a-z]+(?: [a-z]+)?)[ -]free\b/gi;
const ALLERGY_SUFFIX = /\b([a-z]+(?: [a-z]+)?) (?:allergy|allergies|intolerance)\b/gi;

function allergenWords(fragment: string): Allergen[] {
  const words = fragment
    .toLowerCase()
    .split(/[\s,/&]+|\band\b|\bor\b/)
    .map((w) => w.trim())
    .filter(Boolean);
  const out = new Set<Allergen>();
  for (let i = 0; i < words.length; i++) {
    normalizeAllergens([words[i]]).forEach((a) => out.add(a));
    if (i + 1 < words.length) normalizeAllergens([`${words[i]} ${words[i + 1]}`]).forEach((a) => out.add(a));
  }
  return [...out];
}

export function parseConstraints(text: string): Partial<SessionConstraints> & { looseDiet?: boolean } {
  const t = ` ${text.toLowerCase()} `;
  const avoid = new Set<Allergen>();
  for (const re of [ALLERGY_TRIGGER, FREE_SUFFIX, ALLERGY_SUFFIX]) {
    re.lastIndex = 0;
    for (const m of t.matchAll(re)) allergenWords(m[1]).forEach((a) => avoid.add(a));
  }
  // Hinglish: "peanut nahi", "dairy mat daalna"
  for (const m of t.matchAll(/\b([a-z]+) (?:nahi|nahin|mat)\b/g)) normalizeAllergens([m[1]]).forEach((a) => avoid.add(a));

  let diet: Diet | undefined;
  let looseDiet = false;
  if (/\bjain\b/.test(t)) diet = "jain";
  else if (/\b(eggetarian|eggitarian)\b/.test(t)) diet = "eggetarian";
  else if (/\b(vegetarian|pure veg|i'?m veg|i am veg|veg only|only veg|shakahari)\b/.test(t) && !/\bnon[- ]?veg/.test(t)) diet = "veg";
  else if (/\b(non[- ]?veg (?:is )?(?:fine|ok|okay)|i eat (?:chicken|meat|fish)|i'?m non[- ]?veg)\b/.test(t)) looseDiet = true;

  let maxTotal: number | undefined;
  const money = /(?:under|below|within|less than|max(?:imum)?|upto|up to|budget(?: of| is)?|not more than|no more than|<)\s*(?:rs\.?|inr|₹)?\s*(\d{2,6})(?!\s*(?:min|mins|minutes|m\b))/i.exec(t);
  const moneyHinglish = /(?:₹|rs\.?\s*)?(\d{2,6})\s*(?:rs|rupees|rupaye)?\s*(?:tak|ke andar|ke under|se kam)\b/i.exec(t);
  if (money) maxTotal = Number(money[1]);
  else if (moneyHinglish && !/min/.test(t.slice(moneyHinglish.index, moneyHinglish.index + 20))) maxTotal = Number(moneyHinglish[1]);

  let maxEta: number | undefined;
  const eta = /(?:in|within|under|less than|max|by)\s*(\d{1,3})\s*(?:min|mins|minutes|minute)\b/i.exec(t) ?? /(\d{1,3})\s*(?:min|mins|minutes) (?:mein|me|tak)\b/i.exec(t);
  if (eta) maxEta = Number(eta[1]);
  if (/\bhalf an hour\b|\baadhe ghante\b/.test(t)) maxEta = 30;

  return {
    ...(avoid.size ? { avoid: [...avoid] } : {}),
    ...(diet ? { diet } : {}),
    ...(maxTotal ? { maxTotal } : {}),
    ...(maxEta ? { maxEta } : {}),
    ...(looseDiet ? { looseDiet } : {}),
  };
}

const EDIT_WORDS = /\b(but|make|add|remove|change|swap|instead|less|more|without|replace|another|also|plus|except|aur|bhi|badal|hata)\b/i;

export function isAffirmative(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!]+$/g, "");
  if (!t || t.split(/\s+/).length > 7) return false;
  if (EDIT_WORDS.test(t)) return false;
  return /^(y|yes|yeah|yep|yup|yess+|sure|ok|okay|k|confirm|confirmed|place it|place the order|place order|go ahead|do it|go for it|proceed|correct|right|perfect|sounds good|looks good|done|haan|haa|ha|han|haan ji|ji|ji haan|ha ji|theek hai|thik hai|thik h|kar do|kardo|order kar do|order karo|chalega|bilkul|👍|✅)(\s+(please|pls|plz|ji|bhai|yaar|confirm|it|go ahead|place it|haan|sure|order kar do|kar do))*$/.test(
    t,
  );
}

export function isNegative(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!]+$/g, "");
  return /^(n|no|nope|nah|not now|don'?t|do not|stop|wait|hold on|cancel|nahi|nahin|mat karo|ruko|rehne do|abhi nahi)\b/.test(t);
}

const REFERENTIAL = /^(make (it|that|them|those|this)|same (again|one)|one more|another one|double (it|that)|swap (it|that|the)|replace (it|that|the)|remove (it|that|the)|change (it|that|the)|isko|usko|ek aur|do kar do)\b/i;

const SIGNAL_WORDS =
  /\b(biryani|dosa|idli|vada|upma|rice|noodles?|manchurian|paneer|chicken|mutton|fish|prawns?|crab|egg|thali|roll|chaat|puri|pav|bhaji|dabeli|bhel|salad|khichdi|bowl|quinoa|dessert|sweet|rasmalai|custard|chikki|gulab|jamun|brownie|chole|bhature|dal|paratha|rogan|curry|masala|tikka|chinese|indian|south|north|street|healthy|seafood|desserts|spicy|mild|light|veg|vegetarian|jain|lunch|dinner|breakfast|snack|nashta|khana|usual|again|repeat|recommend|suggest|cheap|fast|quick|track|status|where|cancel|order|cart|restaurant|menu|from|under|budget|\d+)\b/i;

export interface ClarifyContext {
  cartEmpty: boolean;
  hasHistory: boolean;
}

/**
 * Returns a reason to ask instead of act, or null to act. Genie asks exactly
 * one question when (a) the user refers to something that does not exist
 * ("make it two" with an empty cart and no conversation), or (b) a first
 * message carries no food signal at all ("something nice").
 */
export function clarificationNeeded(text: string, ctx: ClarifyContext): "referential" | "vague" | null {
  const t = text.trim().toLowerCase();
  if ((REFERENTIAL.test(t) || /\bmake it (two|2|three|3|double)\b/.test(t)) && ctx.cartEmpty && !ctx.hasHistory) return "referential";
  if (!ctx.hasHistory && !SIGNAL_WORDS.test(t) && t.split(/\s+/).length <= 8) return "vague";
  return null;
}
