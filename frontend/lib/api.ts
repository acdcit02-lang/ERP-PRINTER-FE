const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(
  /\/$/,
  ''
);

export function getApiBase(): string {
  return API_BASE;
}

export async function api<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
  const res = await fetch(url, options);
  let data: unknown = null;
  const text = await res.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const errObj = data as { error?: string; message?: string } | null;
    const msg = errObj?.error || errObj?.message || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}
