const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let workerPromise;
function loadWorker() {
  if (!workerPromise) {
    workerPromise = import(pathToFileURL(path.resolve(__dirname, "../payment-worker/src/index.js")).href).then(
      (m) => m.default
    );
  }
  return workerPromise;
}

function makeEnv(overrides = {}) {
  const store = new Map();
  return {
    BANK_CODE: "MB",
    BANK_ACCOUNT: "0123456789",
    BANK_OWNER: "NGUYEN VAN A",
    PRO_PRICE_VND: "75000",
    ORDER_PREFIX: "SVPRO",
    MAX_LICENSE_USES: "2",
    SEPAY_API_KEY: "super_secret_sepay_key",
    SUBVIDEO_KV: {
      async get(k) {
        return store.has(k) ? store.get(k) : null;
      },
      async put(k, v) {
        store.set(k, String(v));
      },
    },
    _store: store,
    ...overrides,
  };
}

async function req(worker, env, method, pathStr, { headers = {}, body = null } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== null) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const resp = await worker.fetch(new Request(`https://pay.example${pathStr}`, init), env);
  return { status: resp.status, data: await resp.json() };
}

test("SePay webhook fails closed (503) when SEPAY_API_KEY is unset and rejects invalid key (401)", async () => {
  const worker = await loadWorker();
  const envNoSecret = makeEnv({ SEPAY_API_KEY: "" });
  const r1 = await req(worker, envNoSecret, "POST", "/api/webhook/sepay", {
    body: { transferType: "in", transferAmount: 75000, content: "SVPRO123456" },
  });
  assert.equal(r1.status, 503);

  const env = makeEnv();
  const r2 = await req(worker, env, "POST", "/api/webhook/sepay", {
    headers: { Authorization: "Apikey wrong_key" },
    body: { transferType: "in", transferAmount: 75000, content: "SVPRO123456" },
  });
  assert.equal(r2.status, 401);
});

test("VietQR full flow: deviceId binds order status, account mismatch ignored, duplicate sepayId rejected, maxUses enforced", async () => {
  const worker = await loadWorker();
  const env = makeEnv();

  // 1. Create order for device A
  const created = await req(worker, env, "POST", "/api/orders/create", {
    body: { deviceId: "dv_device_A" },
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.ok, true);
  const code = created.data.orderCode;

  // 2. Wrong deviceId cannot query order status
  const wrongDev = await req(worker, env, "GET", `/api/orders/status?code=${code}`, {
    headers: { "X-SubVideo-Device-Id": "dv_attacker" },
  });
  assert.equal(wrongDev.status, 403);

  // 3. Account mismatch webhook is ignored
  const wrongAcc = await req(worker, env, "POST", "/api/webhook/sepay", {
    headers: { Authorization: `Apikey ${env.SEPAY_API_KEY}` },
    body: {
      id: 999,
      transferType: "in",
      accountNumber: "9999999999",
      transferAmount: 75000,
      content: `CK ${code}`,
    },
  });
  assert.equal(wrongAcc.status, 200);
  assert.equal(wrongAcc.data.ignored, "account_mismatch");

  // 4. Valid webhook mints license key
  const paid = await req(worker, env, "POST", "/api/webhook/sepay", {
    headers: { Authorization: `Apikey ${env.SEPAY_API_KEY}` },
    body: {
      id: 1001,
      transferType: "in",
      accountNumber: "0123456789",
      transferAmount: 75000,
      content: `CK ${code}`,
    },
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.issued, true);

  // 5. Replaying same sepay transaction id is rejected as duplicate
  const replay = await req(worker, env, "POST", "/api/webhook/sepay", {
    headers: { Authorization: `Apikey ${env.SEPAY_API_KEY}` },
    body: {
      id: 1001,
      transferType: "in",
      accountNumber: "0123456789",
      transferAmount: 75000,
      content: `CK ${code}`,
    },
  });
  assert.equal(replay.data.duplicate, true);

  // 6. Owner device receives licenseKey
  const statusOk = await req(worker, env, "GET", `/api/orders/status?code=${code}`, {
    headers: { "X-SubVideo-Device-Id": "dv_device_A" },
  });
  assert.equal(statusOk.status, 200);
  assert.equal(statusOk.data.status, "paid");
  const licenseKey = statusOk.data.licenseKey;
  assert.match(licenseKey, /^SVVN-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  // 7. License verify enforces maxUses = 2
  const v1 = await req(worker, env, "POST", "/api/license/verify", {
    body: { licenseKey, deviceId: "dv_1", incrementUses: true },
  });
  const v2 = await req(worker, env, "POST", "/api/license/verify", {
    body: { licenseKey, deviceId: "dv_2", incrementUses: true },
  });
  const v3 = await req(worker, env, "POST", "/api/license/verify", {
    body: { licenseKey, deviceId: "dv_3", incrementUses: true },
  });
  assert.equal(v1.status, 200);
  assert.equal(v2.status, 200);
  assert.equal(v3.status, 403);
});
