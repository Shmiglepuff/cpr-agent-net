import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  AGENT_STICKERS,
  AGENT_THEMES,
  GIG_STATUSES,
  MODULE_ID,
  NEWS_PRIORITIES,
  WALLPAPER_ASSET,
} from "../scripts/data/constants.js";
import { buildEmptyWorldState, buildStarterNpcs, upgradeWorldState } from "../scripts/data/starter-pack.js";
import { pickRandomCitiNetRumor, pickRandomNewsRumor } from "../scripts/data/rumors-2077.js";
import {
  escapeHtml,
  extractHashtags,
  formatEb,
  normalizeHandle,
  safeMediaUrl,
} from "../scripts/state/utils.js";
import {
  buildContactsDirectory,
  deleteCustomContact,
  readActorHumanity,
  resolveActivePersona,
  upsertCustomContact,
} from "../scripts/state/contacts-store.js";
import {
  appendMessage,
  countUnreadForChat,
  createGroupChat,
  deleteMessage,
  ensureDmChat,
  extractMentionedIds,
  getVisibleChats,
  isMessageBurned,
  recordReadReceipt,
  toggleMessageReaction,
  togglePinMessage,
  updateGroupChat,
  voteInPoll,
} from "../scripts/state/chat-store.js";
import {
  addPostComment,
  createNewsBulletin,
  createPost,
  filterFeedPosts,
  getFollowerCount,
  getSubscribersToNotify,
  isSubscribed,
  togglePostLike,
  toggleSubscription,
} from "../scripts/state/social-store.js";
import {
  computeGigPayoutShare,
  createGig,
  deleteGig,
  toggleGigAssignee,
  updateGig,
} from "../scripts/state/gigs-store.js";
import {
  deleteGmDraft,
  isPersonaJammed,
  saveGmDraft,
  togglePersonaJam,
  updateJammer,
} from "../scripts/state/gm-tools-store.js";
import {
  appendNotification,
  countUnreadNotifications,
  getNotificationsForPersona,
} from "../scripts/state/notification-store.js";
import {
  executeEbTransferOnGM,
  listNightCityPins,
  validateEbTransfer,
} from "../scripts/state/integrations.js";

const rootDir = path.resolve(import.meta.dirname, "..");

describe("Starter Pack 2077 v2 & 17 WebP Assets", () => {
  it("bundles 6 themes, 6 iconic NPCs, 3 feed photos, 4 stickers, and upgrades v1 cleanly", () => {
    const npcs = buildStarterNpcs("ru");
    assert.equal(npcs.length, 6);
    assert.deepEqual(AGENT_THEMES.map(t=>t.id).sort(), ["arasaka","crimson","kiroshi","militech","mox","nightcity"]);
    assert.equal(AGENT_STICKERS.length, 4);

    const state = buildEmptyWorldState("ru", 1_700_000_000_000);
    assert.equal(state.gigs.length, 2);
    assert.equal(state.gmDrafts.length, 2);
    assert.equal(state.jammer.allJammed, false);

    // Non-destructive upgrade from v1 preserves chats
    const upgraded = upgradeWorldState({ version: 1, chats: [{ id: "custom-chat", messages: [] }], posts: [] }, "ru");
    assert.equal(upgraded.chats[0].id, "custom-chat");
    assert.equal(upgraded.gigs.length, 2);

    const assetsToCheck = [
      WALLPAPER_ASSET.replace(`modules/${MODULE_ID}/`, ""),
      ...AGENT_THEMES.map((t) => t.wallpaper.replace(`modules/${MODULE_ID}/`, "")),
      ...npcs.map((n) => n.avatar.replace(`modules/${MODULE_ID}/`, "")),
      ...AGENT_STICKERS.map((s) => s.src.replace(`modules/${MODULE_ID}/`, "")),
      "assets/posts/post-afterlife.webp",
      "assets/posts/post-ncpd-raid.webp",
      "assets/posts/post-dogtown-market.webp",
    ];
    for (const rel of new Set(assetsToCheck)) {
      const abs = path.join(rootDir, rel);
      assert.ok(fs.existsSync(abs), `Missing asset: ${rel}`);
      assert.ok(fs.statSync(abs).size > 1000, `Empty asset: ${rel}`);
    }
  });
});

describe("Security Sanitization, Humanity Cyberpsychosis & Contacts", () => {
  it("neutralizes XSS, detects cyberpsychosis from Foundry Humanity, and isolates personas", () => {
    assert.equal(escapeHtml('<script>x</script>'), "&lt;script&gt;x&lt;/script&gt;");
    assert.equal(safeMediaUrl("javascript:alert(1)"), "");
    assert.equal(normalizeHandle("  V // Merc! "), "@v_merc");
    assert.deepEqual(extractHashtags("#ДогТаун #Уотсон"), ["#ДогТаун", "#Уотсон"]);
    assert.ok(formatEb(2500).includes("eb"));

    const lowHum = readActorHumanity({ system: { derivedStats: { humanity: { value: 12, max: 50 } } } });
    assert.equal(lowHum.cyberpsychosis, true);
    const healthyHum = readActorHumanity({ system: { derivedStats: { humanity: { value: 42, max: 50 } } } });
    assert.equal(healthyHum.cyberpsychosis, false);

    let state = buildEmptyWorldState("ru");
    const users = [
      { id: "gm1", name: "GM", isGM: true, active: true },
      { id: "u1", name: "Alex", isGM: false, active: true, character: { id: "act-v" } },
    ];
    const actors = [
      {
        id: "act-v",
        name: "V",
        type: "character",
        system: { roleInfo: { activeRole: "Solo" }, wealth: { value: 4200 }, derivedStats: { humanity: { value: 14, max: 50 } } },
        ownership: { u1: 3 },
      },
    ];
    const contacts = buildContactsDirectory(state, actors, users);
    const vContact = contacts.find((c) => c.id === "actor-act-v");
    assert.equal(vContact.humanity.cyberpsychosis, true);
    assert.equal(resolveActivePersona({ user: users[1], contacts, preferredPersonaId: "npc-rogue" }).id, "actor-act-v");
    assert.equal(resolveActivePersona({ user: users[0], contacts, preferredPersonaId: "npc-mrhands" }).id, "npc-mrhands");

    state = upsertCustomContact(state, { id: "npc-del", name: "Деламейн" });
    assert.ok(state.customContacts.some((c) => c.id === "npc-del"));
    state = deleteCustomContact(state, "npc-del");
    assert.ok(!state.customContacts.some((c) => c.id === "npc-del"));
  });
});

describe("Messenger v2: DMs, Groups, Polls, Stickers, Pinning, Burn Timer, Mentions & Read Receipts", () => {
  it("supports all v2 rich messaging features cleanly", () => {
    let state = buildEmptyWorldState("ru", 1000);
    const contacts = buildContactsDirectory(state, [{ id: "v", name: "Ви", type: "character", system: {} }], []);

    const dm = ensureDmChat(state, "actor-v", "npc-viktor", 2000);
    state = dm.worldState;
    const grp = createGroupChat(state, { title: "КОМАНДА", memberIds: ["npc-rogue"], createdBy: "actor-v" }, 3000);
    state = grp.worldState;
    state = updateGroupChat(state, grp.chat.id, { memberIds: ["actor-v", "npc-rogue", "npc-viktor"] });

    // Poll + @mention + burn timer + sticker + Foundry Doc drop
    const pollMsg = appendMessage(
      state,
      grp.chat.id,
      {
        senderId: "npc-rogue",
        text: "Голосуем @ви!",
        poll: { question: "Куда едем?", options: ["Посмертие", "Дог-Таун"] },
        burnSeconds: 60,
        stickerId: "afterlife",
        foundryDoc: { uuid: "Item.abc123", type: "Item", name: "Малориан Армс 3516" },
      },
      5000,
    );
    state = pollMsg.worldState;
    assert.ok(pollMsg.message.poll);
    assert.equal(pollMsg.message.stickerId, "afterlife");
    assert.equal(pollMsg.message.foundryDoc.uuid, "Item.abc123");
    assert.deepEqual(extractMentionedIds(pollMsg.message.text, contacts), ["actor-v"]);

    // Burn timer expiry
    assert.equal(isMessageBurned(pollMsg.message, 5000 + 30_000), false);
    assert.equal(isMessageBurned(pollMsg.message, 5000 + 61_000), true);

    // Vote in poll + pin message + reaction + read receipt + delete
    state = voteInPoll(state, grp.chat.id, pollMsg.message.id, "opt-1", "actor-v");
    state = togglePinMessage(state, grp.chat.id, pollMsg.message.id);
    state = toggleMessageReaction(state, grp.chat.id, pollMsg.message.id, "⚡", "actor-v");
    state = recordReadReceipt(state, grp.chat.id, "actor-v", 6000);

    const updated = state.chats.find((c) => c.id === grp.chat.id);
    assert.equal(updated.pinnedMessageId, pollMsg.message.id);
    assert.deepEqual(updated.messages[0].poll.options[0].votes, ["actor-v"]);
    assert.equal(updated.readBy["actor-v"], 6000);
    assert.equal(countUnreadForChat(updated, "actor-v", { [grp.chat.id]: 6000 }), 0);
    assert.equal(getVisibleChats(state, "outsider").some((c) => c.id === grp.chat.id), false);

    state = deleteMessage(state, grp.chat.id, pollMsg.message.id);
    assert.equal(state.chats.find((c) => c.id === grp.chat.id).messages.length, 0);
  });
});

describe("Fixer Gigs, GM Control Deck (Jammer, Drafts, Rumors) & CitiNet Notifications", () => {
  it("handles gig payouts, Blackwall jamming, GM drafts, random 2077 rumors, and subscribed CitiNet alerts", async () => {
    let state = buildEmptyWorldState("ru", 1000);

    // Fixer Gig creation, crew join & payout math
    const gRes = createGig(
      state,
      { title: "Кража в Арасаке", fixerId: "npc-rogue", rewardEb: 3000, splitReward: true },
      2000,
    );
    state = gRes.worldState;
    state = toggleGigAssignee(state, gRes.gig.id, "actor-v");
    state = toggleGigAssignee(state, gRes.gig.id, "actor-jackie");
    const activeGig = state.gigs.find((g) => g.id === gRes.gig.id);
    assert.equal(activeGig.status, GIG_STATUSES.ACTIVE);
    assert.equal(computeGigPayoutShare(activeGig, 2), 1500);
    assert.equal(computeGigPayoutShare({ rewardEb: 3000, splitReward: false }, 2), 3000);
    state = updateGig(state, gRes.gig.id, { status: GIG_STATUSES.COMPLETED });
    state = deleteGig(state, gRes.gig.id);
    assert.ok(!state.gigs.some((g) => g.id === gRes.gig.id));

    // Blackwall Signal Jammer (global & selective; GM always immune)
    assert.equal(isPersonaJammed(state, "actor-v"), false);
    state = togglePersonaJam(state, "actor-v");
    assert.equal(isPersonaJammed(state, "actor-v"), true);
    assert.equal(isPersonaJammed(state, "actor-jackie"), false);
    assert.equal(isPersonaJammed(state, "actor-v", { isGM: true }), false);
    state = updateJammer(state, { allJammed: true });
    assert.equal(isPersonaJammed(state, "actor-jackie"), true);

    // GM Scripted Drafts + Living Night City Rumors
    const dRes = saveGmDraft(state, { label: "Засада", kind: "breach", text: "БЕГИТЕ" });
    state = dRes.worldState;
    assert.ok(state.gmDrafts.some((d) => d.id === dRes.draft.id));
    state = deleteGmDraft(state, dRes.draft.id);
    assert.ok(!state.gmDrafts.some((d) => d.id === dRes.draft.id));

    const rumorPost = pickRandomCitiNetRumor({ district: "dogtown", lang: "ru", seed: 0.2 });
    assert.equal(rumorPost.authorId, "npc-mrhands");
    const rumorNews = pickRandomNewsRumor({ district: "city-center", lang: "ru", seed: 0.1 });
    assert.equal(rumorNews.channelId, "n54");

    // CitiNet subscriptions & push notification targeting
    const contacts = buildContactsDirectory(
      state,
      [
        { id: "v", name: "V", type: "character", system: { wealth: { value: 1000 } } },
        { id: "judy", name: "Judy", type: "character", system: { wealth: { value: 500 } } },
      ],
      [],
    );
    state = toggleSubscription(state, "actor-v", "npc-mrhands", contacts).worldState;
    assert.equal(isSubscribed(state, "actor-v", "npc-mrhands", contacts), true);
    assert.deepEqual(getSubscribersToNotify(state, "npc-mrhands", contacts), ["actor-v"]);

    const postRes = createPost(state, { authorId: "npc-mrhands", text: "Контракт #ДогТаун" }, 5000);
    state = postRes.worldState;
    state = togglePostLike(state, postRes.post.id, "actor-v");
    state = addPostComment(state, postRes.post.id, { authorId: "actor-v", text: "Иду" }, 5100).worldState;
    assert.ok(getFollowerCount(state, contacts.find((c) => c.id === "npc-mrhands"), contacts) >= 7421);
    assert.equal(filterFeedPosts(state, { personaId: "actor-v", mode: "subscriptions", contacts }).some((p) => p.id === postRes.post.id), true);

    const nRes = appendNotification(state, { type: "citinet-post", title: "CitiNet", body: "Post", actorId: "npc-mrhands", targetIds: ["actor-v"] }, 5200);
    state = nRes.worldState;
    assert.equal(countUnreadNotifications(getNotificationsForPersona(state, "actor-v"), 0), 1);

    const newsRes = createNewsBulletin(state, { priority: NEWS_PRIORITIES.BREAKING, headline: "N54", body: "Alert" }, 6000);
    assert.equal(newsRes.item.priority, NEWS_PRIORITIES.BREAKING);

    // EB transfer + 3D map fallback
    const actorV = { id: "v", system: { wealth: { value: 1000 } }, async deltaLedgerProperty(p, d) { this.system[p].value += d; } };
    const actorJ = { id: "judy", system: { wealth: { value: 200 } }, async deltaLedgerProperty(p, d) { this.system[p].value += d; } };
    assert.equal(validateEbTransfer({ fromContact: { id: "actor-v", eurobucks: 100 }, toContact: { id: "actor-judy" }, amount: 500 }).ok, false);
    const tx = await executeEbTransferOnGM({
      worldState: state,
      fromContact: { id: "actor-v", actorId: "v", name: "V", eurobucks: 1000 },
      toContact: { id: "actor-judy", actorId: "judy", name: "Judy", eurobucks: 200 },
      amount: 350,
      reason: "Хром",
      actorsCollection: new Map([["v", actorV], ["judy", actorJ]]),
    });
    assert.equal(tx.ok, true);
    assert.equal(actorV.system.wealth.value, 650);
    assert.equal(actorJ.system.wealth.value, 550);
    assert.ok(listNightCityPins("ru").length >= 10);
  });
});

describe("HoloSynth Cyberpunk 2077 Ringtone (Incoming & Outgoing)", () => {
  it("plays bundled MP3 via Foundry game.audio.play on both incoming and outgoing calls and stops cleanly", async () => {
    const { default: holoSynth } = await import("../scripts/audio/holo-synth.js");
    const calls = [];
    let stoppedCount = 0;
    const prevGame = globalThis.game;
    globalThis.game = {
      settings: {
        get: (_m, k) => (k === "soundVolume" ? 0.6 : true),
      },
      audio: {
        interface: { name: "interface-ctx" },
        preload: async () => {},
        play: async (src, opts) => {
          calls.push({ src, opts });
          return {
            volume: opts.volume,
            stop() {
              stoppedCount += 1;
            },
          };
        },
      },
    };
    try {
      holoSynth.startRingtone();
      await Promise.resolve();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].src, "modules/cpr-agent-net/assets/audio/holocall-ringtone.mp3");
      assert.equal(calls[0].opts.loop, true);
      assert.equal(calls[0].opts.context.name, "interface-ctx");

      holoSynth.startDialTone();
      await Promise.resolve();
      assert.equal(calls.length, 2);
      assert.equal(calls[1].src, "modules/cpr-agent-net/assets/audio/holocall-ringtone.mp3");
      assert.equal(stoppedCount, 1);

      holoSynth.stopRingtone();
      assert.equal(stoppedCount, 2);
    } finally {
      globalThis.game = prevGame;
    }
  });
});
