// Pairs shown on the review page. Saved decisions are the source of truth for reviewed pairs, so they stay
// listed after the batch is matched again (a new match run brings a fresh list of candidates).

export function pairKey(a, b) {
  return [String(a || ""), String(b || "")].sort().join("\0");
}

// pending: candidates of the active run with no saved decision (also ones whose decision was undone).
// reviewed: one item per saved decision, newest first, with the candidate's photos and score when it still exists.
export function buildReviewItems(candidates = [], decisions = [], details = new Map()) {
  const decided = new Set(decisions.map((d) => pairKey(d.tracklet_a, d.tracklet_b)));
  const byKey = new Map();
  candidates.forEach((c) => {
    const key = pairKey(c.tracklet_a, c.tracklet_b);
    if (!byKey.has(key)) byKey.set(key, c);
  });
  const pending = candidates
    .filter((c) => !decided.has(pairKey(c.tracklet_a, c.tracklet_b)))
    .map((c) => (c.status === "pending" ? c : { ...c, status: "pending" }));
  const reviewed = decisions.map((d) => {
    const candidate = byKey.get(pairKey(d.tracklet_a, d.tracklet_b));
    const trackletA = candidate?.tracklet_a ?? d.tracklet_a;
    const trackletB = candidate?.tracklet_b ?? d.tracklet_b;
    return {
      ...candidate,
      id: candidate ? candidate.id : `decision-${d.id}`,
      tracklet_a: trackletA,
      tracklet_b: trackletB,
      camera_a: candidate?.camera_a || details.get(trackletA)?.cam_id || null,
      camera_b: candidate?.camera_b || details.get(trackletB)?.cam_id || null,
      status: d.decision,
      decided_by: d.decided_by,
      decided_at: d.updated_at,
    };
  });
  return { pending, reviewed };
}

export function itemsForFilter({ pending, reviewed }, filter) {
  if (filter === "pending") return pending;
  if (filter === "reviewed") return reviewed;
  if (filter === "same" || filter === "different") return reviewed.filter((item) => item.status === filter);
  return [...pending, ...reviewed];
}
