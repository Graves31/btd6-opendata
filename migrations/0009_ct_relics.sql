-- Per-CT summary of an archived CT's map, for GET /api/ct/relics (src/worker/ct.ts). A frozen tiles document
-- never changes, so its relics, banner count and tiles per game type are worked out once (json_each over
-- ~160 tiles) and kept here. Before this table every relics request re-parsed every archived map, which
-- spent the free plan's 5M rows read/day once traffic grew.
CREATE TABLE IF NOT EXISTS ct_relics (
  ct_id   TEXT    PRIMARY KEY,
  relics  TEXT    NOT NULL,              -- JSON array of relic names (tile type minus "Relic - "), tile order
  banners INTEGER NOT NULL,
  games   TEXT    NOT NULL               -- JSON object: gameType → tiles (TeamStart left out)
) WITHOUT ROWID;
