import { NotFoundException } from '@nestjs/common';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { OrganizationsService } from './identity/organizations.service.js';
import { ServerKeysService } from './identity/server-keys.service.js';
import { loadConfig } from './platform/config.js';
import { createDatabase } from './platform/database.js';
import { start } from './platform/start.js';

const USAGE = `Usage:
  admin create-organization --name <name> --owner-name <name> --owner-email <email>
  admin create-api-key --organization <id> --email <email> [--revoke-old]
  admin suspend-organization --id <id>
  admin activate-organization --id <id>
  admin rotate-server-key [--withdraw-old]
`;
const text = z.string().trim().min(1).max(200);
const print = (line: string) => process.stdout.write(`${line}\n`);

await start(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      'owner-name': { type: 'string' },
      'owner-email': { type: 'string' },
      id: { type: 'string' },
      organization: { type: 'string' },
      email: { type: 'string' },
      'revoke-old': { type: 'boolean', default: false },
      'withdraw-old': { type: 'boolean', default: false },
    },
  });
  const config = loadConfig('admin', process.env);
  const db = createDatabase(config.APP_DATABASE_URL, () => undefined);
  const organizations = new OrganizationsService(db);
  try {
    switch (positionals[0]) {
      case 'create-organization': {
        const created = await organizations.createOrganization({
          name: text.parse(values.name),
          ownerName: text.parse(values['owner-name']),
          ownerEmail: z.email().max(254).parse(values['owner-email']),
        });
        print(`Organization: ${created.organizationId}`);
        print(`API key:      ${created.apiKey}`);
        print('Store the API key now. It cannot be shown again.');
        break;
      }
      case 'create-api-key': {
        const created = await organizations.issueRecoveryKey(
          z.uuid().parse(values.organization),
          z.email().max(254).parse(values.email),
          values['revoke-old'],
        );
        print(`Old keys revoked: ${created.revoked}`);
        print(`API key:          ${created.apiKey}`);
        print('Store the API key now. It cannot be shown again.');
        break;
      }
      case 'suspend-organization':
      case 'activate-organization': {
        const status = positionals[0] === 'suspend-organization' ? 'suspended' : 'active';
        await organizations.setOrganizationStatus(z.uuid().parse(values.id), status);
        print(`Organization is now ${status}`);
        break;
      }
      case 'rotate-server-key':
        await new ServerKeysService(db, Buffer.from(config.KEY_ENCRYPTION_KEY, 'hex')).rotate({
          withdrawOld: values['withdraw-old'],
        });
        print('A new key now signs access tokens.');
        print(
          values['withdraw-old']
            ? 'All older keys stop being accepted within 5 seconds. Agents must sign in again.'
            : 'The old key stops being accepted in 15 minutes.',
        );
        break;
      default:
        process.stderr.write(USAGE);
        process.exitCode = 2;
    }
  } catch (error) {
    if (error instanceof NotFoundException) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
      return;
    }
    if (!(error instanceof z.ZodError)) throw error;
    process.stderr.write(`An option is missing or not valid.\n${USAGE}`);
    process.exitCode = 2;
  } finally {
    await db.destroy();
  }
});
