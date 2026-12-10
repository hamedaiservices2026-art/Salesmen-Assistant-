import type { Instrumentation } from "next";

/**
 * Every server error Next.js catches while rendering a page, running a server action or a route
 * handler is counted in the owner's error log (plan 4 F): the route pattern (`/app/close`, never
 * the URL with its ids), the error's class and its scrubbed message, and the caller's company when
 * the session cookie names one. Nothing of the request (body, query, headers) is kept.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { handleRequestError } = await import("@/server/ops/request-error");
    await handleRequestError(error, request, context);
  } catch {
    /* never fail the error path */
  }
};
