import { test } from "node:test";
import assert from "node:assert/strict";
import {
  actorToContact,
  portraitPath,
} from "../scripts/state/contacts-store.js";
import {
  startHoloCall,
  respondHoloCall,
} from "../scripts/state/socket-sync.js";
import { renderPhotoControls } from "../scripts/ui/agent-profile.js";

function fixture() {
  const flags = {};
  const actor = {
    id: "runner",
    type: "character",
    name: "Echo",
    isOwner: true,
    img: "actors/original.webp",
    getFlag(scope, key) {
      assert.equal(scope, "cpr-agent-net");
      return flags[key];
    },
  };
  return { actor, flags };
}

test("CitiNet and calls follow the sheet until separate images are selected", () => {
  const { actor, flags } = fixture();
  assert.equal(actorToContact(actor).avatar, actor.img);
  flags.profileImage = "actors/profile.webp";
  assert.equal(actorToContact(actor).callAvatar, flags.profileImage);
  flags.callImage = "actors/call.webp";
  assert.equal(actorToContact(actor).callAvatar, flags.callImage);
  assert.equal(actorToContact(actor).avatar, flags.profileImage);
  delete flags.profileImage;
  assert.equal(actorToContact(actor).avatar, actor.img);
  assert.equal(actorToContact(actor).callAvatar, flags.callImage);
  assert.equal(actor.img, "actors/original.webp");
});

test("photo editor accepts local Cyrillic paths and excludes inline file contents", () => {
  assert.equal(
    portraitPath("worlds/gang/Эхо.webp"),
    "worlds/gang/" + encodeURIComponent("Эхо") + ".webp",
  );
  assert.equal(portraitPath("data:image/png;base64,abc"), "");
  assert.equal(portraitPath(""), "");
  assert.equal(portraitPath("blob:photo"), "");
});

test("controls only render for owned world actors", (t) => {
  const { actor } = fixture();
  const previous = globalThis.game;
  t.after(() => {
    globalThis.game = previous;
  });
  globalThis.game = {
    actors: { get: () => actor },
    i18n: { localize: (k) => k },
  };
  assert.match(renderPhotoControls(actor), /data-ag-edit="call"/);
  actor.isOwner = false;
  assert.equal(renderPhotoControls(actor), "");
  actor.isOwner = true;
  actor.isToken = true;
  assert.equal(renderPhotoControls(actor), "");
});

test("call notifications use the selected photos in both directions", (t) => {
  const { actor, flags } = fixture();
  flags.callImage = "actors/call.webp";
  const previous = globalThis.game;
  t.after(() => {
    globalThis.game = previous;
  });
  const events = [];
  globalThis.game = {
    user: { id: "gm", isGM: true },
    actors: { contents: [actor] },
    socket: { emit: (_, data) => events.push(data) },
  };
  const caller = {
    id: "actor-two",
    name: "B",
    avatar: "actors/second.webp",
    callAvatar: "actors/second-call.webp",
  };
  const call = startHoloCall({ caller, targetPersonaId: "actor-runner" });
  assert.equal(call.caller.avatar, caller.callAvatar);
  assert.equal(call.target.avatar, flags.callImage);
  respondHoloCall(call.callId, "accept", actorToContact(actor));
  assert.equal(events.at(-1).responder.avatar, flags.callImage);
  assert.equal(
    startHoloCall({
      caller: { ...caller, callAvatar: undefined },
      targetAll: true,
    }).caller.avatar,
    caller.avatar,
  );
});
