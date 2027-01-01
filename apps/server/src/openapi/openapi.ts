import { RequestMethod, type Type } from '@nestjs/common';
import { MetadataScanner } from '@nestjs/core';
import { z } from 'zod';
import { ACCESS_RULE, type AccessRule } from '../platform/access.js';
import { DOCUMENTATION, type RouteDocumentation } from '../platform/documented.js';
import { Valid } from '../platform/validation.js';

type Json = Record<string, unknown>;
interface Argument {
  data?: string;
  pipes: unknown[];
}
export interface Route {
  method: string;
  path: string;
  name: string;
  status: number;
  access: AccessRule | undefined;
  documentation: RouteDocumentation | undefined;
  body: z.ZodType | undefined;
  query: z.ZodType | undefined;
  params: { name: string; schema: z.ZodType }[];
}

// The names under which NestJS stores what its decorators declare. Tests fail if they change.
const ARGUMENTS = '__routeArguments__';
const STATUS = '__httpCode__';
const VERSION = '__version__';
const [BODY, QUERY, PARAM] = ['3:', '4:', '5:'];

const read = (key: string, target: object, property?: string): unknown =>
  property === undefined
    ? Reflect.getMetadata(key, target)
    : Reflect.getMetadata(key, target, property);

/** `:id\\:cancel` becomes `{id}:cancel`. */
const openApiPart = (part: string) => part.replace(/(?<!\\):(\w+)/g, '{$1}').replaceAll('\\:', ':');

const schemaOf = (argument: Argument): z.ZodType | undefined =>
  argument.pipes.find((p): p is Valid<z.ZodType> => p instanceof Valid)?.schema;

/** Reads the routes from the controllers themselves, so the document cannot drift from the code. */
export function readRoutes(controllers: Type[]): Route[] {
  const scanner = new MetadataScanner();
  return controllers.flatMap((controller) => {
    const prototype = controller.prototype as Record<string, object>;
    return scanner.getAllMethodNames(prototype).flatMap((name): Route[] => {
      const handler = prototype[name];
      const path = handler && read('path', handler);
      if (!handler || typeof path !== 'string') return [];
      const method = RequestMethod[read('method', handler) as RequestMethod];
      const version = read(VERSION, controller);
      const parts = [
        typeof version === 'string' ? `v${version}` : '',
        read('path', controller) as string,
        path,
      ].flatMap((p) => p.split('/').filter(Boolean));
      const all = Object.entries(
        (read(ARGUMENTS, controller, name) ?? {}) as Record<string, Argument>,
      );
      const of = (kind: string) => all.filter(([k]) => k.startsWith(kind)).map(([, a]) => a);
      const [body] = of(BODY);
      const [query] = of(QUERY);
      return [
        {
          method: method.toLowerCase(),
          path: `/${parts.map(openApiPart).join('/')}`,
          name: `${controller.name.replace('Controller', '')}_${name}`,
          status: (read(STATUS, handler) as number | undefined) ?? (method === 'POST' ? 201 : 200),
          access: (read(ACCESS_RULE, handler) ?? read(ACCESS_RULE, controller)) as
            AccessRule | undefined,
          documentation: read(DOCUMENTATION, handler) as RouteDocumentation | undefined,
          body: body && schemaOf(body),
          query: query && schemaOf(query),
          params: of(PARAM).map((a) => ({
            name: a.data ?? '',
            schema: schemaOf(a) ?? z.string(),
          })),
        },
      ];
    });
  });
}

function schema(type: z.ZodType, io: 'input' | 'output'): Json {
  const result: Json = { ...z.toJSONSchema(type, { io }) };
  delete result['$schema'];
  return result;
}

const problem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.int(),
  detail: z.string().optional(),
  errors: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
  requestId: z.string(),
});
const oauthError = z.object({ error: z.string(), error_description: z.string() });

function security(access: AccessRule | undefined): Json[] {
  if (access?.allow === 'public') return [];
  return access?.allow === 'agent' ? [{ agentToken: [], dpopProof: [] }] : [{ apiKey: [] }];
}

function operation(route: Route): Json {
  const { documentation, access } = route;
  if (!documentation) throw new Error(`${route.method} ${route.path} is not documented`);
  const { media } = documentation;
  const content = (type: z.ZodType, mediaType = media?.type ?? 'application/json') => ({
    [mediaType]: { schema: schema(type, 'output') },
  });
  const answer = {
    description: 'Success',
    ...(documentation.response ? { content: content(documentation.response) } : {}),
    ...(documentation.download ? { content: { [documentation.download]: {} } } : {}),
    ...(media?.stream ? { content: content(media.stream, 'text/event-stream') } : {}),
  };
  const query = route.query
    ? Object.entries(
        (schema(route.query, 'input') as { properties?: Record<string, Json> }).properties ?? {},
      )
    : [];
  const input = documentation.form ?? route.body;
  const inputType = documentation.form
    ? 'application/x-www-form-urlencoded'
    : (media?.type ?? 'application/json');
  return {
    operationId: route.name,
    summary: documentation.summary,
    ...(access?.allow === 'developer'
      ? { description: `Needs the permission \`${access.permission}\`.` }
      : {}),
    security: security(access),
    parameters: [
      ...route.params.map((p) => ({
        name: p.name,
        in: 'path',
        required: true,
        schema: schema(p.schema, 'input'),
      })),
      ...query.map(([name, type]) => ({ name, in: 'query', required: false, schema: type })),
      ...(documentation.form
        ? [{ name: 'DPoP', in: 'header', required: true, schema: { type: 'string' } }]
        : []),
    ],
    ...(input
      ? {
          requestBody: {
            required: true,
            content: { [inputType]: { schema: schema(input, 'input') } },
          },
        }
      : {}),
    ...(documentation.upload
      ? { requestBody: { required: true, content: { [documentation.upload]: {} } } }
      : {}),
    responses: {
      [route.status]: answer,
      ...(documentation.alsoStatus
        ? { [documentation.alsoStatus]: { ...answer, description: 'Unavailable' } }
        : {}),
      default: {
        description: 'Error',
        content: documentation.form
          ? {
              ...content(oauthError),
              'application/problem+json': { schema: schema(problem, 'output') },
            }
          : media?.error
            ? content(media.error)
            : { 'application/problem+json': { schema: schema(problem, 'output') } },
      },
    },
  };
}

export function buildOpenApi(routes: Route[], server: string): Json {
  const paths: Record<string, Json> = {};
  for (const route of routes) (paths[route.path] ??= {})[route.method] = operation(route);
  return {
    openapi: '3.1.0',
    info: {
      title: 'BothSigned API',
      version: 'v1',
      description:
        'Pre-release. Anything may change. docs/IDENTITY.md explains how agents sign in.',
      license: { name: 'Apache-2.0', identifier: 'Apache-2.0' },
    },
    servers: [{ url: server }],
    paths,
    components: {
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', description: 'A developer API key (`bsk_...`)' },
        agentToken: {
          type: 'http',
          scheme: 'DPoP',
          description: 'An access token from `/oauth/token`, bound to a key (RFC 9449)',
        },
        dpopProof: {
          type: 'apiKey',
          in: 'header',
          name: 'DPoP',
          description: 'A new signed proof for each request (RFC 9449)',
        },
      },
    },
  };
}
