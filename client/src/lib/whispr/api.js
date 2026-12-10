/** Browser client for the Whispr API. Authentication is carried by the API's HttpOnly cookie. */
export const API_ORIGIN = (process.env.NEXT_PUBLIC_WHISPR_API_ORIGIN || "http://127.0.0.1:8080").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const REQUEST_TIMEOUT_MS = 30000;

export async function apiRequest(path, { method = "GET", body, signal } = {}) {
  const headers = {};
  if (method !== "GET" && method !== "HEAD") headers["X-Whispr-CSRF"] = "1";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // A hung request must not hold the account lock forever; a timeout is reported like a network failure.
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`${API_ORIGIN}${path}`, {
      method, credentials: "include", cache: "no-store", headers,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    if (timeout.aborted && !signal?.aborted) throw new TypeError("request_timeout");
    throw error;
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, data.error || "request_failed");
  return data;
}

export function startGoogleSignIn() {
  window.location.assign(`${API_ORIGIN}/auth/google`);
}
export const signOut = () => apiRequest("/auth/logout", { method: "POST" });
