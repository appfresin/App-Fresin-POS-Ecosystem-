const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { test } = require("node:test");

for (const file of ["deploy-ready/pos/app.js", "deploy-ready/delivery/app.js", "deploy-ready/self-order/app.js"]) {
  test(file + " targets native pushes without double refresh and retains broad recovery", async () => {
    const source = fs.readFileSync(file, "utf8");
    const extract = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
    const fetches = [];
    const timers = [];
    let navigations = 0;
    let matched = false;
    const context = vm.createContext({
      view: "pos", navItems: [], cancelledNativePushNavigationSessions: new Set(),
      normalizeView: value => value, setAppHash() {}, render() {}, cancelNativePushAutoNavigation() {},
      refreshLiveOrdersForCurrentView: () => navigations++,
      assignNativePushNavigationSession: target => target,
      isBlockingInteractionActive: () => false,
      supabaseReadable: () => true, localDbReady: true, realtimeOrdersLoading: false,
      loadRecentOrdersFromSupabase: options => fetches.push(options),
      nativePushOrderTargetMatched: () => matched,
      setTimeout: callback => timers.push(callback)
    });
    vm.runInContext([
      extract("function go(id,", "function openStockPage("),
      extract("function normalizeNativePushOrderTarget(", "function assignNativePushNavigationSession("),
      extract("function scheduleNativePushOrderRefresh(", "function isUserEditingInteractiveElement(")
    ].join("\n"), context);
    const orderId = "abdec110-2211-4221-8211-000000000001";
    vm.runInContext(`scheduleNativePushOrderRefresh("orders", 0, { orderId: "${orderId}", navigate: true })`, context);
    await new Promise(setImmediate);
    assert.equal(context.view, "orders");
    assert.equal(navigations, 0);
    assert.equal(fetches[0].orderIds?.join(","), orderId);
    timers.shift()();
    await new Promise(setImmediate);
    assert.equal(fetches[1].orderIds?.join(","), orderId);
    matched = true;
    timers.shift()();
    await new Promise(setImmediate);
    assert.equal(fetches[2].orderIds, undefined);
    assert.equal(timers.length, 0);
    vm.runInContext('go("kitchen"); scheduleNativePushOrderRefresh("kitchen", 0, { orderNumber: "25" });', context);
    await new Promise(setImmediate);
    assert.equal(navigations, 1);
    assert.equal(fetches[3].orderIds, undefined);
  });
}
