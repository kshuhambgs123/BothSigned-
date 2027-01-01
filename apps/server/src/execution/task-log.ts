import { canonicalBytes, sha256Hex } from '@bothsigned/evidence';
import { HttpException, HttpStatus } from '@nestjs/common';
import { sql, type RawBuilder, type Selectable } from 'kysely';
import type { Database, TaskState, Tx } from '../platform/database.js';

export type Task = Selectable<Database['execution.task']>;
export type TaskEvent = Selectable<Database['execution.task_event']>;
type Json = Record<string, unknown>;

export const ENDED = ['completed', 'failed', 'canceled', 'rejected'] as const;
export const OPEN = ['submitted', 'working', 'input_required', 'auth_required'] as const;
export const hasEnded = (state: TaskState) => (ENDED as readonly string[]).includes(state);
/** Nothing happens until the requester does something. */
export const isPaused = (state: TaskState) =>
  state === 'input_required' || state === 'auth_required';

/** Five megabytes of messages and results for one task. */
export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_EVENTS = 2_000;

const PROBLEMS = {
  not_found: [HttpStatus.NOT_FOUND, 'Task not found'],
  not_cancelable: [HttpStatus.BAD_REQUEST, 'The task has already ended'],
  unsupported: [HttpStatus.BAD_REQUEST, 'This is not possible'],
  forbidden: [HttpStatus.FORBIDDEN, 'You may not send tasks to this agent'],
  invalid: [HttpStatus.BAD_REQUEST, 'The request is not valid'],
  conflict: [HttpStatus.CONFLICT, 'This ID was already used for something else'],
  lease: [HttpStatus.CONFLICT, 'You no longer hold this task. Stop working on it'],
  full: [HttpStatus.TOO_MANY_REQUESTS, 'Too much work is waiting. Try again later'],
  too_large: [HttpStatus.PAYLOAD_TOO_LARGE, 'The history of this task is full'],
} as const;
export type TaskProblem = keyof typeof PROBLEMS;

export class TaskError extends HttpException {
  constructor(
    readonly problem: TaskProblem,
    message: string = PROBLEMS[problem][1],
  ) {
    super(message, PROBLEMS[problem][0]);
  }
}

/** Something one agent sent to another, with the sender's own ID for it. */
export interface Sent {
  from: string;
  to: string;
  key: string;
  digest: string;
}
export const sent = (from: string, to: string, key: string, content: unknown): Sent => ({
  from,
  to,
  key,
  digest: sha256Hex(canonicalBytes(content)),
});

/** Finds what an earlier, identical request did. The same ID with other content is refused. */
export async function findRepeat(tx: Tx, item: Sent): Promise<{ task_id: string } | undefined> {
  const earlier = await tx
    .selectFrom('execution.task_event')
    .select(['task_id', 'digest'])
    .where('sender_agent_id', '=', item.from)
    .where('recipient_agent_id', '=', item.to)
    .where('key', '=', item.key)
    .executeTakeFirst();
  if (earlier && earlier.digest !== item.digest) throw new TaskError('conflict');
  return earlier;
}

/** Locks a task, so that changes to it take turns. */
export const lockTask = (tx: Tx, id: string): Promise<Task | undefined> =>
  tx.selectFrom('execution.task').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();

export interface NewEvent {
  type: TaskEvent['type'];
  data: Json;
  sent?: Sent;
}
/** New values, which the database may compute. */
type Change = { state?: TaskState } & {
  [Field in 'failure' | 'attempt' | 'available_at' | 'lease' | 'lease_expires_at']?:
    Task[Field] | RawBuilder<NonNullable<Task[Field]>>;
};
/** What ends with an attempt, however it ends. */
const NO_LEASE = { lease: null, lease_expires_at: null };

/**
 * The only way to change a task: adds an event and updates the task together. The caller must hold
 * the lock. Every wait, stream and webhook is woken by a database trigger.
 */
export async function addEvent(
  tx: Tx,
  task: Task,
  event: NewEvent,
  change: Change = {},
): Promise<Task> {
  const data = JSON.stringify(event.data);
  const bytes = task.bytes + Buffer.byteLength(data);
  // Ending a task must always be possible.
  const ends = change.state !== undefined && hasEnded(change.state);
  if (event.sent && !ends && (bytes > MAX_BYTES || task.last_sequence >= MAX_EVENTS)) {
    throw new TaskError('too_large');
  }
  const updated = await tx
    .updateTable('execution.task')
    .set({
      ...change,
      ...(change.state ? { state_changed_at: sql`now()` } : {}),
      last_sequence: task.last_sequence + 1,
      bytes,
    })
    .where('id', '=', task.id)
    .returningAll()
    .executeTakeFirstOrThrow();
  await tx
    .insertInto('execution.task_event')
    .values({
      task_id: task.id,
      sequence: updated.last_sequence,
      type: event.type,
      data,
      attempt: updated.attempt,
      sender_agent_id: event.sent?.from ?? null,
      recipient_agent_id: event.sent?.to ?? null,
      key: event.sent?.key ?? null,
      digest: event.sent?.digest ?? null,
    })
    .execute();
  return updated;
}

/** Moves a task to another state. */
export const setState = (
  tx: Tx,
  task: Task,
  state: TaskState,
  more: { data?: Json; sent?: Sent; change?: Change } = {},
): Promise<Task> =>
  addEvent(
    tx,
    task,
    { type: 'status', data: { state, ...more.data }, ...(more.sent ? { sent: more.sent } : {}) },
    { state, ...(state === 'working' ? {} : NO_LEASE), ...more.change },
  );

/** Seconds before the next attempt: 5, 10, 20 and so on up to 5 minutes, varied by a quarter. */
export const retryDelay = (attempt: number, random = Math.random()): number =>
  Math.min(5 * 2 ** (attempt - 1), 300) * (0.75 + random / 2);

/** An attempt ended without a result. The task waits for the next one, or fails after the last. */
export function attemptFailed(tx: Tx, task: Task): Promise<Task> {
  if (task.attempt >= task.max_attempts) {
    return setState(tx, task, 'failed', {
      data: { failure: 'attempts' },
      change: { failure: 'attempts' },
    });
  }
  return setState(tx, task, 'submitted', {
    change: { available_at: after(retryDelay(task.attempt)) },
  });
}

/** A time by the database's clock, which all processes share. */
export const after = (seconds: number) =>
  sql<Date>`now() + ${seconds}::double precision * interval '1 second'`;
