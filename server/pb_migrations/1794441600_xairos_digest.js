/// <reference path="../pb_data/types.d.ts" />
// The daily digest, per account: on/off, the time ("HH:MM") and its IANA zone.
// The route (digestSave) checks them; the patterns also hold for the users record API.
// Not `required`: users who never set a digest keep them empty, and the notifier
// feed (notifierChanges) leaves out rows with an empty time or zone.
// Saving it is rate limited per IP like the other POST routes (1794268800).
const RULE = { label: "POST /api/xairos/account/digest", maxRequests: 30, duration: 60, audience: "" };

migrate((app) => {
  const c = app.findCollectionByNameOrId("users");
  c.fields.add(new BoolField({ name: "digestOn" }));
  c.fields.add(new TextField({ name: "digestTime", max: 5, pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" }));
  c.fields.add(new TextField({ name: "digestTz", max: 64, pattern: "^[A-Za-z0-9_+\\-/]{1,64}$" }));
  app.save(c);
  const s = app.settings();
  s.rateLimits.rules = s.rateLimits.rules.filter((r) => r.label !== RULE.label).concat([RULE]);
  app.save(s);
}, (app) => {
  const c = app.findCollectionByNameOrId("users");
  c.fields.removeByName("digestOn");
  c.fields.removeByName("digestTime");
  c.fields.removeByName("digestTz");
  app.save(c);
  const s = app.settings();
  s.rateLimits.rules = s.rateLimits.rules.filter((r) => r.label !== RULE.label);
  app.save(s);
});
