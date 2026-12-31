import { publicJwkSchema } from '@bothsigned/evidence';
import { z } from 'zod';

/** What the endpoints return. Tests check every real response against these. */
const time = z.iso.datetime();
export const items = <T extends z.ZodType>(item: T) => z.strictObject({ items: z.array(item) });
const agentStatus = z.enum(['active', 'suspended', 'revoked']);

export const organization = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  status: z.enum(['active', 'suspended']),
  created_at: time,
});
export const developer = z.strictObject({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  role: z.enum(['owner', 'admin', 'member']),
  disabled_at: time.nullable(),
  created_at: time,
});
export const apiKey = z.strictObject({
  id: z.uuid(),
  developer_id: z.uuid(),
  name: z.string(),
  expires_at: time.nullable(),
  revoked_at: time.nullable(),
  last_used_at: time.nullable(),
  created_at: time,
});
export const createdApiKey = z.strictObject({
  id: z.uuid(),
  apiKey: z.string().describe('Shown only once'),
});
export const auditEvent = z.strictObject({
  id: z.uuid(),
  actor_type: z.enum(['developer', 'operator', 'agent']),
  actor_id: z.uuid().nullable(),
  action: z.string(),
  target_id: z.string(),
  details: z.record(z.string(), z.unknown()),
  created_at: time,
});
export const agent = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  status: agentStatus,
  created_at: time,
  uri: z.string().describe('The public ID of the agent'),
});
const publicKey = z.strictObject({
  key_id: z.string(),
  public_jwk: publicJwkSchema,
  valid_from: time,
  expires_at: time.nullable(),
  revoked_at: time.nullable(),
});
export const agentKey = publicKey.extend({ revocation_reason: z.string().nullable() });
export const agentDetails = agent.extend({ keys: z.array(agentKey) });
export const domain = z.strictObject({
  id: z.uuid(),
  domain: z.string(),
  verified_at: time.nullable(),
  created_at: time,
  dns_record: z
    .strictObject({ type: z.literal('TXT'), name: z.string(), value: z.string() })
    .describe('Create this record, then ask for verification'),
});
export const challenge = z.strictObject({
  challenge: z.string(),
  expiresAt: time,
  payload: z.string().describe('Sign exactly this text'),
  type: z.string().describe('The `typ` header of the signature'),
});
export const publicIdentity = z.strictObject({
  id: z.string(),
  status: agentStatus,
  organization: z.strictObject({
    id: z.uuid(),
    name: z.string(),
    verified_domains: z.array(z.string()),
  }),
  keys: z.array(publicKey),
});
export const accessToken = z.strictObject({
  access_token: z.string(),
  token_type: z.literal('DPoP'),
  expires_in: z.int(),
});
const names = z.array(z.string());
export const serverMetadata = z.strictObject({
  issuer: z.string(),
  token_endpoint: z.string(),
  jwks_uri: z.string(),
  grant_types_supported: names,
  response_types_supported: names,
  token_endpoint_auth_methods_supported: names,
  token_endpoint_auth_signing_alg_values_supported: names,
  dpop_signing_alg_values_supported: names,
});
export const keySet = z.strictObject({
  keys: z.array(z.looseObject({ kty: z.string(), kid: z.string(), alg: z.string() })),
});
