import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Resolver } from 'node:dns/promises';
import { domainToASCII } from 'node:url';
import type { Logger } from 'pino';
import type { DeveloperPrincipal } from '../platform/access.js';
import { isUniqueViolation, withOrganization, type Db } from '../platform/database.js';
import { DATABASE, LOGGER } from '../platform/tokens.js';
import type { PageQuery } from '../platform/validation.js';
import { audit } from './audit.js';
import { DNS_RESOLVER } from './tokens.js';

const MAX_DOMAINS = 20;
const DOMAIN = ['id', 'domain', 'token', 'verified_at', 'created_at'] as const;
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
// The last part must contain a letter, which excludes IP addresses.
const NAME = new RegExp(`^(?:${LABEL}\\.)+(?=[a-z0-9-]*[a-z])${LABEL}$`);

/** One spelling for a domain: lower case, and `xn--` form for other alphabets. Null if invalid. */
export function normalDomain(input: string): string | null {
  // `domainToASCII` would silently cut off a path, port or user name.
  if (/[\s/\\:?#@%]/.test(input)) return null;
  const name = domainToASCII(input.replace(/\.$/, '')).toLowerCase();
  return name.length <= 230 && NAME.test(name) ? name : null;
}

@Injectable()
export class DomainsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(DNS_RESOLVER) private readonly dns: Resolver,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async add(caller: DeveloperPrincipal, domain: string) {
    try {
      return await withOrganization(this.db, caller.organizationId, async (tx) => {
        await tx.selectFrom('identity.organization').select('id').forUpdate().execute();
        const existing = await tx.selectFrom('identity.domain').select('id').execute();
        if (existing.length >= MAX_DOMAINS) {
          throw new ConflictException(`An organization can have at most ${MAX_DOMAINS} domains`);
        }
        const row = await tx
          .insertInto('identity.domain')
          .values({
            organization_id: caller.organizationId,
            domain,
            token: randomBytes(24).toString('base64url'),
          })
          .returning(DOMAIN)
          .executeTakeFirstOrThrow();
        await audit(tx, caller, 'domain.added', row.id, { domain });
        return present(row);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('This domain was already added');
      throw error;
    }
  }

  async list(caller: DeveloperPrincipal, page: PageQuery) {
    const rows = await withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('identity.domain')
        .select(DOMAIN)
        .$if(page.after !== undefined, (q) => q.where('id', '>', page.after ?? ''))
        .orderBy('id')
        .limit(page.limit)
        .execute(),
    );
    return rows.map(present);
  }

  /** Looks for the DNS record. If it is gone, an earlier verification ends. */
  async verify(caller: DeveloperPrincipal, id: string) {
    const row = await withOrganization(this.db, caller.organizationId, (tx) =>
      tx.selectFrom('identity.domain').select(DOMAIN).where('id', '=', id).executeTakeFirst(),
    );
    if (!row) throw new NotFoundException('Domain not found');
    // Outside any transaction, so a slow DNS server does not hold a database connection.
    const verified = (await this.lookUp(recordName(row.domain))).includes(recordValue(row.token));
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const updated = await tx
        .updateTable('identity.domain')
        .set({ verified_at: verified ? new Date() : null })
        .where('id', '=', id)
        .returning(DOMAIN)
        .executeTakeFirst();
      if (!updated) throw new NotFoundException('Domain not found');
      await audit(tx, caller, verified ? 'domain.verified' : 'domain.not_verified', id, {
        domain: row.domain,
      });
      return present(updated);
    });
  }

  async remove(caller: DeveloperPrincipal, id: string): Promise<void> {
    await withOrganization(this.db, caller.organizationId, async (tx) => {
      const removed = await tx
        .deleteFrom('identity.domain')
        .where('id', '=', id)
        .returning('domain')
        .executeTakeFirst();
      if (!removed) throw new NotFoundException('Domain not found');
      await audit(tx, caller, 'domain.removed', id, { domain: removed.domain });
    });
  }

  private async lookUp(name: string): Promise<string[]> {
    try {
      return (await this.dns.resolveTxt(name)).map((parts) => parts.join(''));
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? err.code : undefined;
      if (code === 'ENOTFOUND' || code === 'ENODATA') return [];
      // Not knowing is different from "no". An existing verification stays as it is.
      this.logger.warn({ err }, 'DNS lookup failed');
      throw new ServiceUnavailableException('The DNS lookup failed. Try again later');
    }
  }
}

const recordName = (domain: string) => `_bothsigned.${domain}`;
const recordValue = (token: string) => `bothsigned-domain-verification=${token}`;

function present(row: {
  id: string;
  domain: string;
  token: string;
  verified_at: Date | null;
  created_at: Date;
}) {
  const { token, ...rest } = row;
  return {
    ...rest,
    dns_record: { type: 'TXT' as const, name: recordName(row.domain), value: recordValue(token) },
  };
}
