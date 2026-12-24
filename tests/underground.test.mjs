import test from "node:test";
import assert from "node:assert/strict";
import { seed, emptyMarket } from "../scripts/state/darknet.js";
import { renderDarknet } from "../scripts/ui/darknet.js";

function fixture() {
  globalThis.game = { user: { id: "p1", isGM: false }, settings: { get: () => true } };
  const market = { ...emptyMarket(), ...seed() };
  const contactsById = new Map(
    market.lots.map(({ fixerId }) => [fixerId, { id: fixerId, name: "Seller " + fixerId, kind: "npc" }]),
  );
  return {
    worldState: { darknet: market },
    contactsById,
    isGM: false,
    hideBalance: true,
    activePersona: { eurobucks: 123 },
  };
}

test("Market keeps RED compendium icons and the GM's own images", () => {
  const ctx = fixture();
  const lots = ctx.worldState.darknet.lots;
  lots[0].image = "worlds/nc/art/custom-eye.webp";
  const html = renderDarknet(ctx, { page: "shop" });
  for (const l of lots) assert.ok(html.includes('src="' + l.image + '"'));
  assert.doesNotMatch(html, /ug-item|ug-cover|underground\//);
});

test("The feed filters by channel, keeps pseudonyms and hides the balance", () => {
  const ctx = fixture();
  const html = renderDarknet(ctx, { page: "feed", band: "Работа" });
  assert.match(html, /@Кассета/);
  assert.doesNotMatch(html, /Слепое пятно/);
  assert.match(html, /•••• €\$/);
  assert.doesNotMatch(html, /123 €\$/);
  assert.equal(ctx.worldState.darknet.posts.length, 2);
});

test("Shop filters combine with the user's quote and leave the world stock unchanged", () => {
  const ctx = fixture();
  const m = ctx.worldState.darknet;
  const [eye, deck] = m.lots;
  deck.fixerId = eye.fixerId;
  m.reputations = [{ userId: "p1", fixerId: eye.fixerId, score: 5, revision: 1 }];
  const html = renderDarknet(ctx, { page: "shop", stall: eye.fixerId, category: "Хром" });
  assert.equal(html.match(/data-dn="buy"/g)?.length, 1);
  assert.match(html, /Киберглаз/);
  assert.match(html, /72 €\$/);
  assert.match(html, /90 €\$/);
  assert.equal(eye.price, 90);
  assert.equal(m.lots.length, 5);
  assert.doesNotMatch(html, /Дека отличного качества/);
});
