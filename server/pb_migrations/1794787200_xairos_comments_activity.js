/// <reference path="../pb_data/types.d.ts" />
// Task comments and the activity log: two new entity types, visible to whoever sees the
// task's list (like tasks). Rows live in `entities`, so the type select gains two values.
// A `taskId` column (with an index) lets a task move or purge find its comments and activity.
const OLD = ["lists", "tasks", "habits", "focus", "searches", "layouts"];

migrate((app) => {
  const c = app.findCollectionByNameOrId("entities");
  c.fields.getByName("type").values = OLD.concat(["comments", "activity"]);
  c.fields.add(new TextField({ name: "taskId", max: 64 }));
  c.addIndex("idx_entities_task", false, "taskId", "");
  app.save(c);
}, (app) => {
  for (const rec of app.findRecordsByFilter("entities", "type = 'comments' || type = 'activity'", "", 0, 0).filter(Boolean)) app.delete(rec);
  const c = app.findCollectionByNameOrId("entities");
  c.removeIndex("idx_entities_task");
  c.fields.removeByName("taskId");
  c.fields.getByName("type").values = OLD;
  app.save(c);
});
