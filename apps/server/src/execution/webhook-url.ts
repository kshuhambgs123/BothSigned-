import { isIP } from 'node:net';
import { isPublicAddress } from './public-address.js';

/** Says what is wrong with a webhook address, or null. Names are checked again at each delivery. */
export function webhookUrlProblem(value: string, allowPrivate: boolean): string | null {
  if (value.length > 2_000 || !URL.canParse(value)) return 'must be a complete web address';
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) {
    return 'must start with https://';
  }
  if (url.username || url.password) return 'must not contain a user name or password';
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (!allowPrivate && isIP(host) && !isPublicAddress(host)) return 'must be a public address';
  return null;
}
