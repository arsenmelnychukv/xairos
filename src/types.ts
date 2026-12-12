/** Shared domain types. Dates are local `YYYY-MM-DD` strings, times `HH:MM` (floating). */
import type { Filter } from './lib/filter';

export type Ymd = string;
export type Priority = 0 | 1 | 3 | 5;
/** A list member's role. `comment` reads like `view` and may also add comments on tasks. */
export type Role = 'edit' | 'comment' | 'view';

export interface RepeatRule {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval?: number;
  /** Weekdays 0 (Sun) to 6 (Sat), for weekly rules. */
  byDay?: number[];
  /** Day of month to keep when months are shorter, so 31 is the last day. */
  dom?: number;
  /** Monthly: the 1st to 4th, or last (-1), of the weekday in `byDay[0]` ("2nd Tue"). */
  nth?: 1 | 2 | 3 | 4 | -1;
  /** Monthly: the last Mon–Fri of the month. */
  lastWorkday?: boolean;
  from?: 'due' | 'completion';
  until?: Ymd | null;
  count?: number | null;
  /** Occurrences completed so far. */
  done?: number;
}

export interface ChecklistItem { id: string; title: string; done: boolean }

/** Every synced entity carries these. */
export interface Entity {
  id: string;
  /** Last change of the entity (max of fm). */
  mtime?: number;
  /** Per-field change times: field path -> ms. See src/sync/fields.ts. */
  fm?: Record<string, number>;
  seq?: number;
  removed?: boolean;
}

export interface Task extends Entity {
  title: string;
  desc: string;
  listId: string;
  prevListId?: string | null;
  due: Ymd | null;
  /** First day of the task's span on the timeline, on or before `due`. Display only. */
  start?: Ymd | null;
  time: string | null;
  priority: number;
  tags: string[];
  items: ChecklistItem[];
  done: boolean;
  doneAt: number | null;
  deleted: boolean;
  created: number;
  order: number;
  repeat: RepeatRule | null;
  repeatOf?: string;
  /** Minutes before the due time. */
  reminders: number[];
  /** Length in minutes when shown on the calendar's hour grid (time block). Unset: 30. */
  dur?: number | null;
  /**
   * Pinned IANA zone ("Europe/Berlin"): `due`/`time` are wall time there and
   * convert for other zones. Unset (floating): the same wall time everywhere.
   * See src/lib/tz.ts.
   */
  tz?: string | null;
  snooze: number | null;
  assignee: string | null;
  createdBy: string;
  /** Kanban column id in its list's `columns`. Unset or unknown: the first column. */
  col?: string | null;
}

export interface List extends Entity {
  name: string;
  color: string;
  ownerId: string;
  members: Record<string, Role>;
  inbox?: boolean;
  order: number;
  created?: number;
  /** The list's own kanban columns, in order. Unset: the default columns. */
  columns?: KanbanColumn[] | null;
}

export interface KanbanColumn { id: string; name: string }

export interface Habit extends Entity {
  name: string;
  color: string;
  /**
   * Check-ins per day. `true` (old data, or goal 1) means done; a number is
   * how many times that day (e.g. glasses of water). Merged per day.
   */
  checks: Record<Ymd, true | number>;
  /** Times per day that count as done. Unset: 1. */
  goal?: number | null;
  /** What `goal` counts, e.g. "glasses". */
  unit?: string | null;
  /** "3 times a week": days needed per week. Unset: every day. */
  perWeek?: number | null;
  /**
   * How a weekly habit's streak counts. 'weeks' (unset): one per week that met
   * the target. 'days': every done day, as long as its week met (or can still
   * meet) the target. Ignored for every-day habits.
   */
  streakIn?: 'weeks' | 'days' | null;
  /** Daily reminder "HH:MM" (floating), sent while the habit is not done yet. */
  remind?: string | null;
  order: number;
  created: number;
  ownerId?: string;
}

export interface FocusRecord extends Entity {
  start: number;
  mins: number;
  /** What the session was for (the task title when linked). */
  task: string;
  /** The linked task, when the session was started on one. */
  taskId?: string | null;
  ownerId?: string;
}

/** A Search (filter plus text) saved under a name. Private to its owner. */
export interface SavedSearch extends Entity {
  name: string;
  filter: Filter;
  /** The search text left after the filter tokens. */
  text: string;
  order: number;
  ownerId?: string;
}

/** A folder in the side panel: a name and its list ids, in order. One level only. */
export interface Folder { id: string; name: string; lists: string[] }
/** A top-level side panel item: a list (by id) or a folder (an item with `lists`). */
export type LayoutItem = { id: string } | Folder;

/**
 * A user's side panel order and folders. One record per user, id
 * `layout-<userId>`, private. `items` is one field on purpose: a merge takes
 * the newest whole array, so a list is never in two folders.
 */
export interface Layout extends Entity {
  items: LayoutItem[];
  ownerId?: string;
}

/**
 * A comment on a task in a shared list. Visible to everyone who sees `listId`. The server
 * sets `authorId` and `listId` (from the task), and keeps `taskId`, `authorId` and `created`
 * from the first push. Only the author changes `text`; the author or the list owner deletes, and only
 * the list owner restores a comment someone else deleted.
 */
export interface TaskComment extends Entity {
  taskId: string;
  listId: string;
  authorId: string;
  /** Plain text, at most COMMENT_MAX characters. */
  text: string;
  created: number;
  /** When the text was last edited. Unset: never. */
  edited?: number;
  /** Who deleted it (server-set). A comment the list owner deleted comes back only by the owner. */
  removedBy?: string;
}
export const COMMENT_MAX = 2000;

export type ActivityKind = 'created' | 'completed' | 'reopened' | 'assigned' | 'moved' | 'due';
/**
 * One line of a task's activity log ("Bob completed this"). Written only by the servers,
 * when a task push changes the task in a list with at least one member; never pushed.
 */
export interface Activity extends Entity {
  taskId: string;
  listId: string;
  actorId: string;
  kind: ActivityKind;
  at: number;
  /** assigned: the new assignee id; moved: the new list id; due: the new date. Empty when cleared. */
  to?: string;
}

export interface User { id: string; name: string; email: string }
export interface Session { token: string; user: User }

export const TYPES = ['lists', 'tasks', 'habits', 'focus', 'searches', 'layouts', 'comments', 'activity'] as const;
export type EntityType = (typeof TYPES)[number];
export interface EntityMap { lists: List; tasks: Task; habits: Habit; focus: FocusRecord; searches: SavedSearch; layouts: Layout; comments: TaskComment; activity: Activity }
/** Types a client pushes. `activity` is written by the servers only. */
export const PUSH_TYPES = TYPES.filter((t): t is Exclude<EntityType, 'activity'> => t !== 'activity');
export type PushType = (typeof PUSH_TYPES)[number];

/** Dirty entities pushed to the server. */
export type Changes = { [K in PushType]: EntityMap[K][] };

export interface PullResult extends Changes {
  activity: Activity[];
  checkpoint: number;
  users: User[];
  /** List ids this user lost access to. */
  revoked: string[];
}

export type SyncError = 'NO_PERMISSION' | 'STALE';
export interface PushResult { checkpoint: number; id2error: Record<string, SyncError> }

/** The client's local database for one account. */
export interface ClientDb {
  lists: Record<string, List>;
  tasks: Record<string, Task>;
  habits: Record<string, Habit>;
  focus: Record<string, FocusRecord>;
  searches: Record<string, SavedSearch>;
  layouts: Record<string, Layout>;
  comments: Record<string, TaskComment>;
  activity: Record<string, Activity>;
  users: Record<string, User>;
  checkpoint: number;
  /** id -> mtime at the moment it was marked dirty. */
  dirty: { [K in EntityType]: Record<string, number> };
}
