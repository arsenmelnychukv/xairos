/// <reference path="../pb_data/types.d.ts" />
// Saved searches: a new entity type, private to its owner like habits and focus.
// Rows live in `entities`, so only the type select gains a value.
const OLD = ["lists", "tasks", "habits", "focus"];

migrate((app) => {
  const c = app.findCollectionByNameOrId("entities");
  c.fields.getByName("type").values = OLD.concat(["searches"]);
  app.save(c);
}, (app) => {
  for (const rec of app.findRecordsByFilter("entities", "type = 'searches'", "", 0, 0).filter(Boolean)) app.delete(rec);
  const c = app.findCollectionByNameOrId("entities");
  c.fields.getByName("type").values = OLD;
  app.save(c);
});
