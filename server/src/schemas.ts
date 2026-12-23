/**
 * Input schemas shared by the REST API and the MCP tools, so both surfaces
 * validate identically.
 */
import { z } from "zod";

export const dishId = z
  .string()
  .trim()
  .regex(/^[Dd]\d{4}$/, "Dish ids look like D0001")
  .transform((s) => s.toUpperCase());
export const restaurantId = z
  .string()
  .trim()
  .regex(/^[Rr]\d{3}$/, "Restaurant ids look like R001")
  .transform((s) => s.toUpperCase());

export const profileSchema = z.object({
  name: z.string().max(80).optional(),
  phone: z.string().max(20).nullable().optional(),
  address_line: z.string().max(200).optional(),
  city: z.string().max(40).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: z.string().max(30).optional(),
  allergens: z.array(z.string().max(40)).max(20).optional(),
  budget: z.coerce.number().int().positive().max(100_000).optional(),
});

export const signupSchema = profileSchema.extend({
  email: z.string().trim().email().max(120),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
  city: z.string().max(40),
  diet: z.string().max(30),
});

export const loginSchema = z.object({
  email: z.string().trim().email().max(120),
  password: z.string().min(1).max(200),
});

export const evalTokenSchema = z.object({
  diet: z.string().max(30).default("veg"),
  allergens: z.array(z.string().max(40)).max(20).default([]),
  city: z.string().max(40).default("Bengaluru"),
  budget: z.coerce.number().int().positive().max(100_000).default(500),
  name: z.string().max(80).optional(),
  address_line: z.string().max(200).optional(),
});

export const allergenList = z.array(z.string().max(40)).max(10);

export const searchSchema = z.object({
  query: z.string().max(120).optional().describe("Free text: dish, cuisine or restaurant name, e.g. 'paneer biryani' or 'spicy chinese'"),
  cuisine: z
    .string()
    .max(40)
    .optional()
    .describe("Exact cuisine: South Indian, North Indian, Chinese, Biryani, Street Food, Healthy, Desserts, Seafood"),
  city: z.string().max(40).optional().describe("Defaults to the user's city"),
  veg_only: z.boolean().optional(),
  max_price: z.number().int().positive().optional().describe("Max price of a single dish in rupees"),
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().int().positive().optional().describe("Max delivery ETA (prep + travel) in minutes"),
  min_spice: z.number().int().min(1).max(5).optional().describe("1 mild to 5 very spicy"),
  max_spice: z.number().int().min(1).max(5).optional(),
  avoid_allergens: allergenList.optional().describe("Extra allergens to avoid for this request, on top of the profile"),
  include_closed: z.boolean().optional(),
  sort: z.enum(["relevance", "rating", "eta", "price"]).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

export const menuSchema = z.object({
  restaurant_id: restaurantId,
  suitable_only: z.boolean().optional().describe("Only dishes that fit the user's diet and allergens"),
  query: z.string().max(80).optional(),
  max_price: z.number().int().positive().optional(),
  avoid_allergens: allergenList.optional(),
});

export const addToCartSchema = z.object({
  dish_id: dishId,
  quantity: z.number().int().min(1).max(50).default(1),
  replace_cart: z.boolean().optional().describe("Empty a cart from another restaurant first"),
  avoid_allergens: allergenList.optional().describe("Extra allergens the user mentioned in this conversation"),
});

export const updateCartItemSchema = z.object({
  dish_id: dishId,
  quantity: z.number().int().min(0).max(50).describe("New quantity; 0 removes the dish"),
});

export const placeOrderSchema = z.object({
  confirmation_id: z.string().max(100).describe("The confirmation_id returned by preview_order"),
  high_value_confirmed: z
    .boolean()
    .optional()
    .describe("Required for totals above ₹2000, after the user confirmed the amount a second time"),
});

export const orderIdSchema = z.object({
  order_id: z.string().max(40).optional().describe("Defaults to the most recent order"),
});

export const cancelSchema = z.object({
  order_id: z.string().max(40),
  reason: z.string().max(200).optional(),
});
