/**
 * Domain errors carry a stable machine-readable code. The HTTP layer maps them
 * to status codes; the MCP layer returns them as tool errors (isError: true)
 * so the calling model can read the code and recover.
 */
export type ErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION"
  | "CONFLICT"
  | "RESTAURANT_CLOSED"
  | "CART_EMPTY"
  | "CART_RESTAURANT_MISMATCH"
  | "CART_CHANGED"
  | "DIET_VIOLATION"
  | "ALLERGEN_VIOLATION"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_USED"
  | "HIGH_VALUE_CONFIRMATION_REQUIRED"
  | "CANCEL_NOT_ALLOWED"
  | "RATE_LIMITED";

const HTTP_STATUS: Record<ErrorCode, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 400,
  CONFLICT: 409,
  RESTAURANT_CLOSED: 409,
  CART_EMPTY: 409,
  CART_RESTAURANT_MISMATCH: 409,
  CART_CHANGED: 409,
  DIET_VIOLATION: 422,
  ALLERGEN_VIOLATION: 422,
  CONFIRMATION_REQUIRED: 400,
  CONFIRMATION_INVALID: 403,
  CONFIRMATION_EXPIRED: 410,
  CONFIRMATION_USED: 409,
  HIGH_VALUE_CONFIRMATION_REQUIRED: 428,
  CANCEL_NOT_ALLOWED: 409,
  RATE_LIMITED: 429,
};

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
  }
  get status() {
    return HTTP_STATUS[this.code];
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) } };
  }
}
