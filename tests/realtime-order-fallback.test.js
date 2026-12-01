const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

for (const file of [
  "deploy-ready/pos/app.js",
  "deploy-ready/delivery/app.js",
  "deploy-ready/self-order/app.js"
]) {
  const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const callbacks = new Map();
  const refreshes = [];
  let now = 600000;
  let connected = true;
  const context = vm.createContext({
    Date: { now: () => now },
    supabaseClient: {
      realtime: { isConnected: () => connected },
      channel(name) {
        return {
          on() { return this; },
          subscribe(callback) {
            callbacks.set(name, callback);
            return this;
          }
        };
      }
    },
    IS_SELF_ORDER_APP: false,
    localDbReady: true,
    navigator: { onLine: true },
    view: "cash",
    pruneDeletedSyncedOrdersFromSupabase() {},
    supabaseReadable: () => true,
    requestLiveOrderRefresh: options => refreshes.push(options)
  });
  vm.runInContext([
    ...source.matchAll(/^const EGRESS_SAVER_.*$/gm),
    ...source.matchAll(/^(?:let|const) (?:supabaseRealtime|realtimeFallbackLast|deletedOrderSweepNextAt).*$/gm)
  ].map(match => match[0]).join("\n"), context);
  vm.runInContext(source.slice(
    source.indexOf("function setupSupabaseRealtime()"),
    source.indexOf("function requestLiveOrderRefresh(")
  ), context);
  vm.runInContext(source.match(/^async function pollRealtimeFallback\(\) \{[\s\S]*?^\}/m)[0], context);
  const run = code => vm.runInContext(code, context);
  run("setupSupabaseRealtime()");
  const ordersStatus = callbacks.get("omnipos-orders-realtime");
  callbacks.get("omnipos-products-realtime")("SUBSCRIBED");
  assert.equal(run('supabaseRealtimeReasonHealthy("orders")'), false, file);
  ordersStatus("SUBSCRIBED");
  now += 600000;
  assert.equal(run('supabaseRealtimeReasonHealthy("orders")'), true, file);
  run("pollRealtimeFallback()");
  now += 30000;
  run("pollRealtimeFallback()");
  assert.equal(refreshes.length, 1, file);
  assert.equal(refreshes[0].force, false, file);
  connected = false;
  run("pollRealtimeFallback()");
  assert.equal(refreshes.length, 2, file);
  assert.equal(refreshes[1].force, true, file);
  ordersStatus("CHANNEL_ERROR");
  assert.equal(refreshes[2].reason, "realtime-unhealthy", file);
  connected = true;
  assert.equal(run('supabaseRealtimeReasonHealthy("orders")'), false, file);
  ordersStatus("SUBSCRIBED");
  assert.equal(run('supabaseRealtimeReasonHealthy("orders")'), true, file);
}
