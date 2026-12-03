const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(
  /\/$/,
  "",
);

export async function request(path, { token, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let message = `Lỗi máy chủ (${response.status})`;
    try {
      const body = await response.json();
      const detail = body.detail;
      message = Array.isArray(detail)
        ? detail.map((item) => item.msg).join(", ")
        : detail || body.message || message;
    } catch {
      // Keep the HTTP status message when the server does not return JSON.
    }
    throw new Error(message);
  }

  return response.status === 204 ? null : response.json();
}

export { API_BASE };
