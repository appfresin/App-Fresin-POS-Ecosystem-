const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { test } = require("node:test");

const interval = 10 * 60_000;
for (const file of ["deploy-ready/pos/app.js", "deploy-ready/delivery/app.js"]) {
  const source = fs.readFileSync(file, "utf8");

  function terminal(clock, server) {
    const callbacks = new Map();
    const events = new Map();
    const state = { orders: [
      ...["first", "second", "third"].map(id => ({ supabaseId: id, syncStatus: "synced" })),
      { supabaseId: "pending", syncStatus: "pending" }
    ] };
    let checks = 0;
    let fail = false;
    const browser = { onLine: true };
    const context = vm.createContext({
      Date: { now: () => clock.time },
      state, navigator: browser, IS_SELF_ORDER_APP: false, localDbReady: true, realtimeOrdersLoading: false, view: "cash",
      console: { warn() {} },
      window: { addEventListener: (event, callback) => events.set(event, callback) },
      supabaseClient: {
        realtime: { isConnected: () => browser.onLine },
        channel(name) {
          return {
            on(_event, { table }, handler) { callbacks.set(table, handler); return this; },
            subscribe(handler) { callbacks.set(name, handler); return this; }
          };
        },
        from(table) {
          assert.equal(table, "orders");
          return { select: () => ({ in: async (_field, ids) => {
            checks++;
            if (fail) return { error: new Error("network") };
            return { data: ids.filter(id => server.has(id)).map(id => ({ id })) };
          } }) };
        }
      },
      orderHasPendingLocalSync: () => false,
      supabaseReadable: () => true,
      normalizeState() {}, saveState() {}, shouldRenderAfterRealtimeLoad: () => false,
      queueRealtimeOrderDelta() {}, scheduleRealtimeRefresh() {}, requestLiveOrderRefresh() {},
      processSyncQueue() {}, syncPendingStockMovements() {}, loadStoreSettingsFromSupabase() {},
      loadMasterDataFromSupabase() {}, refreshLimitedStockReservations() {},
      scheduleAutomaticOperationalCleanup() {}, scheduleNativePushTokenRegistration() {}
    });
    const declarations = source.match(/^(?:let|const) (?:deletedOrderSweep|realtimeFallbackLast|supabaseRealtime|EGRESS_SAVER_).*$/gm);
    const extract = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
    vm.runInContext([
      ...declarations,
      extract('window.addEventListener("online"', 'document.addEventListener("visibilitychange"'),
      extract("function setupSupabaseRealtime()", "function requestLiveOrderRefresh("),
      extract("async function pollRealtimeFallback()", "function orderNotificationItemRevision("),
      extract("function syncedOrderCanBePruned(", "function orderMissingFromCompleteLiveRefresh("),
      source.match(/^async function pruneDeletedSyncedOrdersFromSupabase\([^\n]*\n[\s\S]*?^\}/m)[0],
      "setupSupabaseRealtime()"
    ].join("\n"), context);
    return {
      state, browser, status: callbacks.get("omnipos-orders-realtime"),
      receiveDelete: id => callbacks.get("orders")({ eventType: "DELETE", old: { id } }),
      event: name => events.get(name)(),
      checks: () => checks,
      fail: value => { fail = value; },
      async tick() {
        await vm.runInContext("pollRealtimeFallback()", context);
        await new Promise(setImmediate);
      }
    };
  }

  test(file + " recovers missed deletes and avoids counting the healthy periodic refresh as a sweep", async () => {
    const clock = { time: 1_000_000 };
    const server = new Set(["first", "second", "third"]);
    const a = terminal(clock, server);
    const b = terminal(clock, server);
    for (const pos of [a, b]) {
      pos.status("SUBSCRIBED");
      await pos.tick();
      assert.equal(pos.checks(), 1);
    }
    server.delete("first");
    for (const pos of [a, b]) {
      pos.receiveDelete("first");
      assert.equal(pos.state.orders.some(order => order.supabaseId === "first"), false);
    }
    clock.time += interval - 15_000;
    await a.tick();
    assert.equal(a.checks(), 1);
    clock.time += 15_000;
    await a.tick();
    assert.equal(a.checks(), 2);

    b.browser.onLine = false;
    b.event("offline");
    b.status("CHANNEL_ERROR");
    server.delete("second");
    await b.tick();
    assert.equal(b.checks(), 1);
    b.browser.onLine = true;
    b.event("online");
    b.status("SUBSCRIBED");
    await b.tick();
    assert.equal(b.checks(), 2);
    assert.deepEqual(b.state.orders.map(order => order.supabaseId), ["third", "pending"]);
    clock.time += 15_000;
    await b.tick();
    assert.equal(b.checks(), 2);

    // A WebSocket-only interruption also triggers a sweep after re-subscription.
    b.status("CHANNEL_ERROR");
    server.delete("third");
    b.status("SUBSCRIBED");
    b.fail(true);
    await b.tick();
    assert.equal(b.checks(), 3);
    assert.equal(b.state.orders.length, 2);
    clock.time += 15_000;
    b.fail(false);
    await b.tick();
    assert.equal(b.checks(), 3);
    clock.time += 45_000;
    await b.tick();
    assert.equal(b.checks(), 4);
    assert.deepEqual(b.state.orders.map(order => order.supabaseId), ["pending"]);
  });
}
