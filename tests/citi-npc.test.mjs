import test from "node:test";
import assert from "node:assert/strict";
import { socialContext, writerBar } from "../scripts/ui/views/citi-page.js";
import { renderCitiNetView, renderProfileView } from "../scripts/ui/views/citinet-view.js";
import { citiDialog } from "../scripts/ui/views/citi-dialog.js";
import { applyCiti, commentKey, socialProfile } from "../scripts/state/citinet.js";

const rows = [
  { id: "npc-1", kind: "npc", name: "Рэй", handle: "@ray", avatar: "icons/ray.webp" },
  { id: "npc-2", kind: "npc", name: "Фокс", handle: "@fox" },
  { id: "pc", kind: "player", name: "Эхо", handle: "@echo", ownerUserId: "user-1" },
];
function context(isGM = true) {
  return {
    isGM,
    lang: "ru",
    t: (key, value) => value,
    activePersona: rows[isGM ? 0 : 2],
    citiWriterId: "npc-2",
    contacts: rows,
    contactsById: new Map(rows.map((c) => [c.id, c])),
    worldState: {
      posts: [
        { id: "one", authorId: "pc", text: "Player post", timestamp: 100, likes: ["npc-2"] },
        { id: "two", authorId: "npc-1", text: "NPC post", timestamp: 200 },
      ],
    },
  };
}

test("CitiNet writer is local to the GM view and cannot target a player", () => {
  const raw = context();
  const view = socialContext(raw);
  assert.equal(view.activePersona.id, "npc-2");
  assert.equal(raw.activePersona.id, "npc-1");
  assert.equal(view.agentPersona.id, "npc-1");
  assert.match(writerBar(view), /Фокс/);
  assert.equal(socialContext({ ...raw, citiWriterId: "pc" }).activePersona.id, "npc-1");
  const pc = socialContext(context(false));
  assert.equal(pc.activePersona.id, "pc");
  assert.equal(writerBar(pc), "");
  assert.doesNotMatch(renderCitiNetView(context(false)), /data-cn="voices"|data-feed-tab="players"/);
});

test("A player can start an NPC chat from the feed, comments, stories or profile", () => {
  const raw = context(false);
  raw.worldState.posts[0].comments = [{ id: "c", authorId: "npc-2", text: "Hello" }];
  raw.expandedCommentsPostId = "one";
  raw.worldState.citiPages = [
    { id: "npc-2", stories: [{ id: "s", text: "Night", expiresAt: Date.now() + 60000 }] },
  ];
  const feed = renderCitiNetView(raw);
  assert.match(feed, /data-cn="private" data-id="npc-1" data-from="pc"/);
  assert.match(feed, /data-cn="private" data-id="npc-2" data-from="pc"/);
  assert.doesNotMatch(feed, /data-cn="private" data-id="pc"/);
  const profile = renderProfileView({ ...raw, profileId: "npc-2" });
  assert.match(profile, /data-cn="private" data-id="npc-2" data-from="pc"/);
  assert.doesNotMatch(profile, /data-start-dm="npc-2"/);
  const story = citiDialog({ ...raw, modal: { op: "watch", owner: "npc-2", id: "s" } });
  assert.match(story.body, /data-cn="private" data-id="npc-2" data-from="pc"/);
});

test("GM players view keeps comment drafts separate by page and post", () => {
  const raw = {
    ...context(),
    feedTab: "players",
    expandedCommentsPostId: "one",
    citiComments: new Map([
      [commentKey("npc-2", "one"), "draft Fox"],
      [commentKey("npc-1", "one"), "draft Ray"],
    ]),
  };
  const html = renderCitiNetView(raw);
  assert.match(html, /Player post/);
  assert.match(html, /draft Fox/);
  assert.match(html, /aria-pressed="true"/);
  assert.doesNotMatch(html, /NPC post|draft Ray/);
  const switched = renderCitiNetView({ ...raw, citiWriterId: "npc-1" });
  assert.match(switched, /draft Ray/);
  assert.doesNotMatch(switched, /draft Fox/);
  assert.match(switched, /aria-pressed="false"/);
});

test("NPC social image is independent from contacts and can be reset", () => {
  const state = {};
  const change = (socialAvatar) =>
    applyCiti(state, rows[0], { op: "profile", name: "Zero", handle: "@zero", socialAvatar }, rows, {
      canPost: true,
    });
  assert.equal(change("icons/zero.webp").ok, true);
  assert.equal(socialProfile(state, rows[0]).avatar, "icons/zero.webp");
  assert.equal(rows[0].avatar, "icons/ray.webp");
  assert.equal(change("bad://file").ok, false);
  assert.equal(change("").ok, true);
  assert.equal(socialProfile(state, rows[0]).avatar, "icons/ray.webp");
});
