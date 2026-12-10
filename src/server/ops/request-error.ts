import { getDb } from "@/db/client";
import { SESSION_COOKIE, getSessionUser } from "@/server/auth/sessions";
import type { ErrorSource } from "./error-log";
import { reportError } from "./report";

type RequestInfo = Readonly<{ path: string; method: string; headers: NodeJS.Dict<string | string[]> }>;
type ContextInfo = Readonly<{ routePath: string; routeType: "render" | "route" | "action" | "proxy" }>;

/** Next's own control-flow signals (redirect, not found, dynamic bail-out) are not errors. */
export function isControlFlow(error: unknown): boolean {
  const digest = typeof error === "object" && error !== null && "digest" in error ? String((error as { digest: unknown }).digest) : "";
  return /^(NEXT_REDIRECT|NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK|DYNAMIC_SERVER_USAGE|BAILOUT_TO_CLIENT_SIDE_RENDERING|NEXT_PRERENDER_INTERRUPTED|HANGING_PROMISE_REJECTION)/.test(digest);
}

/** The session token from a raw Cookie header, or null. */
export function sessionTokenOf(cookieHeader: string | string[] | undefined): string | null {
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join("; ") : (cookieHeader ?? "");
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === SESSION_COOKIE) return decodeURIComponent(v.join("=")) || null;
  }
  return null;
}

export const sourceOf = (routeType: ContextInfo["routeType"]): ErrorSource =>
  routeType === "action" ? "action" : routeType === "render" ? "render" : "route";

export async function handleRequestError(error: unknown, request: RequestInfo, context: ContextInfo): Promise<void> {
  if (isControlFlow(error)) return;
  const db = await getDb();
  let companyId: string | null = null;
  const token = sessionTokenOf(request.headers.cookie);
  if (token) {
    try {
      companyId = (await getSessionUser(db, token))?.companyId ?? null;
    } catch {
      companyId = null;
    }
  }
  await reportError(db, { source: sourceOf(context.routeType), route: context.routePath || request.path, error, companyId });
}
