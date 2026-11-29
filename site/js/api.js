// Calls to this site's own API (/api/...). The session is a cookie the
// browser sends by itself; nothing about it is kept in JavaScript.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status; // 0: the server could not be reached
    this.code = code;
  }
}

export async function call(method, path, body) {
  const text = body === undefined ? undefined : JSON.stringify(body);
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: text === undefined ? {} : { 'Content-Type': 'application/json' },
      body: text,
      credentials: 'same-origin',
      cache: 'no-store',
      // lets a small upload finish even if the page is closed right after saving
      keepalive: text !== undefined && text.length < 30_000,
    });
  } catch {
    throw new ApiError(0, 'offline', 'Could not reach the server. Check your connection.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* not JSON: handled below */
  }
  if (!res.ok || data == null) {
    // 5xx without our own error body is the hosting layer, i.e. "try later"
    throw new ApiError(res.status, data?.error?.code || 'http', data?.error?.message || `The server answered with an error (${res.status}). Try again in a moment.`);
  }
  return data;
}
