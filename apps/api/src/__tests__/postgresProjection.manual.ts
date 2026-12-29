// Run with tsx on a local disposable PostgreSQL server. Supply its Unix socket
// directory as PGHOST, PGUSER=fixture and PGPORT, with database repo_test.
// No production URL, credentials, permanent tables or external services.
import assert from "node:assert/strict";
import { PostgresTracerRepository } from "../repositories/postgresTracerRepository";

assert.ok(process.env.PGHOST?.startsWith("/") && !process.env.PGHOST.includes(","));
assert.equal(process.env.PGUSER, "fixture");
assert.match(process.env.PGPORT ?? "", /^\d+$/);
const db = new PostgresTracerRepository("postgres:///repo_test");
// Exercise the same connection as the repository. Its single session owns the
// temporary relation and discards it automatically on disconnect.
const sql = db["sql"];
const stamp = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
const fixture = {
  products: [{ id: "shared" }, { id: "other" }, { id: "private" }],
  purchases: [
    { id: "a", userId: "alice", productId: "shared" },
    { id: "b", userId: "bob", productId: "private" },
    { id: "c", userId: "alice", productId: "other" },
    { id: "d", userId: "bob", productId: "shared" },
  ],
  monitoringPreferences: [{ userId: "bob", enabled: false }, { userId: "alice", enabled: false }],
  opportunities: [{ id: "one", userId: "alice" }, { id: "two", userId: "bob" }],
  activityEvents: [
    { userId: "bob", purchaseId: "a", occurredAt: stamp(200), id: "wrong-user" },
    { userId: "alice", purchaseId: "b", occurredAt: stamp(200), id: "wrong-purchase" },
    ...Array.from({ length: 110 }, (_, n) => ({
      userId: "alice", purchaseId: "a", occurredAt: stamp(n), id: "event" + n,
    })),
    { userId: "alice", purchaseId: "c", occurredAt: stamp(1), id: "other-event" },
  ],
  observations: [
    { productId: "other", observedAt: stamp(7), id: "first-tie" },
    { productId: "other", observedAt: stamp(7), id: "second-tie" },
    { productId: "private", observedAt: stamp(8), id: "hidden" },
    ...Array.from({ length: 5003 }, (_, n) => ({
      productId: "shared", observedAt: stamp(n), id: "obs" + n,
    })),
  ],
  savedWatches: [{ userId: "alice", id: "saved" }],
};
const ids = (rows: Array<{ id:string }>) => rows.map(item => item.id);
try {
  const [identity] = await sql`SELECT current_database() AS db, current_user AS actor, inet_server_addr() IS NULL AS local`;
  assert.equal(identity?.db, "repo_test");
  assert.equal(identity?.actor, "fixture");
  assert.equal(identity?.local, true);
  await sql`SET search_path = pg_temp`;
  await sql`CREATE TEMP TABLE tracer_state (id integer PRIMARY KEY, state jsonb NOT NULL)`;
  await assert.rejects(db.snapshot("alice", "sync"), /Invalid Tracer database state/);
  await sql`INSERT INTO pg_temp.tracer_state VALUES (1, '{}'::jsonb)`;
  await assert.rejects(db.snapshot("alice", "dashboard"), /Invalid Tracer database state/);

  for (const data of [fixture, JSON.stringify(fixture)]) {
    await sql`UPDATE pg_temp.tracer_state SET state = ${sql.json(data)}::jsonb WHERE id = 1`;
    await db.checkHealth();
    const dashboard = await db.snapshot("alice", "dashboard");
    assert.deepEqual(ids(await dashboard.listPurchasesForUser("alice")), ["a", "c"]);
    assert.deepEqual(await dashboard.listPurchasesForUser("bob"), []);
    assert.equal((await dashboard.getMonitoringPreference("alice")).enabled, false);
    assert.equal((await dashboard.getMonitoringPreference("bob")).enabled, true);
    assert.deepEqual(ids(await dashboard.listProductsByIds(["shared", "private", "other"])), ["shared", "other"]);
    assert.deepEqual(ids(await dashboard.listOpportunitiesForUser("alice")), ["one"]);
    assert.deepEqual(await dashboard.listOpportunitiesForUser("bob"), []);
    const activity = await dashboard.listActivityEventsForPurchases(["a", "b", "c"], 200);
    assert.deepEqual(ids(activity), [...Array.from({length:8}, (_, i) => "event" + (109-i)), "other-event"]);
    const latest = await dashboard.listLatestObservationsByProductIds(["shared", "other", "private"]);
    assert.deepEqual(ids(latest.map(row => row.observation)), ["obs5002", "first-tie"]);
    assert.equal((await dashboard.listPriceObservationsByProductIds(["shared"], 6000)).length, 1);

    const sync = await db.snapshot("alice", "sync");
    assert.equal((await sync.listActivityEventsForPurchases(["a", "b", "c"], 200)).length, 101);
    assert.deepEqual(await sync.listProductsByIds(["shared"]), []);
    assert.deepEqual(await sync.listLatestObservationsByProductIds(["shared"]), []);
    assert.deepEqual(await (await db.snapshot("nobody", "sync")).listPurchasesForUser("nobody"), []);

    const history = await db.snapshot("alice", "history", "a");
    assert.deepEqual(ids(await history.listPurchasesForUser("alice")), ["a"]);
    const observations = await history.listPriceObservationsByProductIds(["shared", "other", "private"], 6000);
    assert.equal(observations.length, 5000);
    assert.equal(observations[0]?.id, "obs3");
    assert.equal(observations.at(-1)?.id, "obs5002");
    const forbidden = await db.snapshot("alice", "history", "b");
    assert.deepEqual(await forbidden.listPurchasesForUser("alice"), []);
    assert.deepEqual(await forbidden.listPriceObservationsByProductIds(["private"]), []);
    const [persisted] = await sql`SELECT state FROM pg_temp.tracer_state WHERE id = 1`;
    assert.deepEqual(persisted?.state, data);
  }
  const checkAt = "2026-12-29T00:00:00.000Z";
  const recent = {...fixture,savedWatches:[{ userId:"alice",id:"saved",lastSyncedAt:checkAt,lastAttemptedAt:checkAt }]};
  await sql`UPDATE pg_temp.tracer_state SET state = ${sql.json(recent)}::jsonb WHERE id=1`;
  assert.deepEqual(await db.claimSavedWatches("2026-12-29T23:59:59.999Z",6),[]);
  // Temp fixture only. Do not initialise public tables in a manual test.
  Object.assign(db, {initialized:Promise.resolve()});
  recent.monitoringPreferences[1]!.enabled=true;
  await sql`UPDATE pg_temp.tracer_state SET state = ${sql.json(recent)}::jsonb WHERE id=1`;
  assert.equal((await db.claimSavedWatches("2026-12-30T00:00:00.000Z",6)).length,1);
  assert.equal((await db.claimSavedWatches("2026-12-30T00:00:00.000Z",6)).length,0);
  await db.claimSavedWatches("2027-02-12T00:00:00.000Z",6);
  assert.deepEqual(await db.listSavedWatches("alice"),[]);
  console.log("PostgreSQL snapshot checks passed for JSONB and legacy JSON string rows.");
} finally {
  await db.close();
}
