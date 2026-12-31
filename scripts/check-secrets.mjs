// A small safety net for common secret formats. It does not replace a full secret scanner.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const PATTERNS = [
  /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bnpm_[A-Za-z0-9]{36}\b/,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/,
  /\bbsk_[0-9a-f]{32}_[0-9a-f]{32}_[0-9a-f]{64}\b/, // our own API keys
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /"d"\s*:\s*"[A-Za-z0-9_-]{40,}"/, // private part of a JSON Web Key
];
const files = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], {
  encoding: 'utf8',
})
  .split('\0')
  .filter((f) => f && existsSync(f));
const problems = files.flatMap((file) => {
  if (/(^|\/)\.env($|\.(?!example$))/.test(file)) return [`${file}: environment file`];
  const text = readFileSync(file, 'utf8');
  return PATTERNS.some((p) => p.test(text)) ? [`${file}: looks like it contains a secret`] : [];
});
problems.forEach((p) => console.error(p));
console.log(`${files.length} files checked, ${problems.length} problems`);
process.exitCode = problems.length > 0 || files.length === 0 ? 1 : 0;
