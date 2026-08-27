// Client-side session storage for the bearer token issued by POST /auth/signup|login
// (apps/api ADR-017). localStorage, not a cookie — this app has no server-rendered
// authenticated routes to protect, only client-side fetches from lib/api-client.ts.
const TOKEN_KEY = "auth_token";

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}
