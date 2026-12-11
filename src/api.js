/**
 * Client de l'API du serveur SVI. La session est portée par un cookie httpOnly ;
 * l'en-tête x-svi-request est exigé par le serveur sur toute requête qui modifie (protection CSRF).
 */

export class ApiError extends Error {
  constructor(status, data) {
    super(data?.error ?? `Erreur ${status}`);
    this.status = status;
    this.data = data ?? {};
  }
}

let onUnauthorized = () => {};

/** Appelé quand le serveur répond 401 (session expirée) : l'interface revient à l'écran de connexion. */
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

async function request(method, path, body, { binary = null, fileName = "", silent401 = false } = {}) {
  const headers = { accept: "application/json" };
  if (method !== "GET") headers["x-svi-request"] = "1";
  let payload;
  if (binary) {
    headers["content-type"] = "application/octet-stream";
    headers["x-file-name"] = encodeURIComponent(fileName);
    payload = binary;
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, { method, headers, body: payload, credentials: "same-origin" });
  } catch {
    throw new ApiError(0, { error: "Serveur injoignable. Vérifiez la connexion Internet puis réessayez." });
  }
  const data = (response.headers.get("content-type") ?? "").includes("json") ? await response.json() : null;
  if (!response.ok) {
    if (response.status === 401 && !silent401 && !data?.mfaRequired) onUnauthorized();
    throw new ApiError(response.status, data);
  }
  return data;
}

export const api = {
  get: (path, options) => request("GET", path, undefined, options),
  post: (path, body, options) => request("POST", path, body ?? {}, options),
  put: (path, body) => request("PUT", path, body),
  patch: (path, body) => request("PATCH", path, body),
  delete: (path) => request("DELETE", path),
  upload: (path, file, fileName) => request("POST", path, undefined, { binary: file, fileName }),
};
