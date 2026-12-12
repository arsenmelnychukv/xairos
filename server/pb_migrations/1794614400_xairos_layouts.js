/// <reference path="../pb_data/types.d.ts" />
// Side panel layouts: a new entity type, private to its owner like saved searches.
// Rows live in `entities`, so only the type select gains a value.
const OLD = ["lists", "tasks", "habits", "focus", "searches"];

migrate((app) => {
  const c = app.findCollectionByNameOrId("entities");
  c.fields.getByName("type").values = OLD.concat(["layouts"]);
  app.save(c);
}, (app) => {
  for (const rec of app.findRecordsByFilter("entities", "type = 'layouts'", "", 0, 0).filter(Boolean)) app.delete(rec);
  const c = app.findCollectionByNameOrId("entities");
  c.fields.getByName("type").values = OLD;
  app.save(c);
});
