import { z } from 'zod';

/**
 * The A2A v1.0 Agent Card, after specification/a2a.proto at tag v1.0.1.
 *
 * Cards are written by strangers and read by other organizations' agents, so text is limited in
 * length and may not contain characters that hide its meaning. Nothing here is ever fetched.
 */
const MAX_BYTES = 64 * 1024;
const MAX_DEPTH = 12;

// Control characters, text direction overrides, and "tag" characters that people cannot see but
// language models can read.
const HIDDEN = /(?![\t\n\r])\p{Cc}|[\u202A-\u202E\u2066-\u2069]|[\u{E0000}-\u{E007F}]/u;

const text = (max: number) => z.string().min(1).max(max);
const maybe = (max: number) => z.string().max(max).optional();
const list = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max);
const mediaTypes = list(text(200), 50);

const isHttps = (value: string) => {
  if (!URL.canParse(value)) return false;
  const { protocol, username, password, hostname } = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  return (protocol === 'https:' || (protocol === 'http:' && local)) && !username && !password;
};
const link = z
  .string()
  .max(2_000)
  .refine(isHttps, 'must be an https address without a user name (http only for this machine)');
const optionalLink = z.union([z.literal(''), link]).optional();

function isDefault(value: unknown): boolean {
  if (value === undefined || value === '' || value === false) return true;
  return typeof value === 'object' && value !== null && Object.keys(value).length === 0;
}

/**
 * Leaves out the named fields when they hold their default value. The A2A signing rules (section
 * 8.4.1) require this for fields that are neither REQUIRED nor `optional` in the definition.
 */
function withoutDefaults<T extends z.ZodRawShape>(
  object: z.ZodObject<T>,
  ...names: (keyof T & string)[]
) {
  return object.transform((value) => {
    const result = { ...value } as Record<string, unknown>;
    for (const name of names) if (isDefault(result[name])) Reflect.deleteProperty(result, name);
    return result as typeof value;
  });
}

const exactlyOne = <T extends z.ZodRawShape>(shape: T) =>
  z
    .object(shape)
    .refine(
      (value) => Object.values(value).filter((v) => v !== undefined).length === 1,
      `must contain exactly one of ${Object.keys(shape).join(', ')}`,
    );

const scopes = z.record(z.string().max(200), z.string().max(1_000));
const securityRequirement = withoutDefaults(
  z.object({
    schemes: z
      .record(
        z.string().max(200),
        withoutDefaults(z.object({ list: list(text(200), 100).optional() }), 'list'),
      )
      .optional(),
  }),
  'schemes',
);
const legacyFlow = { refreshUrl: optionalLink, scopes: scopes.optional() };
const securityScheme = exactlyOne({
  apiKeySecurityScheme: withoutDefaults(
    z.object({
      description: maybe(2_000),
      location: z.enum(['query', 'header', 'cookie']),
      name: text(200),
    }),
    'description',
  ).optional(),
  httpAuthSecurityScheme: withoutDefaults(
    z.object({ description: maybe(2_000), scheme: text(100), bearerFormat: maybe(100) }),
    'description',
    'bearerFormat',
  ).optional(),
  oauth2SecurityScheme: withoutDefaults(
    z.object({
      description: maybe(2_000),
      flows: exactlyOne({
        authorizationCode: withoutDefaults(
          z.object({
            authorizationUrl: link,
            tokenUrl: link,
            refreshUrl: optionalLink,
            scopes,
            pkceRequired: z.boolean().optional(),
          }),
          'refreshUrl',
          'pkceRequired',
        ).optional(),
        clientCredentials: withoutDefaults(
          z.object({ tokenUrl: link, refreshUrl: optionalLink, scopes }),
          'refreshUrl',
        ).optional(),
        implicit: withoutDefaults(
          z.object({ authorizationUrl: optionalLink, ...legacyFlow }),
          'authorizationUrl',
          'refreshUrl',
          'scopes',
        ).optional(),
        password: withoutDefaults(
          z.object({ tokenUrl: optionalLink, ...legacyFlow }),
          'tokenUrl',
          'refreshUrl',
          'scopes',
        ).optional(),
        deviceCode: withoutDefaults(
          z.object({
            deviceAuthorizationUrl: link,
            tokenUrl: link,
            refreshUrl: optionalLink,
            scopes,
          }),
          'refreshUrl',
        ).optional(),
      }),
      oauth2MetadataUrl: optionalLink,
    }),
    'description',
    'oauth2MetadataUrl',
  ).optional(),
  openIdConnectSecurityScheme: withoutDefaults(
    z.object({ description: maybe(2_000), openIdConnectUrl: link }),
    'description',
  ).optional(),
  mtlsSecurityScheme: withoutDefaults(
    z.object({ description: maybe(2_000) }),
    'description',
  ).optional(),
});

const skill = withoutDefaults(
  z.object({
    id: text(200),
    name: text(200),
    description: text(5_000),
    tags: list(text(100), 50).min(1),
    examples: list(text(2_000), 20).optional(),
    inputModes: mediaTypes.optional(),
    outputModes: mediaTypes.optional(),
    securityRequirements: list(securityRequirement, 20).optional(),
  }),
  'examples',
  'inputModes',
  'outputModes',
  'securityRequirements',
);

const struct = z.record(z.string(), z.unknown());
const extension = withoutDefaults(
  z.object({
    uri: maybe(2_000),
    description: maybe(2_000),
    required: z.boolean().optional(),
    params: struct.optional(),
  }),
  'uri',
  'description',
  'required',
);

/** Finds text that hides its meaning, and nesting deep enough to exhaust a parser. */
function findProblem(value: unknown, depth = 0): string | null {
  if (depth > MAX_DEPTH) return 'is nested too deeply';
  if (typeof value === 'string') {
    return HIDDEN.test(value) || !value.isWellFormed()
      ? 'contains invisible or invalid characters'
      : null;
  }
  if (typeof value !== 'object' || value === null) return null;
  for (const [key, child] of Object.entries(value)) {
    const problem = findProblem(key, depth + 1) ?? findProblem(child, depth + 1);
    if (problem) return problem;
  }
  return null;
}

export const agentCard = withoutDefaults(
  z
    .object({
      name: text(200),
      description: text(5_000),
      supportedInterfaces: list(
        withoutDefaults(
          z.object({
            url: link,
            protocolBinding: text(200),
            tenant: maybe(200),
            protocolVersion: text(20),
          }),
          'tenant',
        ),
        20,
      ).min(1),
      provider: z.object({ url: link, organization: text(200) }).optional(),
      version: text(100),
      documentationUrl: link.optional(),
      capabilities: withoutDefaults(
        z.object({
          streaming: z.boolean().optional(),
          pushNotifications: z.boolean().optional(),
          extensions: list(extension, 50).optional(),
          extendedAgentCard: z.boolean().optional(),
        }),
        'extensions',
      ),
      securitySchemes: z.record(text(200), securityScheme).optional(),
      securityRequirements: list(securityRequirement, 20).optional(),
      defaultInputModes: mediaTypes.min(1),
      defaultOutputModes: mediaTypes.min(1),
      skills: list(skill, 100).min(1),
      signatures: list(
        z.object({
          protected: text(4_000),
          signature: text(1_000),
          header: struct.optional(),
        }),
        5,
      ).optional(),
      iconUrl: link.optional(),
    })
    .superRefine((card, context) => {
      const fail = (message: string, ...path: string[]) => {
        context.addIssue({ code: 'custom', message, path });
      };
      for (const [field, value] of Object.entries(card)) {
        const problem = findProblem(value);
        if (problem) {
          fail(problem, field);
          return;
        }
      }
      if (Buffer.byteLength(JSON.stringify(card)) > MAX_BYTES)
        fail('The card is larger than 64 KB');
      const ids = card.skills.map((s) => s.id);
      if (new Set(ids).size !== ids.length) fail('two skills have the same id', 'skills');
      const known = new Set(Object.keys(card.securitySchemes ?? {}));
      const used = [card, ...card.skills].flatMap((part) => part.securityRequirements ?? []);
      for (const name of used.flatMap((r) => Object.keys(r.schemes ?? {}))) {
        if (!known.has(name)) fail(`"${name}" is not in securitySchemes`, 'securityRequirements');
      }
    }),
  'securitySchemes',
  'securityRequirements',
  'signatures',
);
export type AgentCard = z.output<typeof agentCard>;

/**
 * Paths of fields that A2A v1.0 does not define. The specification says to ignore them. Reporting
 * them shows a developer when a misspelled field, such as `security`, had no effect.
 */
export function ignoredFields(sent: unknown, kept: unknown, path = ''): string[] {
  if (typeof sent !== 'object' || sent === null || typeof kept !== 'object' || kept === null) {
    return [];
  }
  return Object.entries(sent).flatMap(([key, value]) => {
    const here = path ? `${path}.${key}` : key;
    if (Object.hasOwn(kept, key)) {
      return ignoredFields(value, (kept as Record<string, unknown>)[key], here);
    }
    return isDefault(value) ? [] : [here.slice(0, 200)];
  });
}
