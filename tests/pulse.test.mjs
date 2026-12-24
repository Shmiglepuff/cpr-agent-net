import test from "node:test";
import assert from "node:assert/strict";
import { renderChatsListView, starred, toggleStar } from "../scripts/ui/views/messenger.js";
import { renderWalletView } from "../scripts/ui/views/wallet-view.js";
import { countUnreadForChat } from "../scripts/state/chat-store.js";

function fixture() {
  const now = Date.now();
  const contacts = ["me", "one", "two"].map((id) => ({
    id,
    name: id,
    handle: "@" + id,
    role: "runner",
    actorId: id,
    eurobucks: 123,
  }));
  const worldState = {
    chats: contacts.slice(1).map((c, i) => ({
      kind: "dm",
      id: "room" + i,
      memberIds: ["me", c.id],
      updatedAt: now - i,
      messages: [
        { id: "old", timestamp: now - 50, senderId: c.id, text: "<Улика>" },
        { id: "expired", timestamp: now - 10, senderId: c.id, text: "контракт", burnAt: now - 1 },
      ],
    })),
    transfers: [],
  };
  worldState.chats.push({
    kind: "dm",
    id: "private",
    memberIds: ["one", "two"],
    messages: [{ senderId: "one", text: "чужой диалог", timestamp: now }],
  });
  globalThis.game = { user: { id: "alice" }, world: { id: "campaign" }, messages: { contents: [] } };
  return {
    worldState,
    contacts,
    contactsById: new Map(contacts.map((c) => [c.id, c])),
    lang: "ru",
    activePersona: contacts[0],
    readState: { chats: {} },
  };
}
test("Pulse searches visible messages only, skips expired content and scans earlier messages", () => {
  const ctx = fixture();
  assert.equal(countUnreadForChat(ctx.worldState.chats[0], "me"), 1);
  const results = renderChatsListView({ ...ctx, pulseQuery: "улика" });
  assert.match(results, /data-pulse-match="old"/);
  assert.doesNotMatch(results, /<Улика>/);
  for (const q of ["контракт", "чужой диалог"])
    assert.doesNotMatch(renderChatsListView({ ...ctx, pulseQuery: q }), /data-open-chat/);
  assert.doesNotMatch(renderChatsListView({ ...ctx, chatFilter: "deals" }), /data-open-chat/);
});
test("Pulse pins are isolated by user, persona and world, drafts do not leave the inbox", () => {
  const ctx = fixture();
  toggleStar("me", "chat", "room1");
  const chatDrafts = new Map([[JSON.stringify(["me", "room1"]), { text: "остановка" }]]);
  const html = renderChatsListView({ ...ctx, chatDrafts });
  assert.ok(html.indexOf("room1") < html.indexOf("room0"));
  assert.match(html, /Черновик · остановка/);
  assert.equal(starred("other", "chat").size, 0);
  assert.equal(starred("me", "people").size, 0);
  game.user.id = "bob";
  assert.equal(starred("me", "chat").size, 0);
  game.user.id = "alice";
  game.world.id = "second";
  assert.equal(starred("me", "chat").size, 0);
  game.world.id = "campaign";
  toggleStar("me", "chat", "room1");
  assert.equal(starred("me", "chat").size, 0);
});
test("NC Pay masks amounts and hides transfers between other personas", () => {
  const ctx = fixture();
  const tx = { toId: "me", fromId: "one", fromName: "one", toName: "me", amount: 777, timestamp: Date.now() };
  ctx.worldState.transfers = [tx, { ...tx, toId: "two", reason: "закрыто" }];
  assert.match(renderWalletView(ctx), /\+777/);
  assert.doesNotMatch(renderWalletView(ctx), /закрыто/);
  assert.doesNotMatch(renderWalletView({ ...ctx, hideBalance: true }), /777 €|123 €/);
});
