import { test } from "node:test";
import assert from "node:assert/strict";
import { scannerData, normalizeDistrict } from "../scripts/state/districts.js";
import { manageWeb, sitesOf } from "../scripts/state/nightnet.js";
import { renderNightFeed } from "../scripts/ui/night-feed.js";
import { renderScanner } from "../scripts/ui/scanner.js";
import { insignia } from "../scripts/ui/nightnet-art.js";

function fixture(gm = false) {
  const admin = { id: "gm", isGM: true };
  globalThis.game = {
    user: gm ? admin : { id: "pc", isGM: false },
    users: { activeGM: admin },
    modules: new Map(),
  };
  return { isGM: gm, contactsById: new Map(), worldState: {} };
}
test("scanner recognizes map labels, prioritizes a published district and skips finished gigs", () => {
  assert.equal(normalizeDistrict("Уотсон — Маленький Китай"), "watson");
  assert.equal(normalizeDistrict("Santo Domingo — Rancho Coronado"), "santo-domingo");
  assert.equal(normalizeDistrict("Граница Дог-Тауна"), "dogtown");
  assert.equal(normalizeDistrict("Остров Морро-Рок"), "morro-rock");
  assert.equal(normalizeDistrict("unknown"), "");
  const s = { name: "Гараж", domain: "garage.nc", pages: [{ blocks: [{ type: "pin", target: "garage" }] }] };
  const pins = [{ id: "garage", district: "Watson — Kabuki" }];
  const w = {
    nightnet: { sites: [s] },
    gigs: [
      { id: "open/1", status: "open", mapPin: { id: "garage" } },
      { id: "closed", status: "completed" },
    ],
    news: [{ id: "1", district: "westbrook" }],
  };
  assert.deepEqual(
    scannerData(w, pins).map((r) => [r.url, r.zone]),
    [
      ["garage.nc", "watson"],
      ["fixers.nc/open%2F1", "watson"],
      ["n54.nc/1", "westbrook"],
      [undefined, "watson"],
    ],
  );
  s.district = "badlands";
  assert.equal(scannerData(w, pins)[0].zone, "badlands");
});
test("scanner works offline and honors the map's GM-only pins", () => {
  const ctx = fixture(),
    scan = { zone: "all", type: "all" };
  const offline = renderScanner(ctx, scan);
  assert.match(offline, /Kiroshi/);
  assert.doesNotMatch(offline, /data-focus-pin/);
  game.modules.set("cpr-night-city-map", {
    active: true,
    api: {
      getPins: () => [
        { id: "hidden", gmOnly: true },
        { id: "public", district: "city-center" },
      ],
    },
  });
  const player = renderScanner(ctx, scan);
  assert.match(player, /data-focus-pin="public"/);
  assert.doesNotMatch(player, /data-focus-pin="hidden"/);
  game.user = game.users.activeGM;
  assert.match(renderScanner(ctx, scan), /data-focus-pin="hidden"/);
});
test("a GM can publish a custom local masthead and assign a district", async () => {
  const { worldState: w } = fixture(true);
  const site = {
    rev: 0,
    name: "Garage",
    domain: "garage.nc",
    district: "heywood",
    logo: "worlds/test/badge.webp",
    theme: "field",
    pages: [{ label: "Гараж", title: "Ремонт", blocks: [] }],
  };
  const result = await manageWeb(w, { op: "publish", site }, async () => {});
  assert.equal(sitesOf(w)[0].district, "heywood");
  assert.match(insignia(result.published), /worlds\/test\/badge.webp/);
  assert.ok(result.published.publishedAt);
  await assert.rejects(
    manageWeb(
      w,
      { op: "publish", site: { ...result.published, logo: "https://example.org/badge.webp" } },
      async () => {},
    ),
    /Foundry/,
  );
});
test("NIGHTNET shows live stock, escaped headlines and handles an empty directory", () => {
  const ctx = fixture();
  ctx.worldState = { news: [{ id: "item", headline: "<Рейд>", channelId: "n54" }] };
  const feed = (stream) => renderNightFeed(ctx, { stream }, []);
  assert.match(feed("news"), /&lt;Рейд&gt;/);
  assert.doesNotMatch(feed("mix"), /data-city="studio"/);
  assert.match(feed("shop"), /data-product="kiroshi-shop-0"/);
  ctx.worldState.nightnet = { sites: structuredClone(sitesOf(ctx.worldState)) };
  ctx.worldState.nightnet.sites.find((s) => s.domain === "kiroshi.nc").pages[1].blocks[0].stock = 0;
  assert.match(feed("shop"), /Распродано/);
  ctx.worldState = { nightnet: { sites: [] } };
  for (const stream of ["mix", "news", "shop", "events"]) assert.match(feed(stream), /nc.net\/sites/);
});
