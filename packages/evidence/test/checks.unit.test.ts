import { describe, expect, it } from 'vitest';
import {
  checkSchema,
  repeatChecks,
  runCheck,
  sha256Hex,
  type CheckDefinition,
} from '../src/index.js';
import { agreed, at, completed, content, randomCast, results, ROWS, SCHEMA } from './fixtures.js';

const run = (definition: object, ...artifacts: (string | null)[]) =>
  runCheck(
    checkSchema.parse(definition),
    artifacts.map((a) => (a === null ? null : Buffer.from(a))),
  ).result;
const schema = (s: object) => ({ check: 'json-schema', artifact: 0, schema: s });
const count = (change: object) => ({ check: 'count', artifact: 0, of: 'bytes', ...change });
const number = (change: object) => ({ check: 'number', artifact: 0, pointer: '/n', ...change });

describe('JSON Schema', () => {
  it('accepts and refuses', () => {
    const rows = schema({
      type: 'array',
      minItems: 1,
      items: { $ref: '#/$defs/row' },
      $defs: { row: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } },
    });
    expect(run(rows, '[{"id":1}]')).toBe('pass');
    expect(run(rows, '[{"id":"1"}]')).toBe('fail');
    expect(run(rows, '[]')).toBe('fail');
    expect(run(rows, 'not json')).toBe('fail');
  });

  it('does not find properties that only JavaScript has', () => {
    for (const name of ['toString', 'constructor', '__proto__']) {
      expect(run(schema({ required: [name] }), '{}'), name).toBe('fail');
      expect(run(schema({ required: [name] }), `{"${name}":1}`), name).toBe('pass');
    }
  });

  it.each([
    [{ $dynamicRef: '#x' }],
    [{ items: { $ref: 'https://example.com/other.json' } }],
    [{ $ref: '#/$defs/missing' }],
    [{ $id: 'https://example.com/x' }],
    [{ $schema: 'http://json-schema.org/draft-07/schema#' }],
    [{ properties: { a: { pattern: '(' } } }],
    [{ patternProperties: { '[': {} } }],
  ])('refuses a schema that would not be applied as written: %j', (s) => {
    expect(checkSchema.safeParse(schema(s)).success).toBe(false);
  });

  it('allows properties that are named like keywords', () => {
    const s = { properties: { $id: { type: 'string' }, $ref: { type: 'string' } }, enum: [{}] };
    expect(checkSchema.safeParse(schema(s)).success).toBe(true);
  });

  it('reads an explosive schema without evaluating it', () => {
    const $defs: Record<string, object> = { d40: {} };
    for (let i = 0; i < 40; i++) {
      const next = { $ref: `#/$defs/d${i + 1}` };
      $defs[`d${i}`] = { allOf: [next, next] };
    }
    const started = performance.now();
    expect(checkSchema.safeParse(schema({ $ref: '#/$defs/d0', $defs })).success).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('limits', () => {
  it('counts bytes, lines and items, including the limits themselves', () => {
    expect(run(count({ min: 3, max: 3 }), 'abc')).toBe('pass');
    expect(run(count({ max: 2 }), 'abc')).toBe('fail');
    expect(run(count({ of: 'lines', min: 2, max: 2 }), 'a\nb')).toBe('pass');
    expect(run(count({ of: 'lines', min: 2, max: 2 }), 'a\nb\n')).toBe('pass');
    expect(run(count({ of: 'lines', max: 0 }), '')).toBe('pass');
    expect(run(count({ of: 'items', pointer: '/a~1b/0', min: 2 }), '{"a/b":[[1,2]]}')).toBe('pass');
    expect(run(count({ of: 'items', min: 0 }), '{"length":5}')).toBe('fail');
  });

  it('compares a number in the document', () => {
    expect(run(number({ min: 0.5, max: 1 }), '{"n":0.5}')).toBe('pass');
    expect(run(number({ min: 0.5 }), '{"n":0.4}')).toBe('fail');
    expect(run(number({ min: 0 }), '{"n":"7"}')).toBe('fail');
    expect(run(number({ min: 0 }), '{"n":1e999}')).toBe('fail');
    expect(run(number({ min: 0, pointer: '/length' }), '[1]')).toBe('fail');
    expect(run(number({ min: 0 }), '{}')).toBe('fail');
  });

  it('needs at least one sensible limit', () => {
    expect(checkSchema.safeParse(count({})).success).toBe(false);
    expect(checkSchema.safeParse(count({ min: 2, max: 1 })).success).toBe(false);
    expect(checkSchema.safeParse(number({})).success).toBe(false);
  });
});

it('compares hashes', () => {
  const definition = { check: 'content-hash', artifact: 1, sha256: sha256Hex(Buffer.from('b')) };
  expect(run(definition, 'a', 'b')).toBe('pass');
  expect(run(definition, 'b', 'a')).toBe('fail');
});

it('fails for an artifact that was not delivered, and is inconclusive if it is unavailable', () => {
  expect(run(count({ min: 0, artifact: 1 }), 'a')).toBe('fail');
  expect(run(count({ min: 0 }), null)).toBe('inconclusive');
});

describe('repeating the checks of a record', () => {
  it('confirms what the record says', async () => {
    const bundle = (await completed(randomCast())).toBundle();
    expect(repeatChecks(bundle)).toEqual([
      { criterionId: 'schema', recorded: 'pass', repeated: 'pass', detail: 'Matches the schema' },
      { criterionId: 'rows', recorded: 'pass', repeated: 'pass', detail: '2 items' },
    ]);
  });

  it('exposes a verifier that signed a wrong result', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    const bad = content('[{"id":1}]', 'application/json');
    await record.deliver([bad.commitment], cast.provider, at(1));
    await record.verdict(results(), cast.verifier, at(2));
    record.attach(SCHEMA.content, ROWS.content, bad.content);
    const [, rows] = repeatChecks(record.toBundle());
    expect(rows).toMatchObject({ recorded: 'pass', repeated: 'fail' });
  });

  it('says so when contents are missing', async () => {
    const bundle = (await completed(randomCast())).toBundle();
    bundle.contents = [];
    expect(repeatChecks(bundle).map((c) => c.repeated)).toEqual([null, null]);
  });
});

it('has a type for every check', () => {
  const all: CheckDefinition['check'][] = ['json-schema', 'content-hash', 'count', 'number'];
  expect(checkSchema.options.map((o) => o.shape.check.value).sort()).toEqual(all.sort());
});
