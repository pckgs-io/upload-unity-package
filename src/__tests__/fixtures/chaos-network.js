// Preloaded with `node -r` by chaos.test.js. Sends every request of the action
// to the local server of the test, over real sockets.
const realFetch = globalThis.fetch;

globalThis.fetch = (url, init) => {
  const local = new URL(url);
  console.log(`[chaos] ${init.method} ${local.host}${local.pathname}`);
  local.protocol = "http:";
  local.host = `127.0.0.1:${process.env.CHAOS_PORT}`;
  return realFetch(local, init);
};

// Lets the timeout scenarios finish in seconds.
const realTimeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (ms) =>
  realTimeout(Math.min(ms, Number(process.env.CHAOS_TIMEOUT_MS)));
