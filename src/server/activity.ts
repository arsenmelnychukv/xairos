/**
 * The activity a task push writes: the stored task against the merged one. Used by
 * LocalServer; `activityDiff` in server/pb_hooks/xairos_lib.js is the plain-JS twin
 * (keep in step). test/contract.test.ts runs the same cases on both servers.
 */
import type { ActivityKind, Task } from '../types';

export interface ActivityLine { taskId: string; kind: ActivityKind; to?: string }

/**
 * `ex` is the stored task (undefined for a new row), `t` the task as it will be stored.
 * A new done copy logged by repeating completion (`repeatOf` set) is one `completed`
 * against the original task, not a `created`. Removed rows write nothing.
 */
export function activityDiff(ex: Task | undefined, t: Task): ActivityLine[] {
  if (t.removed) return [];
  if (!ex) {
    if (t.repeatOf && t.done) return [{ taskId: t.repeatOf, kind: 'completed' }];
    return [{ taskId: t.id, kind: 'created' }];
  }
  if (ex.removed) return [];
  const out: ActivityLine[] = [];
  if (!ex.done && t.done) out.push({ taskId: t.id, kind: 'completed' });
  if (ex.done && !t.done) out.push({ taskId: t.id, kind: 'reopened' });
  if ((ex.assignee || '') !== (t.assignee || '')) out.push({ taskId: t.id, kind: 'assigned', to: t.assignee || '' });
  if (ex.listId !== t.listId) out.push({ taskId: t.id, kind: 'moved', to: t.listId });
  if ((ex.due || '') !== (t.due || '')) out.push({ taskId: t.id, kind: 'due', to: t.due || '' });
  return out;
}
