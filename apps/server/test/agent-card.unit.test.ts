import { describe, expect, it } from 'vitest';
import { normalDomain } from '../src/identity/domains.service.js';
import { agentCard, ignoredFields } from '../src/registry/agent-card.js';
import { signedBytes } from '../src/registry/card-signature.js';
import { card } from './agent-card.js';

const problems = (value: unknown) =>
  agentCard.safeParse(value).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];
const withSkill = (change: object) => card({ skills: [{ ...card().skills[0], ...change }] });

describe('Agent Card validation', () => {
  it('accepts an ordinary card unchanged', () => {
    expect(agentCard.parse(card())).toEqual(card());
  });

  it.each([
    'name',
    'description',
    'supportedInterfaces',
    'version',
    'capabilities',
    'defaultInputModes',
    'defaultOutputModes',
    'skills',
  ])('requires %s', (field) => {
    expect(problems(card({ [field]: undefined })).join()).toContain(field);
  });

  it.each([
    'http://routes.example/a2a',
    'javascript:alert(1)',
    'https://user:secret@routes.example/',
    'file:///etc/passwd',
    'routes.example',
  ])('refuses the address %s', (url) => {
    const [first] = card().supportedInterfaces;
    expect(problems(card({ supportedInterfaces: [{ ...first, url }] }))).not.toEqual([]);
    expect(problems(card({ documentationUrl: url }))).not.toEqual([]);
    expect(problems(card({ iconUrl: url }))).not.toEqual([]);
  });

  it.each([
    ['a null character', 'a\u0000b'],
    ['reversed text direction', 'safe\u202Eevil'],
    ['invisible tag characters', `hello${String.fromCodePoint(0xe0041)}`],
    ['half of a character', 'a\uD800'],
    ['a terminal escape', '\u001b[31m'],
  ])('refuses %s anywhere in a card', (_name, text) => {
    expect(problems(card({ description: text })).join()).toContain('invisible');
    expect(problems(withSkill({ examples: [text] })).join()).toContain('invisible');
    const extensions = [{ uri: 'https://x.example', params: { deep: [{ [text]: 1 }] } }];
    expect(problems(card({ capabilities: { extensions } })).join()).toContain('invisible');
  });

  it('accepts other languages, emoji and line breaks', () => {
    const description = 'मार्ग योजना 👩‍👩‍👧\nمسار\tルート';
    expect(problems(card({ description }))).toEqual([]);
  });

  it('refuses cards that are too large or nested too deeply', () => {
    let nested: unknown = 1;
    for (let i = 0; i < 20_000; i++) nested = [nested];
    const extensions = [{ uri: 'https://x.example', params: { nested } }];
    expect(problems(card({ capabilities: { extensions } })).join()).toContain('nested too deeply');
    const skills = Array.from({ length: 100 }, (_, i) => ({
      ...card().skills[0],
      id: `s${i}`,
      description: 'x'.repeat(1_000),
    }));
    expect(problems(card({ skills })).join()).toContain('larger than 64 KB');
  });

  it('refuses unclear security settings and repeated skill IDs', () => {
    const securityRequirements = [{ schemes: { other: { list: [] } } }];
    expect(problems(card({ securityRequirements })).join()).toContain('"other" is not in');
    expect(problems(withSkill({ securityRequirements })).join()).toContain('"other" is not in');
    const both = { mtlsSecurityScheme: {}, httpAuthSecurityScheme: { scheme: 'Basic' } };
    expect(problems(card({ securitySchemes: { both } })).join()).toContain('exactly one of');
    expect(problems(card({ securitySchemes: { none: {} } })).join()).toContain('exactly one of');
    expect(problems(card({ skills: [card().skills[0], card().skills[0]] })).join()).toContain(
      'same id',
    );
  });

  it('leaves out unknown fields and says which', () => {
    const sent = card({ security: [{ main: [] }], unknownButEmpty: '' });
    const skill = { ...sent.skills[0], price: 5 };
    const kept = agentCard.parse({ ...sent, skills: [skill] });
    expect(kept).toEqual(card());
    expect(ignoredFields({ ...sent, skills: [skill] }, kept)).toEqual([
      'skills.0.price',
      'security',
    ]);
  });
});

it('removes default values before signing exactly as in the A2A specification', () => {
  // Section 8.4.1: optional fields stay, an empty list that is not required goes.
  const parsed = agentCard.parse(
    card({
      capabilities: { streaming: false, pushNotifications: false, extensions: [] },
      securityRequirements: [{ schemes: { main: { list: [] } } }],
      signatures: [{ protected: 'x', signature: 'y' }],
    }),
  );
  const signed = JSON.parse(signedBytes(parsed).toString()) as Record<string, unknown>;
  expect(signed['capabilities']).toEqual({ streaming: false, pushNotifications: false });
  expect(signed['securityRequirements']).toEqual([{ schemes: { main: {} } }]);
  expect(signed).not.toHaveProperty('signatures');
});

describe('domain names', () => {
  it.each([
    ['Example.COM.', 'example.com'],
    ['bücher.example', 'xn--bcher-kva.example'],
    ['a-b.co.uk', 'a-b.co.uk'],
  ])('reads %s as %s', (input, expected) => {
    expect(normalDomain(input)).toBe(expected);
  });
  it.each([
    'localhost',
    '127.0.0.1',
    '1.2',
    'a..b',
    '-a.com',
    'a b.com',
    'x.com/path',
    '*.x.com',
    '',
  ])('refuses "%s"', (input) => {
    expect(normalDomain(input)).toBeNull();
  });
});
