import { handleLocalApi } from './localBackend';

const API_BASE = '/api';
export const IS_STANDALONE = import.meta.env.VITE_STANDALONE === 'true';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

type Params = Record<string, string | number | boolean | null | undefined>;

interface ApiInit {
  method?: string;
  json?: unknown;
  params?: Params;
  headers?: Record<string, string>;
}

// FastAPI returns `detail` as a string for our errors and as a list for validation errors.
function formatDetail(detail: unknown): string {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((e: { loc?: unknown[]; msg?: string }) => {
        const field = Array.isArray(e.loc) ? e.loc.filter(p => p !== 'body' && p !== 'query').join('.') : '';
        return field ? `${field}: ${e.msg}` : (e.msg ?? 'Invalid value');
      })
      .join('\n');
  }
  return 'Request failed';
}

/** fetch wrapper: routes to browser localStorage backend in standalone mode, or FastAPI /api locally. */
export async function api<T = unknown>(path: string, init: ApiInit = {}): Promise<T> {
  if (IS_STANDALONE) {
    return handleLocalApi<T>(path, init.method ?? 'GET', init.json, init.params);
  }
  let url = `${API_BASE}${path}`;
  if (init.params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(init.params)) {
      if (v !== undefined && v !== null) qs.set(k, String(v));
    }
    const s = qs.toString();
    if (s) url += `?${s}`;
  }

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: init.method ?? 'GET',
      headers: {
        ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
      body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the TrianglePlanner server. Is it still running?');
  }

  if (!resp.ok) {
    let message = `Request failed (HTTP ${resp.status})`;
    try {
      const body = await resp.json();
      if (body && body.detail !== undefined) message = formatDetail(body.detail);
    } catch {
      /* non-JSON error body: keep the generic message */
    }
    throw new ApiError(resp.status, message);
  }
  if (resp.status === 204) return undefined as T;
  return (await resp.json()) as T;
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
