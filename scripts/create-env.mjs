// Creates .env for local development with random passwords. Never replaces an existing file.
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const passwords = new Map();
const text = readFileSync(new URL('.env.example', root), 'utf8').replace(
  /<(\w+)>/g,
  (_match, name) => {
    if (!passwords.has(name)) passwords.set(name, randomBytes(32).toString('hex'));
    return passwords.get(name);
  },
);
try {
  writeFileSync(new URL('.env', root), text, { flag: 'wx', mode: 0o600 });
  console.log('Created .env with random local passwords');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('.env already exists and was not changed');
}
