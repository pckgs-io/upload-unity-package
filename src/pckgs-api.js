const BASE_URL = "https://registry.pckgs.io";

const API_TIMEOUT_MS = 60 * 1000;
const UPLOAD_TIMEOUT_MS = 15 * 60 * 1000;
const RETRY_DELAYS_MS = [500, 1500];
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

async function sendHttpRequest({
  url,
  method = "POST",
  body,
  headers = {},
  accessToken,
  timeout = API_TIMEOUT_MS,
  retryStatuses = RETRY_STATUSES,
  retryNetworkErrors = true,
}) {
  const { origin, pathname } = new URL(url);
  // Without the query string: a storage URL carries its signature there.
  const target = `${method} ${origin}${pathname}`;

  for (let attempt = 0; ; attempt++) {
    let error;
    let retry = retryNetworkErrors;

    try {
      const response = await fetch(url, {
        method,
        body,
        headers: {
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          ...headers,
        },
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
      });
      // Rejects when the connection drops in the middle of the response.
      const data = await response.text();

      if (response.ok) {
        try {
          return JSON.parse(data);
        } catch {
          return data;
        }
      }

      const detail = accessToken ? data.replaceAll(accessToken, "***") : data;
      error = new Error(`Request failed: ${response.status} ${detail.slice(0, 1000)}`);
      retry = retryStatuses.has(response.status);
    } catch (cause) {
      const reason = cause.cause?.message || cause.cause?.code || cause.message;
      error = new Error(`Request failed: ${target}: ${reason}`);
    }

    if (!retry || attempt >= RETRY_DELAYS_MS.length) throw error;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}

async function startPublish(organizationSlug, { isPublic }, accessToken) {
  return sendHttpRequest({
    url: `${BASE_URL}/uploads`,
    method: "POST",
    body: JSON.stringify({
      orgId: organizationSlug,
      isPublic,
      type: "UnityPackage",
    }),
    accessToken,
    headers: { "Content-Type": "application/json" },
  });
}

async function uploadToStorage(url, fileBuffer) {
  return sendHttpRequest({
    url,
    method: "PUT",
    body: fileBuffer,
    headers: { "Content-Type": "application/gzip" },
    timeout: UPLOAD_TIMEOUT_MS,
  });
}

// Finalize publishes the package and then deletes the session, so it must not be
// sent again while the first request may still be running or has succeeded. Only
// 429 is retried: the server rejects that before doing anything.
async function completePublish({ sessionId }, accessToken) {
  return sendHttpRequest({
    url: `${BASE_URL}/uploads/${sessionId}/finalize`,
    method: "GET",
    accessToken,
    timeout: UPLOAD_TIMEOUT_MS,
    retryStatuses: new Set([429]),
    retryNetworkErrors: false,
  });
}

module.exports = { startPublish, uploadToStorage, completePublish };
