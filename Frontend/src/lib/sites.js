// Sites already in use, most recently used first (batches come newest first).
export function knownSites(batches = [], cameras = []) {
  const sites = [];
  const add = (value) => {
    const id = String(value || "").trim();
    if (id && !sites.includes(id)) sites.push(id);
  };
  [...batches]
    .sort((a, b) => (Date.parse(b.created_at || "") || 0) - (Date.parse(a.created_at || "") || 0))
    .forEach((batch) => add(batch.site_id));
  cameras.forEach((camera) => add(camera.site_id));
  return sites;
}

export const FALLBACK_SITE = "SITE_01";
