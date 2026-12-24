import test from "node:test";
import assert from "node:assert/strict";
import { applyCiti, socialProfile, profileGallery, storyLife, pinsFirst } from "../scripts/state/citinet.js";
import { createPost, filterFeedPosts } from "../scripts/state/social-store.js";

const a = {
  id: "actor-1",
  source: "foundry-actor",
  name: "Эхо",
  handle: "@echo",
  statusText: "Owner",
  faction: "Owner",
};
const b = { id: "npc-2", name: "Лис", handle: "@fox" };
const run = (state, data, actor = a, now = 100, canPost = true) =>
  applyCiti(state, actor, data, [a, b], { now, canPost });
const item = "modules/cpr-agent-net/assets/avatars/npc-regina.webp";

test("CitiNet starts on a legacy world without disclosing the Foundry account", () => {
  const state = { posts: [] };
  const page = socialProfile(state, a);
  assert.equal(page.faction, "");
  assert.equal(page.statusText, "");
  assert.deepEqual(page.stories, []);
  assert.equal(state.citiPages, undefined);
  assert.equal(
    run(state, { op: "profile", id: b.id, name: "Кит", handle: "@Fox", district: "watson" }).reason,
    "taken",
  );
  assert.equal(
    run(state, { op: "profile", name: "Кит", handle: "@new", cover: "bad://file" }).reason,
    "media",
  );
  assert.ok(
    run(state, {
      op: "profile",
      id: b.id,
      name: "Кит",
      handle: "@Север",
      verified: true,
      cover: item,
      district: "watson",
      accent: "rose",
      statusText: "В сети",
      bio: "Bio",
      faction: "Crew",
    }).ok,
  );
  const c = socialProfile(state, a);
  assert.equal(c.handle, "@север");
  assert.equal(c.verified, undefined);
  assert.equal(c.accent, "rose");
  assert.equal(c.faction, "Crew");
  assert.equal(c.statusText, "В сети");
  assert.equal(a.name, "Эхо");
  assert.equal(socialProfile(state, b).name, "Лис");
  assert.equal(run(state, { op: "profile", name: "Лис", handle: "@СЕВЕР" }, b).reason, "taken");
});

test("Stories use the GM clock and disappear exactly at expiry", () => {
  const s = {};
  assert.equal(run(s, { op: "story", text: "   " }).reason, "empty");
  assert.ok(run(s, { op: "story", text: "hello", expiresAt: Infinity, ownerId: b.id }).ok);
  assert.ok(run(s, { op: "story", image: item }, a, 101).ok);
  assert.equal(socialProfile(s, a, 99 + storyLife).stories.length, 2);
  assert.equal(socialProfile(s, a, 100 + storyLife).stories.length, 1);
  assert.equal(socialProfile(s, a, 101 + storyLife).stories.length, 0);
  assert.equal(socialProfile(s, b, 100).stories.length, 0);
  assert.ok(run(s, { op: "photo", image: item }, b, 105 + storyLife).ok);
  assert.equal(s.citiPages.find((p) => p.id === a.id).stories.length, 0);
});

test("Photos combine old post attachments and separate uploads without granting cross-owner deletes", () => {
  const s = {
    posts: [
      { id: "old", image: item, authorId: a.id, timestamp: 1 },
      { id: "foreign", image: item, authorId: b.id, timestamp: 3 },
    ],
  };
  assert.ok(run(s, { op: "photo", image: item, text: "album" }).ok);
  assert.ok(run(s, { op: "story", image: item }).ok);
  const c = socialProfile(s, a, 101);
  const gallery = profileGallery(c, s.posts);
  assert.equal(gallery.length, 2);
  assert.equal(gallery[1].post, true);
  for (const [op, id] of [
    ["remove-photo", gallery[0].id],
    ["remove-story", c.stories[0].id],
  ]) {
    assert.equal(run(s, { op, id }, b).ok, false);
    assert.ok(run(s, { op, id }).ok);
  }
  assert.equal(run(s, { op: "remove-photo", id: "old" }).ok, false);
  assert.equal(s.posts.length, 2);
});

test("Pins stay on the author's page and edits preserve comments, location and likes", () => {
  const old = {
    id: "old",
    text: "old",
    authorId: a.id,
    comments: [{ text: "ok" }],
    likes: [b.id],
    timestamp: 1,
    mapPin: { id: "bar" },
  };
  const s = { posts: [{ id: "new", text: "recent", authorId: a.id, timestamp: 50 }, old] };
  for (const op of ["pin", "edit"])
    assert.equal(run(s, { op, id: "old", text: "no" }, b).reason, "permission");
  assert.ok(run(s, { op: "pin", id: "old" }).ok);
  assert.equal(filterFeedPosts(s, { personaId: a.id })[0].id, "new");
  assert.equal(filterFeedPosts(s, { personaId: a.id }).sort(pinsFirst)[0].id, "old");
  assert.ok(run(s, { op: "edit", id: "old", text: "new #Догтаун" }).ok);
  assert.deepEqual(old.hashtags, ["#Догтаун"]);
  assert.deepEqual(old.comments, [{ text: "ok" }]);
  assert.deepEqual(old.likes, [b.id]);
  assert.equal(old.mapPin.id, "bar");
  const next = createPost(
    { ...s, posts: [...Array(180).fill(s.posts[0]), old] },
    { text: "Next", authorId: a.id },
    200,
  );
  assert.ok(next.worldState.posts.includes(old));
  assert.ok(run(s, { op: "pin", id: "old" }).ok);
  assert.equal(old.pinnedAt, undefined);
});

test("GM posting restrictions cover all publication types", () => {
  const s = { posts: [{ id: "p", authorId: a.id, text: "before" }] };
  for (const op of ["story", "photo", "edit"]) {
    assert.equal(run(s, { op, id: "p", text: "after", image: item }, a, 20, false).reason, "permission");
  }
  assert.equal(s.posts[0].text, "before");
  assert.equal(s.citiPages, undefined);
});
