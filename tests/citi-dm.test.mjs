import test from "node:test";
import assert from "node:assert/strict";
import {
  appendMessage,
  buildDmChatId,
  countUnreadForChat,
  ensureDmChat,
  getChatDisplayMeta,
} from "../scripts/state/chat-store.js";
import { connectNpc, dmDirectory, npcSide, pulseInbox } from "../scripts/state/citi-dm.js";
import { countUnreadNotifications, getNotificationsForPersona } from "../scripts/state/notification-store.js";
import { dispatchAction, registerSocketListener } from "../scripts/state/socket-sync.js";

const vik = { id: "npc-viktor", kind: "npc", name: "Виктор" };
const wakako = { id: "npc-wakako", kind: "npc", name: "Вакако" };
const echo = { id: "actor-echo", kind: "player", name: "Эхо" };
const north = { id: "actor-north", kind: "player", name: "Север" };

const contactsById = new Map([vik, wakako, echo, north].map((c) => [c.id, c]));
const alerts = (state) =>
  getNotificationsForPersona(state, "other", { isGM: true, contactsById, lang: "ru" });

test("The GM inbox groups incoming messages by pair and clears only the answered NPC", () => {
  const a = connectNpc({ chats: [], citiPages: [{ id: vik.id, name: "Док" }] }, vik, echo);
  const b = connectNpc(a.worldState, wakako, echo);
  let state = b.worldState;
  assert.deepEqual(alerts(state), []);
  for (const [room, text, time] of [
    [a, "hello", 10],
    [b, "wait", 15],
    [a, "again", 20],
  ])
    state = appendMessage(state, room.chat.id, { senderId: echo.id, text }, time).worldState;
  assert.deepEqual(getNotificationsForPersona(state, echo.id, { contactsById }), []);
  assert.deepEqual(
    alerts(state).map((n) => [n.title, n.body, n.routeParams.chatId]),
    [
      ["Эхо → Док", "again", a.chat.id],
      ["Эхо → Вакако", "wait", b.chat.id],
    ],
  );
  assert.equal(countUnreadNotifications(alerts(state), 0, { [a.chat.id]: 20 }), 1);
  assert.equal(countUnreadNotifications(alerts(state), 20), 0);
  state = appendMessage(state, a.chat.id, { senderId: vik.id, text: "ok" }, 30).worldState;
  assert.deepEqual(
    alerts(state).map((n) => n.routeParams.chatId),
    [b.chat.id],
  );
});

test("An expired DM or a deleted NPC doesn't leave a reply notification", () => {
  const a = connectNpc({ chats: [] }, vik, echo);
  const send = (burnSeconds) =>
    appendMessage(a.worldState, a.chat.id, { senderId: echo.id, text: "secret", burnSeconds }, 50).worldState;
  assert.deepEqual(alerts(send(1)), []);
  const contacts = new Map([[echo.id, echo]]);
  assert.deepEqual(getNotificationsForPersona(send(0), "other", { isGM: true, contactsById: contacts }), []);
});

test("Player requests are acknowledged after saving and the GM replies as the addressed NPC", async (t) => {
  const previous = globalThis.game;
  t.after(() => {
    globalThis.game = previous;
  });
  const gm = { id: "gm", isGM: true },
    user = { id: "p", name: "Эхо", character: "echo", isGM: false };
  const contents = [user, gm];
  const packets = [];
  let receive,
    state = { chats: [], customContacts: [vik, wakako] };
  globalThis.game = {
    user: gm,
    users: { contents, activeGM: gm, get: (id) => contents.find((u) => u.id === id) },
    actors: { contents: [{ id: "echo", type: "character", name: "Эхо" }] },
    settings: {
      get: (_, key) => (key === "worldState" ? state : key === "activePersona" ? wakako.id : false),
      set: async (_, key, data) => {
        if (key === "worldState") state = data;
      },
    },
    socket: { on: (_, fn) => (receive = fn), emit: (_, packet) => packets.push(packet) },
  };
  registerSocketListener();
  const request = async (targetId, text, senderPersonaId = echo.id) => {
    await receive({
      type: "mutate",
      action: "citiDm",
      senderUserId: user.id,
      senderPersonaId,
      requestId: "test",
      payload: { targetId, text },
    });
    const result = packets.at(-1);
    assert.equal(result.type, "citinet-result");
    assert.equal(result.recipient, user.id);
    return result;
  };
  assert.equal((await request(vik.id, "Hi", wakako.id)).ok, false);
  assert.equal((await request(echo.id, "Hi")).ok, false);
  assert.equal((await request("missing", "Hi")).ok, false);
  assert.equal((await request(vik.id, "  ")).ok, false);
  state.jammer = { allJammed: true };
  assert.equal((await request(vik.id, "Hi")).reason, "jammed");
  assert.equal(state.chats.length, 0);
  state.jammer = {};
  assert.equal((await request(vik.id, null)).ok, true);
  assert.equal(
    packets.some((p) => p.type === "toast"),
    false,
  );
  assert.equal((await request(vik.id, "Hi")).ok, true);
  const [chat] = state.chats;
  assert.equal(state.chats.length, 1);
  assert.equal(npcSide(chat), vik.id);
  assert.equal(chat.messages[0].senderId, echo.id);
  assert.deepEqual(
    packets.filter((p) => p.type === "toast").map((p) => p.targetIds),
    [[vik.id]],
  );
  assert.equal((await dispatchAction("sendMessage", { chatId: chat.id, text: "Hey" })).ok, true);
  assert.equal(state.chats[0].messages.at(-1).senderId, vik.id);
  assert.deepEqual(packets.at(-1).targetIds, [echo.id]);
});

test("CitiNet attaches to the existing Pulse room in either participant order", () => {
  const existing = ensureDmChat({ chats: [] }, echo.id, vik.id, 10);
  const { worldState } = appendMessage(
    existing.worldState,
    existing.chat.id,
    { senderId: echo.id, text: "Before" },
    20,
  );
  const linked = connectNpc(worldState, vik, echo, 30);
  assert.equal(linked.chat.id, buildDmChatId(vik.id, echo.id));
  assert.equal(linked.chat.messages[0].text, "Before");
  assert.deepEqual(linked.chat.memberIds, [echo.id, vik.id]);
  assert.equal(npcSide(linked.chat), vik.id);
  assert.equal(worldState.chats[0].citiNpcId, undefined);
  const again = connectNpc(linked.worldState, vik, echo, 50);
  assert.equal(again.worldState.chats.length, 1);
  assert.equal(again.chat.createdAt, 10);
});

test("Pulse lists the GM's linked chats separately even with a different Agent active", () => {
  const existing = ensureDmChat({ chats: [] }, echo.id, north.id, 1);
  const first = connectNpc(existing.worldState, vik, echo);
  const second = connectNpc(first.worldState, wakako, echo);
  const world = appendMessage(
    second.worldState,
    first.chat.id,
    { senderId: vik.id, text: "From Vik" },
    20,
  ).worldState;
  assert.notEqual(first.chat.id, second.chat.id);
  assert.equal(pulseInbox(world, "unrelated", { isGM: true }).length, 2);
  assert.equal(pulseInbox(world, vik.id, { isGM: true }).length, 2);
  assert.equal(pulseInbox(world, north.id).length, 1);
  assert.equal(pulseInbox(world, echo.id).length, 3);
  assert.equal(pulseInbox(world, "unrelated").length, 0);
  const thread = world.chats.find((c) => c.id === first.chat.id);
  assert.equal(countUnreadForChat(thread, npcSide(thread)), 0);
  assert.equal(countUnreadForChat(thread, echo.id), 1);
  assert.equal(world.chats.find((c) => c.id === second.chat.id).messages.length, 0);
});

test("Only a real NPC and a player can be linked; groups and mismatched pairs stay unchanged", () => {
  const state = { chats: [] };
  for (const [writer, target] of [
    [vik, vik],
    [vik, wakako],
    [north, echo],
    [null, echo],
    [vik, null],
    [{ ...vik, ownerUserId: "owner" }, echo],
  ]) {
    assert.equal(connectNpc(state, writer, target), null);
  }
  const { chat } = connectNpc(state, vik, echo);
  for (const patch of [
    { memberIds: [vik.id, north.id] },
    { kind: "group" },
    { isPublic: true },
    { memberIds: [vik.id, echo.id, north.id] },
  ]) {
    const broken = { ...chat, ...patch };
    assert.equal(npcSide(broken), "");
    assert.equal(connectNpc({ chats: [broken] }, vik, echo), null);
  }
});

test("CitiNet DM uses the social photo and name without renaming Agent contacts", () => {
  const byId = new Map([
    [vik.id, vik],
    [echo.id, echo],
  ]);
  const { chat, worldState } = connectNpc(
    { chats: [], citiPages: [{ id: vik.id, name: "Док", socialAvatar: "icons/face.webp" }] },
    vik,
    echo,
  );
  const directory = dmDirectory(worldState, chat, byId);
  const meta = getChatDisplayMeta(chat, echo.id, directory, "ru");
  assert.equal(meta.title, "Док");
  assert.equal(meta.avatar, "icons/face.webp");
  assert.equal(getChatDisplayMeta(chat, npcSide(chat), directory, "ru").title, "Эхо");
  assert.equal(byId.get(vik.id).name, vik.name);
});
