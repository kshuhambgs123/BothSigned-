import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { verifyBundle, type TrustedKey, type VerificationReport } from '@bothsigned/evidence';
import { buildDemo } from './demo.js';

export const EXIT = { ok: 0, invalid: 1, usage: 2, untrusted: 3 } as const;

const USAGE = `Usage:
  bothsigned-verify check <bundle.json> [--trust keys.json] [--head hash] [--json]
  bothsigned-verify demo <folder>

Exit codes: 0 record is intact and its keys are trusted (the work itself may still have failed),
            1 record is damaged or forged, 2 wrong usage, 3 intact but keys are not trusted.`;

type Print = (line: string) => void;

export async function run(argv: string[], print: Print, printError: Print): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        trust: { type: 'string' },
        head: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
    });
    const [command, target, ...extra] = positionals;
    if (!target || extra.length > 0) throw new Error('Missing or unexpected argument');
    if (command === 'demo') {
      await writeDemo(target, print);
      return EXIT.ok;
    }
    if (command !== 'check') throw new Error(`Unknown command: ${command ?? ''}`);

    const report = verifyBundle(await readJson(target), {
      trustedKeys: values.trust ? readTrust(await readJson(values.trust)) : [],
      ...(values.head === undefined ? {} : { expectedHead: values.head }),
    });
    print(values.json ? JSON.stringify(report, null, 2) : format(report));
    if (!report.integrity.ok || !report.authenticity.ok) return EXIT.invalid;
    return report.keyTrust.status === 'trusted' ? EXIT.ok : EXIT.untrusted;
  } catch (error) {
    printError(error instanceof Error ? error.message : 'Unexpected error');
    printError(USAGE);
    return EXIT.usage;
  }
}

async function readJson(path: string): Promise<unknown> {
  const content = await readFile(path, 'utf8');
  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
}

function readTrust(value: unknown): TrustedKey[] {
  const isKey = (k: unknown): k is TrustedKey =>
    typeof k === 'object' &&
    k !== null &&
    'organization' in k &&
    typeof k.organization === 'string' &&
    'keyId' in k &&
    typeof k.keyId === 'string';
  if (!Array.isArray(value) || !value.every(isKey)) {
    throw new Error('The trust file must be a list of { "organization", "keyId" }');
  }
  return value;
}

/** Removes control characters, since names in a bundle come from strangers. */
const safe = (text: string) => text.replace(/\p{C}/gu, '?');

function format(r: VerificationReport): string {
  const c = r.correctness;
  const trust =
    r.keyTrust.status === 'trusted'
      ? 'yes'
      : `NO, unconfirmed: ${r.keyTrust.untrustedParties.join(', ') || 'all'}`;
  const work =
    'verifier' in c
      ? `${c.status.toUpperCase()}, checked by ${c.verifier}` +
        `${c.independent ? '' : ' (NOT independent)'}${c.usesModel ? ' (uses AI judgment)' : ''}`
      : c.status === 'not-checked'
        ? 'not checked by anyone'
        : 'unknown, because the record failed its own checks';
  const head = {
    'matches-expected-head': 'yes',
    mismatch: 'NO, not the expected last record',
    'not-checked': 'not checked (pass --head)',
  }[r.completeness];
  const rows: [string, string][] = [
    ['Unchanged', r.integrity.ok ? 'yes' : 'NO'],
    ['Nothing cut off', head],
    ['Signatures valid', r.authenticity.ok ? 'yes' : 'NO'],
    ['Signers confirmed', trust],
    ['Agreement', r.agreement],
    ['Permissions', 'not evaluated in this version'],
    ['Work passed checks', work],
    ['Requester decision', r.outcome],
  ];
  return [
    `Task ${r.taskId ?? 'unknown'}`,
    ...rows.map(([name, value]) => `  ${name.padEnd(20)}${value}`),
    ...[...r.integrity.problems, ...r.authenticity.problems].map((p) => `  ! ${p}`),
  ]
    .map(safe)
    .join('\n');
}

async function writeDemo(folder: string, print: Print): Promise<void> {
  const demo = await buildDemo(new Date());
  await mkdir(folder, { recursive: true });
  for (const [name, content] of Object.entries(demo.files)) {
    // `wx` refuses to replace a file that already exists.
    await writeFile(join(folder, name), `${JSON.stringify(content, null, 2)}\n`, { flag: 'wx' });
  }
  print(`Created ${Object.keys(demo.files).join(', ')} in ${folder}`);
}
