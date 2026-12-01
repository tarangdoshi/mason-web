export class ApiError extends Error {
  status: number;
  /** The API's machine-readable error code (e.g. "NOT_ASSIGNED"), when it sent one. */
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function getApiBaseUrl() {
  if (process.env.VERCEL_ENV === "preview" && !process.env.NEXT_PUBLIC_API_URL) {
    throw new ApiError("Backend submission is unavailable in this Preview. Please review the frontend; production lead capture is unchanged.", 503);
  }
  return process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:4000";
}

type ApiFetchOptions = {
  method?: "GET" | "POST" | "PATCH";
  token?: string;
  body?: unknown;
  cache?: RequestCache;
  headers?: Record<string, string>;
};

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const headers = new Headers();
  headers.set("Accept", "application/json");

  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  if (options.token) {
    headers.set("Authorization", `Bearer ${options.token}`);
  }

  for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value);

  const response = await fetch(`${getApiBaseUrl()}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: options.cache ?? "no-store"
  });

  if (!response.ok) {
    let message = "Request failed.";
    let code: string | undefined;

    try {
      const payload = (await response.json()) as { error?: string; code?: unknown };
      message = payload.error || message;
      code = typeof payload.code === "string" ? payload.code : undefined;
    } catch {
      message = response.statusText || message;
    }

    throw new ApiError(message, response.status, code);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export function getPublicApiBaseUrl() {
  return getApiBaseUrl();
}
