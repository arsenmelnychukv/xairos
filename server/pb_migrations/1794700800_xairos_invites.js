/// <reference path="../pb_data/types.d.ts" />
// Invite links (personal-wave-2#03): join a shared list with a role, or take a
// copy of a saved search. Only a SHA-256 of each token is stored; the token is
// shown once when created. Not part of the sync model: read and written only
// through the /api/xairos/invites routes. The routes that take a token are
// rate-limited per IP, since they accept guessable input.
// PocketBase also matches a label that ends in "/" against the bare path, so these
// limits cover GET /invites (pending list) and POST /invites (create) as well; the
// numbers leave room for an owner using the share dialog.
const RULES = [
  // GET /api/xairos/invites/{token}: the public look-up.
  { label: "GET /api/xairos/invites/", maxRequests: 60, duration: 60, audience: "" },
  // POST /api/xairos/invites/{token}/accept.
  { label: "POST /api/xairos/invites/", maxRequests: 30, duration: 60, audience: "" },
];

migrate((app) => {
  app.save(new Collection({
    type: "base", name: "invites",
    listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null,
    fields: [
      { name: "tokenHash", type: "text", required: true, max: 64 },
      { name: "kind", type: "text", required: true, max: 16 },     // list | search (later: folder)
      { name: "targetId", type: "text", required: true, max: 64 },
      { name: "role", type: "text", max: 16 },                      // edit | comment | view; empty for search
      { name: "createdBy", type: "text", required: true, max: 32 },
      { name: "email", type: "text", max: 200 },
      { name: "data", type: "json", maxSize: 20000 },               // search: {name, filter, text} at creation
      { name: "created", type: "number", onlyInt: true },
      { name: "expiresAt", type: "number", onlyInt: true },
      { name: "usedBy", type: "text", max: 32 },
      { name: "usedAt", type: "number", onlyInt: true },
      { name: "revokedAt", type: "number", onlyInt: true },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_invites_hash ON invites (tokenHash)",
      "CREATE INDEX idx_invites_target ON invites (targetId)",
      "CREATE INDEX idx_invites_creator ON invites (createdBy)",
    ],
  }));

  const s = app.settings();
  const ours = RULES.map((r) => r.label);
  s.rateLimits.rules = s.rateLimits.rules.filter((r) => ours.indexOf(r.label) < 0).concat(RULES);
  s.rateLimits.enabled = true;
  app.save(s);
}, (app) => {
  const s = app.settings();
  const ours = RULES.map((r) => r.label);
  s.rateLimits.rules = s.rateLimits.rules.filter((r) => ours.indexOf(r.label) < 0);
  app.save(s);
  try { app.delete(app.findCollectionByNameOrId("invites")); } catch (_) { /* already gone */ }
});
