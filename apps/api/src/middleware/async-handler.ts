import type { NextFunction, Request, RequestHandler, Response } from "express";

/**
 * Express 4 does not await async route handlers — a rejected promise from one becomes an
 * unhandled rejection, which crashes the entire Node process (confirmed live: one malformed
 * request took the whole API down, not just that request). Every async handler must be wrapped
 * in this so errors reach the error-handling middleware in server.ts instead.
 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
