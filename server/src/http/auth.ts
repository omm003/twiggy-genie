import type { NextFunction, Request, Response } from "express";
import { AppError } from "../domain/errors.js";
import { verifyToken, type TokenInfo, type User } from "../services/users.js";

declare module "express-serve-static-core" {
  interface Request {
    user?: User;
    tokenInfo?: TokenInfo;
    bearer?: string;
  }
}

export function bearerFrom(req: Request): string | null {
  const h = req.headers.authorization;
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1].trim() : null;
}

/** Requires a valid Twiggy bearer token and attaches the user. */
export async function requireUser(req: Request, _res: Response, next: NextFunction) {
  const token = bearerFrom(req);
  const info = await verifyToken(token);
  if (!info) return next(new AppError("UNAUTHORIZED", "Missing or invalid bearer token."));
  req.user = info.user;
  req.tokenInfo = info;
  req.bearer = token!;
  next();
}

export function user(req: Request): User {
  if (!req.user) throw new AppError("UNAUTHORIZED", "Not signed in.");
  return req.user;
}
