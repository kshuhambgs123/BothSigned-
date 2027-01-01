import { z } from 'zod';
import type { TaskState } from '../platform/database.js';
import { isPaused, type Task, type TaskEvent } from './task-log.js';
import type { WebhookSecrets } from './webhook-keys.js';

/**
 * A2A 1.0 objects as JSON, after specification/a2a.proto at tag v1.0.1. Translates between them
 * and our own records. As A2A asks, unknown fields are ignored instead of refused.
 */
export const A2A_VERSION = '1.0';
export const A2A_MEDIA_TYPE = 'application/a2a+json';
const MAX_DEPTH = 30;

const name = (max = 200) => z.string().min(1).max(max);
const struct = z.record(z.string(), z.unknown());
const CONTENT = ['text', 'raw', 'url', 'data'] as const;

const part = z
  .object({
    text: z.string().optional(),
    raw: z.union([z.base64(), z.base64url()]).optional(),
    url: z.string().max(2_000).optional(),
    data: z.unknown().optional(),
    metadata: struct.optional(),
    filename: z.string().max(500).optional(),
    mediaType: z.string().max(200).optional(),
  })
  .refine(
    (p) => CONTENT.filter((field) => p[field] !== undefined).length === 1,
    `must contain exactly one of ${CONTENT.join(', ')}`,
  );
const parts = z.array(part).min(1).max(100);

/** Refuses what PostgreSQL cannot store, and nesting deep enough to exhaust a parser. */
function problemIn(value: unknown, depth = 0): string | null {
  if (depth > MAX_DEPTH) return 'is nested too deeply';
  if (typeof value === 'string') {
    return value.isWellFormed() ? null : 'contains invalid characters';
  }
  if (typeof value === 'number') return Number.isFinite(value) ? null : 'has a number too large';
  if (typeof value !== 'object' || value === null) return null;
  for (const [key, child] of Object.entries(value)) {
    const problem = problemIn(key, depth + 1) ?? problemIn(child, depth + 1);
    if (problem) return problem;
  }
  return null;
}
const storable = <T extends z.ZodType>(type: T) =>
  type.superRefine((value, context) => {
    const problem = problemIn(value);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  });

/** What a message that starts a task can say about the signed agreement behind it. */
const agreement = z.strictObject({ record: z.uuid().optional() });
export const recordIn = ({ metadata }: { metadata?: Record<string, unknown> | undefined }) =>
  agreement.parse(metadata?.['bothsigned'] ?? {}).record;

const message = z.object({
  messageId: name(),
  contextId: z.string().max(200).optional(),
  taskId: z.union([z.literal(''), z.uuid()]).optional(),
  parts,
  metadata: struct.optional(),
  extensions: z.array(name(2_000)).max(50).optional(),
  referenceTaskIds: z.array(name()).max(50).optional(),
});
const userMessage = message
  .extend({ role: z.literal('ROLE_USER') })
  .refine((m) => agreement.safeParse(m.metadata?.['bothsigned'] ?? {}).success, {
    path: ['metadata', 'bothsigned'],
    error: 'may contain only "record", the ID of an agreed record',
  });
const agentMessage = message.extend({ role: z.literal('ROLE_AGENT').default('ROLE_AGENT') });
const artifact = z.object({
  artifactId: name(),
  name: z.string().max(500).optional(),
  description: z.string().max(5_000).optional(),
  parts,
  metadata: struct.optional(),
  extensions: z.array(name(2_000)).max(50).optional(),
});
type Artifact = z.output<typeof artifact>;

// These become request headers, so only visible characters are accepted.
const visible = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[\x20-\x7e]*$/, 'must contain only visible ASCII characters');
export const pushConfig = z.object({
  id: z.string().max(200).optional(),
  taskId: z.string().max(200).optional(),
  url: name(2_000),
  token: visible(500).optional(),
  authentication: z
    .object({
      scheme: z.string().regex(/^[A-Za-z0-9._~+-]{1,50}$/, 'must be the name of a scheme'),
      credentials: visible(4_000).optional(),
    })
    .optional(),
});
export type PushConfig = z.output<typeof pushConfig>;

const historyLength = z.int().min(0).max(1_000_000).optional();
export const sendMessage = storable(
  z.object({
    message: userMessage,
    configuration: z
      .object({
        acceptedOutputModes: z.array(name()).max(50).optional(),
        taskPushNotificationConfig: pushConfig.optional(),
        historyLength,
        returnImmediately: z.boolean().optional(),
      })
      .optional(),
    metadata: struct.optional(),
  }),
);
export type SendMessage = z.output<typeof sendMessage>;

const A2A_STATES = [
  'TASK_STATE_SUBMITTED',
  'TASK_STATE_WORKING',
  'TASK_STATE_INPUT_REQUIRED',
  'TASK_STATE_AUTH_REQUIRED',
  'TASK_STATE_COMPLETED',
  'TASK_STATE_FAILED',
  'TASK_STATE_CANCELED',
  'TASK_STATE_REJECTED',
] as const;
type A2aState = (typeof A2A_STATES)[number];
const toA2aState = (state: TaskState) => `TASK_STATE_${state.toUpperCase()}` as A2aState;
export const fromA2aState = (state: A2aState) =>
  state.slice('TASK_STATE_'.length).toLowerCase() as TaskState;

const queryNumber = (min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).optional();
export const taskQuery = z.object({ historyLength: queryNumber(0, 1_000_000) });
export const listQuery = z.object({
  contextId: name().optional(),
  status: z.enum(A2A_STATES).optional(),
  pageSize: queryNumber(1, 100),
  pageToken: z.string().max(200).optional(),
  historyLength: queryNumber(0, 1_000_000),
  statusTimestampAfter: z.iso.datetime().optional(),
  includeArtifacts: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

/** What an agent may report about a task it works on: the same objects the requester receives. */
export const report = storable(
  z
    .object({
      id: name().describe('Your own ID for this report. Sending it again has no effect'),
      lease: z.uuid(),
      statusUpdate: z
        .object({
          status: z.object({
            state: z.enum([
              'TASK_STATE_WORKING',
              'TASK_STATE_INPUT_REQUIRED',
              'TASK_STATE_AUTH_REQUIRED',
              'TASK_STATE_COMPLETED',
              'TASK_STATE_FAILED',
              'TASK_STATE_REJECTED',
            ]),
            message: agentMessage.optional(),
          }),
        })
        .optional(),
      artifactUpdate: z
        .object({
          artifact,
          append: z.boolean().default(false),
          lastChunk: z.boolean().default(false),
        })
        .optional(),
    })
    .refine(
      (r) => (r.statusUpdate === undefined) !== (r.artifactUpdate === undefined),
      'must contain either statusUpdate or artifactUpdate',
    ),
);
export type Report = z.output<typeof report>;

// What we answer. Used for the API description and to check every answer in tests.
const time = z.iso.datetime();
const state = z.enum(A2A_STATES);
const anyMessage = z.strictObject({
  ...message.shape,
  role: z.enum(['ROLE_USER', 'ROLE_AGENT']),
});
const status = z.strictObject({ state, message: anyMessage.optional(), timestamp: time });
const details = z.strictObject({
  bothsigned: z.strictObject({
    attempt: z.int(),
    failure: z.enum(['attempts', 'deadline']).optional(),
    record: z.uuid().optional().describe('The signed record of this task, see docs/EVIDENCE.md'),
  }),
});
export const a2aTask = z.strictObject({
  id: z.uuid(),
  contextId: z.string(),
  status,
  artifacts: z.array(artifact).optional(),
  history: z.array(anyMessage).optional(),
  metadata: details,
});
export const streamResponse = z.union([
  z.strictObject({ task: a2aTask }),
  z.strictObject({
    statusUpdate: z.strictObject({
      taskId: z.uuid(),
      contextId: z.string(),
      status,
      metadata: details,
    }),
  }),
  z.strictObject({
    artifactUpdate: z.strictObject({
      taskId: z.uuid(),
      contextId: z.string(),
      artifact,
      append: z.boolean(),
      lastChunk: z.boolean(),
    }),
  }),
]);
type StreamResponse = z.output<typeof streamResponse>;
export const pushConfigView = z.strictObject({
  id: z.string(),
  taskId: z.uuid(),
  url: z.string(),
  authentication: z.strictObject({ scheme: z.string() }).optional(),
});

type Json = Record<string, unknown>;
const detailsOf = ({ record_id: record }: Task, attempt: number, failure: unknown) => ({
  bothsigned: {
    attempt,
    ...(failure ? { failure: failure as 'attempts' | 'deadline' } : {}),
    ...(record ? { record } : {}),
  },
});
/** Messages are stored as they were sent. Which task they belong to is added here. */
const toMessage = (task: Task, stored: unknown) =>
  ({
    ...(stored as Json),
    taskId: task.id,
    contextId: task.context_id,
  }) as z.output<typeof anyMessage>;

/** Puts the pieces of each artifact together. */
function toArtifacts(events: TaskEvent[]): Artifact[] {
  const found = new Map<string, Artifact>();
  for (const { type, data } of events) {
    if (type !== 'artifact') continue;
    const next = data['artifact'] as Artifact;
    const earlier = data['append'] === true ? found.get(next.artifactId) : undefined;
    found.set(
      next.artifactId,
      earlier ? { ...earlier, parts: [...earlier.parts, ...next.parts] } : next,
    );
  }
  return [...found.values()];
}

export interface View {
  /** The most recent messages to include. All if not given. */
  historyLength?: number | undefined;
  artifacts: boolean;
}
/** `events` may be only the last status event if neither history nor artifacts are wanted. */
export function toTask(task: Task, events: TaskEvent[], view: View): z.output<typeof a2aTask> {
  const current = events.findLast((e) => e.type === 'status')?.data['message'];
  const messages = events.flatMap((e) => e.data['message'] ?? []);
  const wanted = view.historyLength ?? messages.length;
  return {
    id: task.id,
    contextId: task.context_id,
    status: {
      state: toA2aState(task.state),
      ...(current ? { message: toMessage(task, current) } : {}),
      timestamp: task.state_changed_at.toISOString(),
    },
    ...(view.artifacts ? { artifacts: toArtifacts(events) } : {}),
    // `slice(-0)` would return everything.
    ...(wanted > 0 ? { history: messages.slice(-wanted).map((m) => toMessage(task, m)) } : {}),
    metadata: detailsOf(task, task.attempt, task.failure),
  };
}

/** What a stream or webhook says about an event. Null for the requester's own messages. */
export function toUpdate(task: Task, event: TaskEvent): StreamResponse | null {
  const ids = { taskId: task.id, contextId: task.context_id };
  const { data } = event;
  switch (event.type) {
    case 'message':
      return null;
    case 'status':
      return {
        statusUpdate: {
          ...ids,
          status: {
            state: toA2aState(data['state'] as TaskState),
            ...(data['message'] ? { message: toMessage(task, data['message']) } : {}),
            timestamp: event.created_at.toISOString(),
          },
          metadata: detailsOf(task, event.attempt, data['failure']),
        },
      };
    case 'artifact':
      return {
        artifactUpdate: {
          ...ids,
          artifact: data['artifact'] as Artifact,
          append: data['append'] === true,
          lastChunk: data['lastChunk'] === true,
        },
      };
  }
}

/** A stream closes when the task ends, or when it needs the requester (A2A 1.0, section 11.7). */
export const closesStream = (event: TaskEvent): boolean => {
  if (event.type !== 'status') return false;
  const next = event.data['state'] as TaskState;
  return isPaused(next) || ['completed', 'failed', 'canceled', 'rejected'].includes(next);
};

export const secretsOf = ({ token, authentication }: PushConfig): WebhookSecrets => ({
  token,
  authentication,
});
