import { test } from "node:test";
import assert from "node:assert/strict";
import {
  seed,
  marketOf,
  inbox,
  manageMarket,
  sendRequest,
  asInventoryItem,
  privateReceipts,
} from "../scripts/state/darknet.js";
import { dispatchAction, registerSocketListener } from "../scripts/state/socket-sync.js";
import { MODULE_ID } from "../scripts/data/constants.js";
import { buildStarterNpcs } from "../scripts/data/starter-pack.js";
import { sellerId } from "../scripts/state/market-fixers.js";
import { inventory } from "../scripts/state/resale.js";
import { specialty, buysType, takesItems, buyback, types } from "../scripts/state/specialties.js";
import { wallet, resalePrice, locked } from "../scripts/state/fixer-funds.js";
import { needsRoll, canAccept, rollTrade } from "../scripts/state/trade-roll.js";
import { sitesOf, storefront, pageUrl } from "../scripts/state/nightnet.js";
import { localLinks } from "../scripts/ui/web-links.js";
import { quotedLot, standing, personalRate } from "../scripts/state/reputation.js";

test("user-specific quotes share stock, not discounts, and altering another fixer is independent", async () => {
  const f = fixture(),
    id = f.offer.fixerId;
  const set = { op: "reputation", id, userId: "up1", score: 5, revision: 0 };
  await f.run(set);
  const m = f.market();
  assert.equal(quotedLot(m, f.offer, "up1").price, 72);
  assert.equal(quotedLot(m, f.offer, "up2").price, 90);
  assert.equal(standing(m, "unrelated", "up1").score, 0);
  assert.equal(quotedLot({ channel: "nightnet" }, f.offer, "up1").price, 90);
  await assert.rejects(f.send(0, { price: 90 }));
  const full = await f.send(0, { price: 72 });
  assert.equal(needsRoll(full), false);
  const other = await f.send(1, { price: 90 });
  await f.run(full);
  assert.equal(f.actors[0].system.wealth.value, 228);
  assert.equal(f.market().lots[0].stock, 0);
  assert.equal(f.market().lots[0].price, 90);
  assert.equal(inbox(f.market()).find((r) => r.id === other.id).status, "lost");
});
test("GM edits require current revision and confirmation scoped to the player", async () => {
  const f = fixture(),
    id = f.offer.fixerId;
  const set = { op: "reputation", id, userId: "up1", score: -5, revision: 0 };
  game.user = f.players[0];
  await assert.rejects(
    manageMarket(f.state(), set, async () => {}),
    /активному ГМ/,
  );
  game.user = f.gm;
  for (const patch of [
    { score: 1.5 },
    { score: 6 },
    { score: -6 },
    { userId: "gm" },
    { userId: "missing" },
    { revision: 1 },
  ])
    await assert.rejects(f.run({ ...set, ...patch }));
  const a = await f.send(0, { price: 90 }),
    b = await f.send(1, { price: 90 });
  await assert.rejects(f.run(set));
  await assert.rejects(f.run({ ...set, closeBids: [b.id] }));
  await f.run({ ...set, closeBids: [a.id] });
  await assert.rejects(f.run(a));
  await assert.rejects(f.send(0, { price: 108, repRevision: 0 }));
  assert.equal(quotedLot(f.market(), f.offer, "up1").price, 108);
  const bid = await f.send(0, { price: 90, skipRoll: true });
  assert.ok(needsRoll(bid));
  await f.run({ ...set, revision: 1, score: 0, closeBids: [bid.id] });
  assert.equal(inbox(f.market()).find((r) => r.id === a.id).status, "stale");
  await f.run(b);
});
test("buyback applies reputation once after category rate, preserves Trading and markup", async () => {
  const f = seller(),
    id = f.offer.fixerId;
  await f.run({ op: "reputation", id, userId: "up1", score: 5, revision: 0 });
  assert.equal(personalRate(72, 5), 86.4);
  await assert.rejects(f.sale({ repRevision: 0 }));
  const sale = await f.sale({ price: 132 });
  assert.equal(sale.offer.adjustedRate, 66);
  assert.equal(sale.offer.base, 132);
  assert.ok(sale.contest);
  await f.run(sale);
  assert.equal(wallet(f.market(), id).balance, 4868);
  assert.equal(f.market().lots[0].price, 83);
  assert.equal(quotedLot(f.market(), f.market().lots[0], "up2").price, 83);
});

function fixture() {
  const gm = { id: "gm", isGM: true };
  const actors = ["p1", "p2"].map((id) => ({
    id,
    name: id,
    type: "character",
    isOwner: true,
    itemTypes: {
      skill: [
        {
          name: "Trading",
          createRoll(type, actor) {
            assert.equal(type, "skill");
            return { initialRoll: 8, resultTotal: actor.tradeScore ?? 22, async roll() {} };
          },
        },
      ],
    },
    items: [],
    system: { wealth: { value: 300 } },
    testUserPermission: (u) => u.character === id,
    async deltaLedgerProperty(key, value) {
      this.system.wealth.value += value;
    },
    async createEmbeddedDocuments(type, items) {
      this.items.push(...items);
      return items;
    },
  }));
  const players = actors.map((a) => ({ id: "u" + a.id, character: a.id, isGM: false }));
  const users = [gm, ...players];
  const messages = [];
  let nextMessageId = 0;
  globalThis.Roll = class {
    constructor(formula) {
      assert.equal(formula, "1d10red");
    }
    async evaluate() {
      return { total: 4, dice: [{ results: [{ result: 4 }] }] };
    }
  };
  let state = {
    chats: [],
    customContacts: buildStarterNpcs(),
    darknet: { ...seed(), mode: "open", seeded: true, results: [] },
  };
  state.darknet.lots[0].stock = 1;
  const offer = state.darknet.lots[0];
  globalThis.game = {
    user: gm,
    actors: { contents: actors, get: (id) => actors.find((a) => a.id === id) },
    users: { activeGM: gm, contents: users, get: (id) => users.find((u) => u.id === id) },
    messages: { contents: messages },
    settings: {
      get: (mod, key) => (key === "worldState" ? state : key === "allowEbTransfers" ? true : undefined),
      set: async (mod, key, v) => {
        assert.equal(key, "worldState");
        state = structuredClone(v);
      },
    },
  };
  globalThis.ChatMessage = {
    create: async (opts) => {
      const m = { ...opts, id: "m" + nextMessageId++, isContentVisible: true, author: game.user };
      messages.push(m);
      return m;
    },
  };
  const doc = {
    documentName: "Item",
    uuid: offer.uuid,
    type: "cyberware",
    name: offer.name,
    system: {},
    toObject: () => ({
      _id: "original",
      name: offer.name,
      system: { isInstalled: true, installedIn: ["ref"], amount: 10, equipped: "equipped" },
      effects: [{ name: "passive" }],
    }),
  };
  globalThis.fromUuid = async (uuid) => (uuid === offer.uuid ? doc : null);
  const run = (data) => dispatchAction("market", data);
  async function send(i = 0, opts = {}) {
    game.user = players[i];
    try {
      await sendRequest(state, {
        kind: "buy",
        ref: offer.id,
        price: 70,
        alias: "Кассета",
        text: "Привет",
        ...opts,
      });
    } finally {
      game.user = gm;
    }
    let r = inbox(state.darknet)[0];
    if (!opts.skipRoll && !r.status && needsRoll(r) && !r.contest) {
      await run({ op: "contest", id: r.id });
      r = inbox(state.darknet)[0];
    }
    return { ...r, op: "accept" };
  }
  return {
    doc,
    actors,
    players,
    gm,
    offer,
    messages,
    send,
    run,
    state: () => state,
    market: () => marketOf(state),
  };
}
function seller() {
  const f = fixture(),
    actor = f.actors[0];
  const item = {
    id: "owned",
    name: "Картридж",
    type: "gear",
    img: "icons/svg/item-bag.svg",
    system: { price: { market: 100 }, amount: 3, equipped: "carried" },
    toObject() {
      return structuredClone({
        _id: this.id,
        name: this.name,
        type: this.type,
        img: this.img,
        system: this.system,
      });
    },
  };
  actor.items.push(item);
  actor.updateEmbeddedDocuments = async (type, [update]) => {
    assert.equal(update._id, item.id);
    item.system.amount = update["system.amount"];
  };
  actor.deleteEmbeddedDocuments = async (type, [id]) => {
    assert.equal(id, item.id);
    actor.items.splice(0, 1);
  };
  actor.createEmbeddedDocuments = async (type, [raw], opts) => {
    assert.equal(opts.keepId, true);
    actor.items.push({ ...raw, id: raw._id });
  };
  const sale = (opts = {}) =>
    f.send(0, {
      kind: "sell",
      ref: item.id,
      quantity: 2,
      price: 160,
      fixerId: f.offer.fixerId,
      name: item.name,
      snapshot: inventory(actor)[0]?.snapshot,
      ...opts,
    });
  return { ...f, item, actor, sale };
}

test("the native role ability, untrained COOL and critical dice feed the private opposed check", async () => {
  const f = fixture(),
    actor = f.actors[0],
    npc = f.actors[1];
  actor.itemTypes.role = [
    {
      system: { abilities: [{ name: "Haggle", stat: "cool", skill: { name: "Trading" }, rank: 4 }] },
      createRoll(type, who, data) {
        assert.equal(type, "roleAbility");
        assert.equal(who, actor);
        assert.equal(data.subRoleName, "Haggle");
        return { initialRoll: 10, criticalRoll: 6, resultTotal: 31, roll: async () => {} };
      },
    },
  ];
  npc.itemTypes.skill = [];
  npc.createRoll = (type, key) => {
    assert.equal(type, "stat");
    assert.equal(key, "cool");
    return { initialRoll: 1, criticalRoll: -9, resultTotal: -1, roll: async () => {} };
  };
  const { contest } = await rollTrade(actor, { source: "foundry-actor", actorId: npc.id });
  assert.deepEqual(contest.player, { die: 10, bonus: 6, base: 15, total: 31 });
  assert.deepEqual(contest.fixer, { die: 1, bonus: -9, base: 7, total: -1 });
  const custom = await rollTrade(actor, { source: "custom", tradeBase: 18 });
  assert.equal(custom.contest.fixer.total, 22);
});

test("the five starter contacts cover all item categories and new NPCs accept all at half market", async () => {
  const f = seller(),
    m = f.market(),
    presets = m.lots.map((l) => specialty(m, l.fixerId));
  assert.equal(new Set(presets.map((x) => x.name)).size, 5);
  assert.deepEqual(new Set(presets.flatMap((p) => Object.keys(p.rates))), new Set(types));
  assert.equal(specialty(m, "npc-padre").rates.drug, 80);
  assert.ok(!buysType(specialty(m, "npc-padre"), "weapon"));
  await dispatchAction("upsertNpc", { contact: { name: "Сова", role: "Фиксер" } });
  const npc = f.state().customContacts.find((c) => c.name === "Сова");
  assert.ok(types.every((t) => specialty(f.market(), npc.id).rates[t] === 50));
  await f.run({ op: "specialty", id: npc.id, name: "Стволы", rates: { weapon: 70 }, revision: 0 });
  assert.equal(specialty(f.market(), npc.id).name, "Стволы");
  await assert.rejects(f.sale({ fixerId: npc.id }), /категорию/);
  f.item.type = "weapon";
  const req = await f.sale({ fixerId: npc.id, price: 140 });
  assert.equal(req.offer.base, 140);
  assert.equal(req.offer.rate, 70);
  await f.run(req);
  assert.equal(f.market().lots[0].price, 88);
  assert.equal(wallet(f.market(), npc.id).balance, 4860);
  assert.equal(specialty(f.market(), npc.id).rates.weapon, 70);
});

test("specialties are GM-only, validate names, allowed types and rates, and allow suspending buyback", async () => {
  const f = seller(),
    id = f.offer.fixerId;
  const cmd = { op: "specialty", id, name: "Хром", rates: { cyberware: 75 }, revision: 0 };
  for (const payload of [
    { id: "actor-p1" },
    { id: "unknown" },
    { revision: 1 },
    { name: "  " },
    { name: "a".repeat(37) },
    ...[
      null,
      [],
      { skill: 70 },
      { unknown: 55 },
      { drug: -1 },
      { weapon: 0 },
      { gear: 0.5 },
      { ammo: 201 },
      { gear: "50" },
      { armor: Infinity },
    ].map((rates) => ({ rates })),
  ])
    await assert.rejects(f.run({ ...cmd, ...payload }));
  game.user = f.players[0];
  await assert.rejects(manageMarket(f.state(), cmd, () => assert.fail("player write")));
  game.user = f.gm;
  await f.run({ ...cmd, rates: {} });
  assert.ok(!takesItems(f.market(), id));
  await assert.rejects(f.run(cmd));
  await assert.rejects(f.sale(), /категорию/);
  assert.equal(f.messages.length, 0);
  await f.run(await f.send(1, { price: 90 }));
  assert.equal(wallet(f.market(), id).balance, 5090);
  assert.deepEqual(specialty(f.market(), id).rates, {});
});

test("a rate edit closes only affected negotiations, even if a past rate is restored", async () => {
  const f = seller(),
    id = f.offer.fixerId;
  const first = await f.sale({ price: 110 });
  assert.equal(first.offer.base, 110);
  const a = f.actors[1];
  const i = { ...f.item, id: "other", type: "armor", system: structuredClone(f.item.system) };
  a.items.push(i);
  const other = await f.send(1, {
    kind: "sell",
    fixerId: id,
    ref: i.id,
    quantity: 1,
    price: 50,
    name: i.name,
    snapshot: inventory(a)[0].snapshot,
  });
  const cmd = { op: "specialty", id, name: "Броня", rates: { armor: 45, gear: 75 }, revision: 0 };
  await assert.rejects(f.run(cmd), /открытые заявки/);
  await f.run({ ...cmd, closeBids: [first.id] });
  assert.equal(inbox(f.market()).find((r) => r.id === first.id).status, "stale");
  assert.ok(!inbox(f.market()).find((r) => r.id === other.id).status);
  await assert.rejects(f.run(first));
  await assert.rejects(f.sale({ version: 0 }), /изменились/);
  await f.run({ ...cmd, revision: 1, rates: { armor: 45, gear: 55 } });
  await assert.rejects(f.sale({ version: 0 }));
  assert.equal(f.item.system.amount, 3);
  assert.equal(wallet(f.market(), id).balance, 5000);
  const second = await f.sale({ version: 2 });
  assert.equal(second.offer.base, 110);
  assert.notEqual(second.id, first.id);
  assert.ok(!inbox(f.market()).find((r) => r.id === other.id).status);
});

test("the GM checks the real item type and price when accepting a seller's proposal", async () => {
  const f = seller(),
    id = f.offer.fixerId;
  const req = await f.sale({ price: 110 });
  const msg = f.messages.find((m) => m.id === req.id).flags[MODULE_ID].darknet;
  msg.itemType = "armor";
  msg.group = "Броня";
  await assert.rejects(f.run(req));
  msg.itemType = "gear";
  msg.group = "Снаряжение";
  msg.market = 5000;
  await assert.rejects(f.run(req));
  assert.equal(wallet(f.market(), id).balance, 5000);
  assert.equal(f.item.system.amount, 3);
  assert.equal(f.actor.system.wealth.value, 300);
});

test("buyback rates apply once to the whole ammo stack and unpriced items remain negotiable", async () => {
  const f = seller(),
    id = f.offer.fixerId;
  assert.equal(buyback(75, 2, 72), 108);
  assert.equal(buyback(90, 1, 65), 59);
  assert.equal(buyback(0, 3, 80), 0);
  assert.equal(buyback(1000000, 1, 200), 1000000);
  await f.run({ op: "specialty", id, name: "Патроны", rates: { ammo: 65 }, revision: 0 });
  f.item.type = "ammo";
  f.item.system.price.market = 25;
  const ask = await f.sale({ quantity: 3, price: 5 });
  assert.equal(ask.offer.market, 7.5);
  assert.equal(ask.offer.base, 5);
  await f.run(ask);
  assert.equal(wallet(f.market(), id).balance, 4995);
});

test("fixer balances are independent and negotiated payments drive the configured per-unit markup", async () => {
  const f = seller(),
    id = f.offer.fixerId;
  assert.deepEqual(wallet(f.market(), id), { id, balance: 5000, markup: 25, revision: 0 });
  const command = { op: "wallet", id, balance: 200, markup: 50, revision: 0 };
  await f.run(command);
  const ask = await f.sale({ price: 200 });
  await f.run({ ...ask, op: "counter", quote: 130 });
  assert.equal(wallet(f.market(), id).balance, 200);
  const yes = await f.send(0, {
    kind: "agree",
    ref: ask.id,
    previous: inbox(f.market())[0].turn,
    price: 130,
  });
  await f.run({ op: "match", messageId: yes.turn });
  const lot = f.market().lots[0];
  assert.equal(lot.price, 98);
  assert.equal(wallet(f.market(), id).balance, 70);
  await assert.rejects(f.run({ ...command, revision: 1 }));
  await f.run({ ...command, balance: 70, markup: 0, revision: 2 });
  assert.equal(f.market().lots[0].price, 98);
  const purchase = await f.send(1, { ref: lot.id, price: 88 });
  await f.run(purchase);
  assert.equal(wallet(f.market(), id).balance, 158);
  await f.run({ op: "fixer", id: lot.id, fixerId: "npc-padre" });
  await f.run(await f.send(1, { ref: lot.id, price: 98 }));
  assert.equal(wallet(f.market(), "npc-padre").balance, 5098);
  assert.equal(wallet(f.market(), id).balance, 158);
  await f.run(await f.sale({ quantity: 1, price: 117 }));
  assert.equal(f.market().lots[0].price, 117);
  assert.equal(wallet(f.market(), id).balance, 41);
  assert.equal(wallet(f.market(), "npc-padre").balance, 5098);
  assert.ok(f.market().results.every((r) => !r.payment));
});

test("unfunded bids stay negotiable and only the active GM may update valid accounts", async () => {
  const f = seller(),
    id = f.offer.fixerId;
  const cmd = { op: "wallet", id, balance: 0, markup: 0, revision: 0 };
  for (const payload of [
    { id: "actor-p1" },
    { id: "none" },
    { balance: -1 },
    { balance: 1.5 },
    { balance: "12" },
    { balance: Infinity },
    { markup: -1 },
    { markup: 0.1 },
    { markup: 1001 },
    { revision: 2 },
  ]) {
    await assert.rejects(f.run({ ...cmd, ...payload }));
  }
  game.user = f.players[0];
  await assert.rejects(manageMarket(f.state(), cmd, () => assert.fail("player write")));
  game.user = f.gm;
  await f.run(cmd);
  const ask = await f.sale({ price: 90 });
  await assert.rejects(f.run(ask), /не хватает/);
  await assert.rejects(f.run({ ...ask, op: "counter", quote: 1 }), /не хватает/);
  assert.equal(f.item.system.amount, 3);
  assert.equal(f.actor.system.wealth.value, 300);
  assert.equal(f.market().results.length, 0);
  await f.run(await f.send(1, { price: 90 }));
  assert.equal(wallet(f.market(), id).balance, 90);
  await f.run(ask);
  assert.equal(wallet(f.market(), id).balance, 0);
  assert.equal(f.market().lots[0].price, 45);
  assert.equal(f.actor.system.wealth.value, 390);
});

test("two simultaneous sellers cannot overdraw a shared fixer account", async () => {
  const f = seller(),
    id = f.offer.fixerId,
    a = f.actors[1];
  a.items.push({ ...f.item, system: structuredClone(f.item.system) });
  a.updateEmbeddedDocuments = async (t, [u]) => {
    a.items[0].system.amount = u["system.amount"];
  };
  await f.run({ op: "wallet", id, balance: 200, markup: 40, revision: 0 });
  const first = await f.sale();
  const second = await f.send(1, {
    kind: "sell",
    fixerId: id,
    ref: f.item.id,
    name: f.item.name,
    quantity: 2,
    price: 160,
    snapshot: inventory(a)[0].snapshot,
  });
  const results = await Promise.allSettled([f.run(first), f.run(second)]);
  assert.deepEqual(
    results.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  assert.equal(wallet(f.market(), id).balance, 40);
  assert.equal(a.items[0].system.amount, 3);
  assert.equal(a.system.wealth.value, 300);
  assert.equal(f.market().lots.filter((l) => l.secondhand).length, 1);
});

test("an earlier quote cannot overdraw the account if the GM reduces the balance during the haggle", async () => {
  const f = seller(),
    ask = await f.sale(),
    id = ask.fixerId;
  await f.run({ ...ask, op: "counter", quote: 135 });
  const previous = inbox(f.market())[0].turn;
  await f.run({ op: "wallet", id, balance: 100, markup: 0, revision: 0 });
  await assert.rejects(f.send(0, { kind: "agree", ref: ask.id, previous, price: 135 }));
  assert.equal(inbox(f.market())[0].turn, previous);
  assert.equal(wallet(f.market(), id).balance, 100);
  assert.equal(f.item.system.amount, 3);
});

test("interrupted buyer payment credits the right fixer exactly once after review, even without whispers", async () => {
  const f = fixture(),
    bid = await f.send();
  f.actors[0].deltaLedgerProperty = async () => {
    f.actors[0].system.wealth.value = 222;
    throw new Error("offline");
  };
  await assert.rejects(f.run(bid));
  assert.ok(locked(f.market(), bid.fixerId));
  f.messages.length = 0;
  const review = { op: "reconcile", id: bid.id, returnStock: false };
  await f.run(review);
  await assert.rejects(f.run(review));
  assert.equal(wallet(f.market(), bid.fixerId).balance, 5070);
  assert.ok(!locked(f.market(), bid.fixerId));
});

test("resale rounds once after markup and respects the storefront limit", () => {
  assert.equal(resalePrice(135, 2, 25), 85);
  assert.equal(resalePrice(130, 2, 50), 98);
  assert.equal(resalePrice(1, 100, 0), 1);
  assert.equal(resalePrice(1000000, 1, 1000), 1000000);
});

test("selling stacks credits once and publishes a distinct batch without exposing private terms", async () => {
  const f = seller(),
    req = await f.sale({ skipRoll: true });
  assert.equal(req.kind, "sell");
  await assert.rejects(f.run(req), /бросок/);
  const cmd = { op: "contest", id: req.id };
  await Promise.all([f.run(cmd), f.run(cmd)]);
  assert.equal(f.messages.length, 2);
  assert.equal(f.messages[1].rolls.length, 2);
  assert.deepEqual(f.messages[1].whisper.sort(), ["gm", "up1"]);
  const checked = inbox(f.market())[0];
  assert.equal(checked.contest.player.total, 22);
  assert.equal(checked.contest.fixer.total, 16);
  assert.equal(checked.offer.market, 200);
  await assert.rejects(f.sale());
  await f.run({ ...checked, op: "counter", quote: 140 });
  const bid = await f.send(0, { kind: "bid", ref: req.id, price: 155, previous: inbox(f.market())[0].turn });
  assert.equal(f.item.system.amount, 3);
  assert.equal(f.actor.system.wealth.value, 300);
  const results = await Promise.allSettled([f.run(bid), f.run(bid)]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(f.item.system.amount, 1);
  assert.equal(f.actor.system.wealth.value, 455);
  const lot = f.market().lots[0];
  assert.equal(lot.stock, 2);
  assert.equal(lot.price, 97);
  assert.equal(wallet(f.market(), req.fixerId).balance, 4845);
  assert.equal(lot.fixerId, req.fixerId);
  assert.equal(f.market().lots.find((l) => l.id === f.offer.id).stock, 1);
  assert.equal(f.market().lots.filter((l) => l.secondhand).length, 1);
  assert.equal(f.messages.filter((m) => m.rolls).length, 1);
  const receipt = inbox(f.market())[0].receipt;
  assert.equal(receipt.sale, true);
  assert.equal(receipt.quantity, 2);
  assert.equal(receipt.price, 155);
  assert.equal(receipt.lotId, lot.id);
  assert.equal(lot.name, "Картридж");
  assert.doesNotMatch(JSON.stringify([lot, f.market().results]), /Кассета|Привет|"up1"|Кодовое слово/);
});

test("another player can buy the original item and effects even after deleting the last copy and clearing chat", async () => {
  const f = seller(),
    buyer = f.actors[1];
  f.item.type = "weapon";
  Object.assign(f.item.system, {
    amount: 1,
    damage: "4d6",
    quality: "excellent",
    favorite: true,
    gmNotes: "secret note",
  });
  const raw = f.item.toObject.bind(f.item);
  f.item.toObject = () => ({
    ...raw(),
    ownership: { up1: 3 },
    _stats: { lastModifiedBy: "up1" },
    flags: { [MODULE_ID]: { deal: "old-deal" } },
    effects: [
      {
        _id: "old-effect",
        origin: "Actor.p1.Item.owned",
        name: "Калибровка",
        changes: [{ key: "bonuses.handgun", value: "1" }],
        flags: {
          "cyberpunk-red-core": { changes: { cats: { 0: "skill" } } },
          other: { private: "secret note" },
        },
      },
    ],
  });
  await f.run(await f.sale({ quantity: 1, price: 80 }));
  assert.equal(f.actor.items.length, 0);
  f.messages.length = 0;
  const lot = f.market().lots[0];
  assert.doesNotMatch(JSON.stringify(lot), /old-deal|old-effect|up1|Actor.p1|secret note/);
  assert.match(lot.body, /Отличное качество · Урон 4d6/);
  globalThis.fromUuid = async () => {
    throw new Error("no source");
  };
  const id = lot.id;
  await f.run({ op: "price", id, price: 120, revision: 0 });
  const offer = await f.send(1, { ref: id, price: 120, revision: 1 });
  await f.run(offer);
  await assert.rejects(f.run(offer));
  assert.equal(buyer.system.wealth.value, 180);
  assert.equal(f.actor.system.wealth.value, 380);
  assert.equal(f.market().lots[0].stock, 0);
  assert.equal(f.market().lots[0].goods, undefined);
  const [delivered] = buyer.items;
  assert.equal(delivered.type, "weapon");
  assert.equal(delivered.name, f.item.name);
  assert.equal(delivered.system.damage, "4d6");
  assert.equal(delivered.system.quality, "excellent");
  assert.equal(delivered.system.price.market, 100);
  assert.equal(delivered.system.equipped, "owned");
  assert.equal(delivered.system.favorite, false);
  assert.equal(delivered.system.amount, 1);
  assert.equal(delivered.effects[0].flags["cyberpunk-red-core"].changes.cats[0], "skill");
  assert.equal(delivered.flags[MODULE_ID].deal, offer.id);
  assert.equal(inbox(f.market())[0].receipt.fixerId, lot.fixerId);
  await assert.rejects(f.run({ op: "restock", id }));
  await assert.rejects(f.send(1, { ref: id, price: 120 }));
});

test("the last unit of a secondhand armor batch goes to one buyer with its remaining SP", async () => {
  const f = seller();
  f.item.type = "armor";
  Object.assign(f.item.system, { amount: 1, isBodyLocation: true, bodyLocation: { sp: 11, ablation: 3 } });
  await f.run(await f.sale({ quantity: 1, price: 80 }));
  const lot = f.market().lots[0];
  assert.match(lot.body, /Торс 8\/11/);
  const a = await f.send(1, { ref: lot.id, price: 100 }),
    b = await f.send(0, { ref: lot.id, price: 100 });
  const results = await Promise.allSettled([f.run(a), f.run(b)]);
  assert.deepEqual(
    results.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  assert.equal(f.actors[1].items[0].system.bodyLocation.ablation, 3);
  assert.equal(f.actors[1].system.wealth.value, 200);
  assert.equal(f.actor.system.wealth.value, 380);
  assert.equal(inbox(f.market()).find((r) => r.id === b.id).status, "lost");
  assert.equal(f.market().lots[0].stock, 0);
});

test("a GM reprices the unsold units only, explicitly closing pending quotes and expiring stale forms", async () => {
  const f = seller();
  await f.run(await f.sale());
  const id = f.market().lots[0].id;
  const first = await f.send(1, { ref: id, price: 80 });
  await f.run({ ...first, op: "counter", quote: 95 });
  const before = inbox(f.market())[0];
  const cmd = { op: "price", id, price: 110, revision: 0 };
  await assert.rejects(f.run(cmd));
  for (const price of [0, 1.2, -4, 1000001])
    await assert.rejects(f.run({ ...cmd, price, closeBids: [first.id] }));
  await f.run({ ...cmd, closeBids: [first.id] });
  await assert.rejects(f.send(1, { kind: "agree", ref: first.id, previous: before.turn, price: 95 }));
  await assert.rejects(f.send(1, { ref: id, price: 100, revision: 0 }));
  await assert.rejects(f.run({ ...cmd, price: 90 }));
  assert.equal(f.market().lots[0].stock, 2);
  assert.equal(f.actors[1].system.wealth.value, 300);
  const sale = await f.send(1, { ref: id, price: 110 });
  await f.run(sale);
  assert.equal(f.market().lots[0].stock, 1);
  await f.run({ ...cmd, price: 85, revision: 1 });
  assert.equal(inbox(f.market()).find((r) => r.id === sale.id).receipt.price, 110);
  const last = await f.send(1, { ref: id, price: 75, revision: 2 });
  assert.ok(last.contest);
  await f.run(last);
  assert.equal(f.actors[1].system.wealth.value, 115);
  assert.equal(f.actors[1].items.length, 2);
  assert.equal(f.market().lots[0].stock, 0);
});

test("failed or rejected purchases never create stock, and manual settlement publishes only once", async () => {
  for (const decision of ["reject", "refund", "release", "finish"]) {
    const f = seller(),
      req = await f.sale();
    if (decision === "reject") await f.run({ ...req, op: "reject" });
    else {
      f.actor.deltaLedgerProperty = async () => {
        if (decision !== "refund") f.actor.system.wealth.value = 377;
        throw new Error("offline");
      };
      await assert.rejects(f.run(req));
    }
    assert.equal(f.market().lots.length, 5);
    if (["finish", "release"].includes(decision)) {
      const cmd = { op: "reconcile", id: req.id, returnStock: decision === "release" };
      assert.equal(locked(f.market(), req.fixerId), true);
      assert.equal(wallet(f.market(), req.fixerId).balance, 5000);
      await assert.rejects(f.run({ op: "wallet", id: req.fixerId, revision: 0, markup: 0, balance: 0 }));
      await f.run(cmd);
      await assert.rejects(f.run(cmd));
      assert.equal(f.actor.system.wealth.value, 377);
    }
    assert.ok(!f.market().results.some((r) => r.pendingLot));
    assert.ok(!f.market().results.some((r) => r.payment));
    assert.equal(wallet(f.market(), req.fixerId).balance, decision === "finish" ? 4840 : 5000);
    assert.equal(f.market().lots.length, decision === "finish" ? 6 : 5);
  }
});

test("inventory delivery failure restores the lot, the snapshot and the buyer's balance", async () => {
  const f = seller();
  await f.run(await f.sale({ quantity: 1 }));
  const id = f.market().lots[0].id;
  f.actors[1].createEmbeddedDocuments = async () => {
    throw new Error("offline");
  };
  await assert.rejects(f.run(await f.send(1, { ref: id, price: 100 })));
  assert.equal(f.market().lots[0].stock, 1);
  assert.equal(f.market().lots[0].goods.type, "gear");
  assert.equal(wallet(f.market(), f.offer.fixerId).balance, 4840);
  assert.equal(f.actors[1].system.wealth.value, 300);
});

test("an unpriced custom stack gets a per-unit price and a full shelf blocks payment before any debit", async () => {
  const f = seller();
  f.item.system.price.market = 0;
  while (f.market().lots.length < 60)
    f.market().lots.push({ ...f.offer, id: "batch" + f.market().lots.length });
  const req = await f.sale({ price: 135 });
  await assert.rejects(f.run(req), /свободных мест/);
  assert.equal(f.item.system.amount, 3);
  assert.equal(f.actor.system.wealth.value, 300);
  await f.run({ op: "removeLot", id: "batch59" });
  await f.run(req);
  assert.equal(f.market().lots[0].price, 85);
  assert.equal(f.market().lots[0].stock, 2);
});

test("a tie or loss requires a fixer quote, then consent of the owner even when their balance is zero", async () => {
  for (const score of [16, 8]) {
    const f = seller();
    f.actor.tradeScore = score;
    f.actor.system.wealth.value = 0;
    const req = await f.sale({ quantity: 3 });
    assert.equal(canAccept(req), false);
    await assert.rejects(f.run(req));
    await f.run({ ...req, op: "counter", quote: 135 });
    const row = inbox(f.market())[0];
    await assert.rejects(f.send(1, { kind: "agree", ref: req.id, previous: row.turn, price: 135 }));
    const agreed = await f.send(0, { kind: "agree", ref: req.id, previous: row.turn, price: 135 });
    await f.run({ op: "match", messageId: agreed.turn });
    await assert.rejects(f.run({ op: "match", messageId: agreed.turn }));
    assert.equal(f.actor.items.length, 0);
    assert.equal(f.actor.system.wealth.value, 135);
  }
});

test("unsupported, loaded, linked and worn items stay off the market, ammo prices are per ten rounds", () => {
  const f = seller();
  for (const system of [
    { installedIn: ["parent"] },
    { isInstalled: true },
    { isTracked: true },
    { hasInstalled: true },
    { core: true },
    { equipped: "equipped" },
    { magazine: { value: 1 } },
    { installedItems: { list: ["other"] } },
    { amount: 0 },
  ]) {
    f.actor.items = [{ ...f.item, system }];
    assert.equal(inventory(f.actor).length, 0);
  }
  f.actor.items = [
    f.item,
    { id: "container", type: "gear", system: { installedItems: { list: ["owned"] } } },
    { ...f.item, id: "skill", type: "skill" },
  ];
  assert.equal(inventory(f.actor).length, 0);
  f.actor.items = [{ ...f.item, type: "ammo" }];
  assert.equal(inventory(f.actor)[0].unit, 10);
  f.actor.items[0].system.variety = "rocket";
  assert.equal(inventory(f.actor)[0].unit, 100);
});
test("forged rolls, quantity changes, stale items, rejection and raids cannot credit a sale", async () => {
  for (const mode of ["forged", "amount", "equipped", "reject", "cancel", "raid", "qty", "owner", "npc"]) {
    const f = seller();
    await assert.rejects(f.sale({ quantity: 4 }));
    await assert.rejects(f.sale({ quantity: -1 }));
    const r = await f.sale();
    if (mode === "forged") f.messages[1].author = f.players[0];
    if (mode === "amount") f.item.system.amount = 1;
    if (mode === "equipped") f.item.system.equipped = "equipped";
    if (mode === "reject") await f.run({ ...r, op: "reject" });
    if (mode === "cancel") await f.send(0, { kind: "cancel", ref: r.id });
    if (mode === "raid") await f.run({ op: "mode", mode: "raid" });
    if (mode === "qty") r.quantity = 3;
    if (mode === "owner") f.players[0].character = "p2";
    if (mode === "npc") await dispatchAction("deleteNpc", { contactId: r.fixerId });
    await assert.rejects(f.run(r));
    assert.equal(f.item.system.amount, mode === "amount" ? 1 : 3);
    assert.equal(f.actor.system.wealth.value, 300);
    assert.equal(f.state().chats.length, 0);
  }
});
test("a failed ledger credit restores both a partial stack and a deleted item, ambiguous outcomes lock", async () => {
  for (const qty of [1, 3]) {
    const f = seller();
    const r = await f.sale({ quantity: qty });
    f.actor.deltaLedgerProperty = async () => {
      throw new Error("offline");
    };
    await assert.rejects(f.run(r));
    assert.equal(f.actor.items[0].id, "owned");
    assert.equal(f.actor.items[0].system.amount, 3);
    assert.equal(f.actor.system.wealth.value, 300);
    assert.equal(inbox(f.market())[0].status, "refund");
    await assert.rejects(f.run(r));
  }
  const f = seller(),
    r = await f.sale();
  f.actor.deltaLedgerProperty = async () => {
    f.actor.system.wealth.value = 377;
    throw new Error("unknown");
  };
  await assert.rejects(f.run(r));
  await assert.rejects(f.run(r));
  assert.equal(inbox(f.market())[0].status, "locking");
  await f.run({ op: "reconcile", id: r.id, returnStock: true });
  assert.equal(f.market().lots[0].stock, 1);
  assert.equal(f.actor.system.wealth.value, 377);
});
test("retail and full asking prices require no haggle, discounted buys use the opposed result", async () => {
  const f = fixture();
  f.actors[0].tradeScore = 11;
  const bid = await f.send();
  await assert.rejects(f.run(bid));
  await f.send(0, { kind: "cancel", ref: bid.id });
  const normal = await f.send(0, { price: f.offer.price });
  assert.equal(normal.contest, undefined);
  await f.run(normal);
  assert.equal(f.actors[0].system.wealth.value, 210);
});
test("starter stock and legacy stock resolve to five different NPC fixers", async () => {
  const f = fixture(),
    lots = f.market().lots;
  const ids = lots.map((l) => l.fixerId);
  assert.equal(new Set(ids).size, 5);
  for (const l of lots) {
    delete l.fixerId;
    assert.equal(sellerId(l), ids[lots.indexOf(l)]);
  }
  await f.run({ op: "restock", id: f.offer.id });
  assert.deepEqual(
    f.market().lots.map((l) => l.fixerId),
    ids,
  );
});
test("new NPC owns an existing listing, replies share one DM, receipt is private after reassignment", async () => {
  const f = fixture(),
    id = f.offer.id;
  await dispatchAction("upsertNpc", { contact: { name: "Ласточка", role: "Фиксер" } });
  const npc = f.state().customContacts.find((c) => c.name === "Ласточка");
  const assign = (fixerId) => f.run({ op: "fixer", id, fixerId });
  await assert.rejects(assign("actor-p1"));
  await assert.rejects(assign("unknown"));
  await assign(npc.id);
  await assert.rejects(f.send(0, { fixerId: "npc-rogue" }));
  const bid = await f.send();
  assert.equal(bid.fixerId, npc.id);
  assert.equal(f.state().chats.length, 0);
  await f.run(bid);
  await assert.rejects(f.run(bid));
  const thread = f.state().chats[0],
    line = thread.messages[0];
  assert.equal(thread.messages.length, 1);
  assert.deepEqual(thread.memberIds, ["actor-p1", npc.id]);
  assert.equal(thread.isPublic, false);
  assert.equal(line.senderId, npc.id);
  assert.doesNotMatch(JSON.stringify(thread), /Киберглаз|Кассета|Привет/);
  assert.equal(privateReceipts(npc.id)(thread, line).price, 70);
  game.user = f.players[1];
  assert.equal(privateReceipts("actor-p2")(thread, line), null);
  game.user = f.players[0];
  assert.equal(privateReceipts("actor-p1")(thread, line).name, f.offer.name);
  assert.equal(privateReceipts("actor-p2")(thread, line), null);
  game.user = f.gm;
  await f.run({ op: "restock", id });
  await f.run(await f.send(0, { price: 80 }));
  assert.equal(f.state().chats.length, 1);
  assert.equal(f.state().chats[0].messages.length, 2);
  await assign("npc-padre");
  assert.equal(inbox(f.market())[0].receipt.fixerId, npc.id);
  await f.run({ op: "restock", id });
  await f.run(await f.send());
  assert.equal(f.state().chats.length, 2);
  assert.equal(f.state().chats[0].messages[0].senderId, "npc-padre");
});
test("reassigning a live listing needs acknowledgement of each pending offer and never charges anyone", async () => {
  const f = fixture(),
    bid = await f.send();
  const change = { op: "fixer", id: f.offer.id, fixerId: "npc-padre" };
  await assert.rejects(f.run(change));
  const bid2 = await f.send(1);
  await assert.rejects(f.run({ ...change, closeBids: [bid.id] }));
  await f.run({ ...change, closeBids: [bid.id, bid2.id] });
  await assert.rejects(f.run(bid));
  assert.equal(f.state().chats.length, 0);
  assert.equal(f.market().lots[0].stock, 1);
  assert.equal(f.actors[0].system.wealth.value, 300);
  assert.ok(inbox(f.market()).every((r) => r.status === "stale"));
});
test("a confirmed manual handoff pings exactly once, with no second payment", async () => {
  const f = fixture(),
    bid = await f.send();
  f.market().results.push({ id: bid.id, status: "locking", lot: bid.ref });
  const finish = { op: "reconcile", id: bid.id, returnStock: false };
  await assert.rejects(f.run({ op: "fixer", id: bid.ref, fixerId: "npc-wakako" }));
  await f.run(finish);
  await assert.rejects(f.run(finish));
  assert.equal(f.state().chats[0].messages.length, 1);
  assert.equal(inbox(f.market())[0].receipt.fixerId, "npc-regina");
  assert.equal(f.actors[0].system.wealth.value, 300);
});
test("custom NPC on a new listing is resolved by ID, including rename and removal", async () => {
  const f = fixture();
  await dispatchAction("upsertNpc", { contact: { name: "Сова" } });
  const npc = f.state().customContacts.find((c) => c.name === "Сова");
  const create = { op: "lot", uuid: f.offer.uuid, name: "Моно", price: 90, stock: 1, group: "Хром" };
  await assert.rejects(f.run({ ...create, fixerId: "actor-p1" }));
  await f.run({ ...create, fixerId: npc.id });
  const lot = f.market().lots[0];
  assert.equal(lot.fixerId, npc.id);
  await dispatchAction("upsertNpc", { contact: { id: npc.id, name: "Филин" } });
  const bid = await f.send(0, { ref: lot.id });
  await f.run(bid);
  assert.equal(inbox(f.market())[0].receipt.sellerName, "Филин");
  await f.run({ op: "restock", id: lot.id });
  await dispatchAction("deleteNpc", { contactId: npc.id });
  await assert.rejects(f.send(0, { ref: lot.id }));
  await f.run({ op: "fixer", id: lot.id, fixerId: "npc-rogue" });
  const next = await f.send(0, { ref: lot.id });
  await f.run({ ...next, op: "reject" });
  assert.equal(f.state().chats.length, 1);
  assert.equal(f.state().chats[0].messages.length, 1);
});
test("multiple private rounds, agreement and repeated clicks settle the latest turn exactly once", async () => {
  const f = fixture(),
    first = await f.send();
  await f.run({ ...first, op: "counter", quote: 84, reply: "Кодовое слово" });
  const quoted = inbox(f.market())[0];
  assert.equal(quoted.side, "fixer");
  await assert.rejects(f.run(first));
  await assert.rejects(f.run({ ...quoted, op: "accept" }));
  await assert.rejects(f.run({ ...quoted, op: "counter", quote: 80 }));
  assert.deepEqual(f.messages[1].whisper.sort(), ["gm", "up1"]);
  game.user = f.players[1];
  assert.equal(inbox(f.market()).length, 0);
  const next = await f.send(0, { kind: "bid", ref: first.id, previous: quoted.turn, price: 70 });
  await assert.rejects(f.run(first)); // same amount and text but another turn
  await f.run({ ...next, op: "counter", quote: 76 });
  const last = inbox(f.market())[0];
  await assert.rejects(f.send(0, { kind: "agree", ref: first.id, previous: quoted.turn, price: 84 }));
  await assert.rejects(f.send(0, { kind: "agree", ref: first.id, previous: last.turn, price: 73 }));
  const agreement = await f.send(0, { kind: "agree", ref: first.id, previous: last.turn, price: 76 });
  assert.equal(agreement.agreed, true);
  assert.deepEqual(
    agreement.rounds.map((r) => r.price),
    [70, 84, 70, 76, 76],
  );
  assert.equal(f.actors[0].system.wealth.value, 300);
  assert.equal(f.market().lots[0].stock, 1);
  const match = { op: "match", messageId: agreement.turn, price: 1 };
  const res = await Promise.allSettled([f.run(match), f.run(match), f.run(agreement)]);
  assert.equal(res.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(f.actors[0].system.wealth.value, 224);
  assert.equal(f.actors[0].items.length, 1);
  assert.equal(f.market().lots[0].stock, 0);
  assert.equal(f.state().chats[0].messages.length, 1);
  assert.equal(inbox(f.market())[0].receipt.price, 76);
  assert.ok(!JSON.stringify(f.state()).includes("Кодовое слово"));
});
test("only the correct buyer can accept a genuine counter for their actor, lot and seller", async () => {
  const f = fixture(),
    bid = await f.send();
  const reply = { ...bid, op: "counter", quote: 80 };
  for (const quote of [0, -5, 1.2, 91, Infinity]) await assert.rejects(f.run({ ...reply, quote }));
  await assert.rejects(f.run({ ...reply, fixerId: "npc-rogue" }));
  await f.run(reply);
  const quote = f.messages.find((m) => m.flags[MODULE_ID].darknet.kind === "counter");
  const flags = quote.flags[MODULE_ID].darknet;
  const bogus = async (patch, author = f.players[0]) => {
    const id = "x" + f.messages.length;
    f.messages.push({
      ...quote,
      id,
      author,
      flags: { [MODULE_ID]: { darknet: { ...flags, kind: "agree", previous: quote.id, ...patch } } },
    });
    await assert.rejects(f.run({ op: "match", messageId: id }));
  };
  await bogus({}, f.players[1]);
  await bogus({}, f.gm);
  for (const patch of [
    { lot: "elsewhere" },
    { actorId: "p2" },
    { fixerId: "npc-rogue" },
    { buyer: "up2" },
    { price: 1 },
    { previous: bid.id },
    { channel: "nightnet" },
  ])
    await bogus(patch);
  quote.author = f.players[0];
  await bogus({});
  assert.equal(inbox(f.market())[0].turn, bid.id);
  assert.equal(f.market().lots[0].stock, 1);
  assert.equal(f.actors[0].system.wealth.value, 300);
});
test("rejection, withdrawal, change of seller or an interrupted match cannot charge a player", async () => {
  for (const reason of ["reject", "cancel", "fixer", "raid", "balance", "identity", "lost"]) {
    const f = fixture(),
      first = await f.send();
    await f.run({ ...first, op: "counter", quote: 77 });
    const current = inbox(f.market())[0];
    if (reason === "reject") await f.run({ ...current, op: "reject", reply: "Дешевле не отдам" });
    if (reason === "cancel") await f.send(0, { kind: "cancel", ref: first.id });
    if (reason === "fixer")
      await f.run({ op: "fixer", id: first.ref, fixerId: "npc-rogue", closeBids: [first.id] });
    const agree = { kind: "agree", price: 77, previous: current.turn, ref: first.id };
    if (["reject", "cancel", "fixer"].includes(reason)) {
      await assert.rejects(f.send(0, agree));
      if (reason === "reject") assert.equal(inbox(f.market())[0].answer, "Дешевле не отдам");
    } else {
      const { turn } = await f.send(0, agree);
      if (reason === "raid") await f.run({ op: "mode", mode: "raid" });
      if (reason === "balance") f.actors[0].system.wealth.value = 76;
      if (reason === "identity") f.players[0].character = "p2";
      if (reason === "lost") await f.run(await f.send(1));
      await assert.rejects(f.run({ op: "match", messageId: turn }));
    }
    assert.equal(f.actors[0].system.wealth.value, reason === "balance" ? 76 : 300);
    assert.equal(f.actors[0].items.length, 0);
    assert.equal(f.market().lots[0].stock, reason === "lost" ? 0 : 1);
  }
});
test("a sale requires GM approval and is serialized with competing bids", async () => {
  const f = fixture(),
    first = await f.send(),
    second = await f.send(1, { price: 80 });
  assert.deepEqual(
    f.actors.map((a) => a.system.wealth.value),
    [300, 300],
  );
  const result = await Promise.allSettled([f.run(first), f.run(second)]);
  assert.deepEqual(
    result.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  assert.deepEqual(
    f.actors.map((a) => a.system.wealth.value),
    [230, 300],
  );
  assert.equal(f.market().lots[0].stock, 0);
  assert.equal(f.actors[0].items.length, 1);
  assert.equal(f.actors[1].items.length, 0);
  assert.equal(f.market().results[1].status, "lost");
  assert.equal(f.state().chats.length, 1);
  assert.ok(!f.state().chats[0].memberIds.includes("actor-p2"));
  await assert.rejects(f.run(first));
  await f.run({ op: "restock", id: f.offer.id });
  await assert.rejects(f.run(second));
  assert.equal(f.market().lots[0].stock, 1);
});
test("no debit during raids, on unassigned users, overspend, stale or withdrawn offers", async () => {
  const f = fixture(),
    bid = await f.send();
  await f.run({ op: "mode", mode: "raid" });
  await assert.rejects(f.run(bid));
  await f.run({ op: "mode", mode: "open" });
  f.actors[0].system.wealth.value = 69;
  await assert.rejects(f.run(bid));
  f.actors[0].system.wealth.value = 300;
  f.players[0].character = "p2";
  await assert.rejects(f.run(bid));
  f.players[0].character = "p1";
  await assert.rejects(f.run({ ...bid, price: 71 }));
  await f.send(0, { kind: "cancel", ref: bid.id });
  await assert.rejects(f.run(bid));
  assert.equal(f.market().lots[0].stock, 1);
  assert.equal(f.actors[0].system.wealth.value, 300);
});
test("delivery failure refunds the sheet and restores exactly one item", async () => {
  const f = fixture(),
    bid = await f.send();
  f.actors[0].createEmbeddedDocuments = async () => {
    throw new Error("offline");
  };
  await assert.rejects(f.run(bid), /отменена/);
  assert.equal(f.actors[0].system.wealth.value, 300);
  assert.equal(f.market().lots[0].stock, 1);
  assert.equal(f.market().results[0].status, "refund");
  assert.equal(f.state().chats.length, 0);
  await assert.rejects(f.run(bid));
});
test("a disconnected settlement stays locked until a GM reviews it", async () => {
  const f = fixture(),
    bid = await f.send();
  f.actors[0].createEmbeddedDocuments = async () => {
    throw new Error("offline");
  };
  f.actors[0].deltaLedgerProperty = async (key, value) => {
    if (value > 0) throw new Error("ledger offline");
    f.actors[0].system.wealth.value += value;
  };
  await assert.rejects(f.run(bid));
  assert.equal(f.market().results[0].status, "locking");
  await assert.rejects(f.run(bid));
  assert.ok(locked(f.market(), bid.fixerId));
  await assert.rejects(f.run({ op: "wallet", id: bid.fixerId, revision: 0, markup: 0, balance: 0 }));
  await assert.rejects(f.run({ op: "removeLot", id: f.offer.id }));
  await f.run({ op: "reconcile", id: bid.id, returnStock: true });
  assert.equal(wallet(f.market(), bid.fixerId).balance, 5000);
  assert.ok(!locked(f.market(), bid.fixerId));
  assert.equal(f.state().chats.length, 0);
  assert.equal(f.market().lots[0].stock, 1);
  await assert.rejects(f.run({ op: "reconcile", id: bid.id, returnStock: true }));
});
test("inventory receives only one uninstalled copy and preserves item effects", () => {
  const f = fixture();
  const item = asInventoryItem(f.doc, "order");
  assert.equal(item._id, undefined);
  assert.equal(item.flags[MODULE_ID].deal, "order");
  assert.deepEqual(item.system, { isInstalled: false, installedIn: [], equipped: "owned", amount: 1 });
  assert.deepEqual(item.effects, [{ name: "passive" }]);
});
test("only approved public copy goes to the feed, no identity and no private replies", async () => {
  const f = fixture();
  const ad = await f.send(0, {
    kind: "tip",
    ref: "",
    name: "Поиск кассеты",
    group: "Ищу",
    text: "Плачу за находку",
  });
  assert.equal(f.market().posts.length, 2);
  assert.deepEqual(f.messages[0].whisper, ["up1", "gm"]);
  await f.run({ ...ad, op: "publish" });
  assert.equal(f.market().posts[0].alias, "Кассета");
  assert.equal(f.market().posts[0].name, "Поиск кассеты");
  const request = await f.send(1, { kind: "contact", ref: f.market().posts[0].id, text: "Личный отклик" });
  await f.run({ ...request, op: "answer", reply: "Личный ответ" });
  assert.doesNotMatch(JSON.stringify(f.market()), /up1|Личный ответ|Личный отклик/);
  game.user = f.players[0];
  assert.equal(inbox(f.market()).length, 1);
  await assert.rejects(manageMarket(f.state(), { op: "start" }, () => {}));
});
test("jammed players, missing item data and invalid bids leave sheets untouched", async () => {
  const f = fixture();
  await assert.rejects(f.send(0, { price: 91 }));
  await assert.rejects(f.send(0, { price: -1 }));
  await assert.rejects(f.send(0, { price: 0.1 }));
  f.state().jammer = { allJammed: true };
  await assert.rejects(f.send());
  f.state().jammer = { allJammed: false };
  const bid = await f.send();
  globalThis.fromUuid = async () => null;
  await assert.rejects(f.run(bid));
  assert.equal(f.actors[0].system.wealth.value, 300);
  assert.equal(f.market().lots[0].stock, 1);
});
test("the market accepts only a local active GM decision with transfers enabled", async () => {
  const f = fixture(),
    bid = await f.send();
  let receive;
  game.socket = {
    on: (channel, fn) => {
      receive = fn;
    },
  };
  registerSocketListener();
  await receive({
    type: "mutate",
    action: "market",
    senderUserId: f.gm.id,
    senderPersonaId: "npc-rogue",
    payload: bid,
  });
  assert.equal(f.market().lots[0].stock, 1);
  game.users.activeGM = null;
  await assert.rejects(f.run(bid));
  game.users.activeGM = f.gm;
  const get = game.settings.get;
  game.settings.get = (mod, k) => (k === "allowEbTransfers" ? false : get(mod, k));
  await assert.rejects(f.run(bid));
  assert.equal(f.actors[0].system.wealth.value, 300);
});

const webCommand = (data) => dispatchAction("nightnet", data);
test("clothing is sold only on the city map, including previously queued orders", async () => {
  const f = fixture();
  const order = await f.send();
  f.doc.type = "clothing";
  await assert.rejects(() => f.run(order), /на карте Найт-Сити/);
  assert.equal(f.actors[0].system.wealth.value, 300);
  assert.equal(f.actors[0].items.length, 0);
  assert.equal(f.market().lots[0].stock, 1);
});

function shopDraft(f) {
  return {
    rev: 0,
    name: "Линза",
    domain: "vision.nc",
    theme: "lens",
    sector: "Магазины",
    pages: [
      {
        label: "Магазин",
        title: "Витрина",
        blocks: [
          { type: "product", name: "Киберглаз", uuid: f.offer.uuid, price: 100, stock: 1 },
          { type: "request", name: "Записаться" },
        ],
      },
    ],
  };
}
async function cityRequest(f, idx, data) {
  game.user = f.players[idx];
  try {
    await sendRequest(f.state(), data, storefront(f.state()));
  } finally {
    game.user = f.gm;
  }
  return inbox(storefront(f.state()))[0];
}
test("the public directory starts with 18 distinct pages and routes every cross-link", () => {
  const f = fixture();
  const sites = sitesOf(f.state()),
    pages = sites.flatMap((s) => s.pages.map((p) => pageUrl(s, p)));
  assert.equal(new Set(pages).size, 18);
  for (const b of sites.flatMap((s) => s.pages.flatMap((p) => p.blocks)))
    if (b.type === "link") assert.ok(pages.includes(b.target));
  assert.equal(f.state().nightnet, undefined);
  assert.match(localLinks("Адрес nc://vision.nc/shop."), /data-nav-route="browser"/);
  assert.doesNotMatch(localLinks("https://vision.nc/shop <i>"), /<button|<i>/);
});
test("website publication validates domains, only accepts active GM writes and strips draft data", async () => {
  const f = fixture(),
    site = shopDraft(f);
  for (const domain of ["n54.nc", "afterlife.nc", "https://url", "@.nc", "some.xyz"])
    await assert.rejects(webCommand({ op: "publish", site: { ...site, domain } }));
  const blocked = structuredClone(site);
  blocked.pages[0].blocks.push({ type: "link", name: "link", target: "https://example.com" });
  await assert.rejects(webCommand({ op: "publish", site: blocked }));
  game.users.activeGM = null;
  await assert.rejects(webCommand({ op: "publish", site }));
  game.users.activeGM = f.gm;
  const { published: s } = await webCommand({ op: "publish", site: { ...site, notes: "not in the world" } });
  assert.equal(s.notes, undefined);
  assert.equal(s.rev, 1);
  assert.equal(sitesOf(f.state()).length, 7);
  await assert.rejects(webCommand({ op: "publish", site }));
  await webCommand({ op: "offline", site: s });
  assert.equal(sitesOf(f.state()).length, 6);
});
test("fixed retail prices, reservations and competing orders are independent of darknet", async () => {
  const f = fixture(),
    { published: site } = await webCommand({ op: "publish", site: shopDraft(f) });
  const ref = site.pages[0].blocks[0].id;
  const buy = { kind: "buy", ref, price: 100 };
  await assert.rejects(cityRequest(f, 0, { ...buy, price: 70 }));
  const first = await cityRequest(f, 0, buy),
    second = await cityRequest(f, 1, buy);
  assert.equal(inbox(f.market()).length, 0);
  const accept = (r) => webCommand({ op: "order", request: { ...r, op: "accept" } });
  await assert.rejects(f.run({ ...first, op: "accept" }));
  const done = await Promise.allSettled([accept(first), accept(second)]);
  assert.deepEqual(
    done.map((d) => d.status),
    ["fulfilled", "rejected"],
  );
  assert.deepEqual(
    f.actors.map((a) => a.system.wealth.value),
    [200, 300],
  );
  assert.equal(f.market().lots[0].stock, 1);
  assert.equal(storefront(f.state()).lots.find((b) => b.id === ref).stock, 0);
  assert.equal(f.market().wallets, undefined);
  assert.equal(f.state().chats.length, 0);
  await assert.rejects(webCommand({ op: "publish", site }));
  await assert.rejects(accept(first));
});
test("a replacement product or unpublished page cannot fulfill an old order", async () => {
  const f = fixture(),
    { published: site } = await webCommand({ op: "publish", site: shopDraft(f) });
  const product = site.pages[0].blocks[0];
  const first = await cityRequest(f, 0, { kind: "buy", ref: product.id, price: 100 });
  product.price = 115;
  const { published: next } = await webCommand({ op: "publish", site });
  assert.equal(inbox(storefront(f.state()))[0].status, "stale");
  await assert.rejects(webCommand({ op: "order", request: { ...first, op: "accept" } }));
  const r = await cityRequest(f, 0, {
    kind: "contact",
    ref: next.pages[0].blocks[1].id,
    text: "Только для ГМ",
  });
  await webCommand({ op: "order", request: { ...r, op: "answer", reply: "Ответ только игроку" } });
  assert.doesNotMatch(JSON.stringify(f.state()), /Только для ГМ|Ответ только игроку/);
  assert.equal(inbox(storefront(f.state()))[0].answer, "Ответ только игроку");
  assert.deepEqual(
    f.actors.map((a) => a.items.length),
    [0, 0],
  );
});
