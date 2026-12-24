import { test } from "node:test";
import assert from "node:assert/strict";
import { liveGig, livePhase, beginScene, advanceScene, vote } from "../scripts/state/scene.js";

function gig() {
  return {
    status: "active",
    assignedIds: ["pc1", "pc2"],
    rewardEb: 2000,
    scene: beginScene({
      note: "secret",
      line: "private",
      cover: "javascript:void(0)",
      loud: "A",
      quiet: "B",
      bonus: 500,
      reveal: "spoiler",
    }),
  };
}
const reveal = { step: "reveal", first: "pay", second: "favor", reveal: "turn" };
const resolve = { step: "resolve", index: 0, result: "success", bonus: true };

test("a draft releases no notes, private dialogue or twists", () => {
  const g = gig();
  assert.deepEqual(g.scene, { cover: "", approach: ["A", "B"], bonus: 500, votes: [], log: [] });
  assert.equal(livePhase(g), "approach");
  assert.equal(advanceScene(g, resolve, 1), false);
  assert.equal(advanceScene(g, { step: "archive" }, 1), false);
});
test("votes are limited to the assigned crew and current phase", () => {
  const g = gig();
  assert.equal(vote(g, "stranger", "approach", 1, 1), false);
  assert.equal(vote(g, "pc1", "choice", 1, 1), false);
  assert.equal(vote(g, "pc1", "approach", 1, 2), true);
  assert.equal(vote(g, "pc1", "approach", 0, 3), true);
  assert.equal(g.scene.votes.length, 1);
  assert.equal(vote(g, "pc2", "approach", 1, 4), true);
  assert.equal(advanceScene(g, reveal, 5), true);
  assert.equal(vote(g, "pc1", "approach", 0, 6), false);
  assert.equal(vote(g, "pc2", "choice", 7, 7), false);
  assert.equal(vote(g, "pc1", "choice", 1, 8), true);
  assert.equal(g.scene.votes.length, 3);
});
test("only the chosen paid ending adds a one-time bonus", () => {
  const g = gig();
  advanceScene(g, reveal, 1);
  assert.equal(advanceScene(g, resolve, 2), true);
  assert.equal(livePhase(g), "result");
  assert.equal(advanceScene(g, resolve, 3), false);
  assert.equal(g.rewardEb, 2500);
  assert.equal(g.status, "active");
});
test("favor closes without a transfer, archived gig stays on the board", () => {
  const g = gig(),
    state = { gigs: [g] };
  advanceScene(g, reveal, 1);
  assert.equal(advanceScene(g, { ...resolve, index: 1 }, 2), true);
  assert.equal(livePhase(g), "closed");
  assert.equal(g.scene.noPayout, true);
  assert.equal(g.rewardEb, 2000);
  assert.equal(liveGig(state), g);
  assert.equal(advanceScene(g, { step: "archive" }, 3), true);
  assert.equal(liveGig(state), undefined);
  assert.equal(state.gigs.length, 1);
});
