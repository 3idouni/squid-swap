-- Launch applications (LAUNCHPAD.md, applications.mjs). Holds contact details:
-- only the applicant and the launchpad's owner can read a row.
CREATE TABLE applications (
  id TEXT PRIMARY KEY,          -- LaunchFactory.launchId: the wallet and every setting
  creator TEXT NOT NULL,        -- the wallet that signed in to apply
  settings TEXT NOT NULL,       -- JSON, exactly what the owner approves on-chain
  about TEXT NOT NULL,          -- JSON: who, about, links, contact
  created_at INTEGER NOT NULL,
  declined_at INTEGER,          -- the row is deleted 30 days later
  note TEXT                     -- why, shown to the applicant
);
CREATE INDEX applications_creator ON applications (creator);
CREATE INDEX applications_created ON applications (created_at);
