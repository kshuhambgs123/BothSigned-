// Two agents sign the same agreement, one delivers, the server checks the work, and the other
// accepts it. Uses only Node.js, so it also shows the exact format of every statement.
//
//   BOTHSIGNED_API_KEY=bsk_... node examples/record.mjs [server address] [file for the record]
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomBytes, randomUUID, sign } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { asAgent, manage, register, signIn } from './client.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

/** Canonical JSON (RFC 8785). Enough for the values used here: sorted keys, no spaces. */
const canonical = (value) =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

/** Statements name a content only by this commitment. Its text can be deleted later. */
function content(name, mediaType, text) {
  const data = Buffer.from(text);
  const salt = randomBytes(32).toString('hex');
  const opening = { name, mediaType, size: data.length, sha256: sha256(data), salt };
  return {
    commitment: sha256(canonical(opening)),
    sent: { ...opening, data: data.toString('base64') },
  };
}

const TYPE = 'application/vnd.in-toto+json';
/** A DSSE signature over the exact bytes of a statement. */
function signature(key, payload) {
  const message = Buffer.concat([
    Buffer.from(`DSSEv1 ${TYPE.length} ${TYPE} ${payload.length} `),
    payload,
  ]);
  return { keyid: key.id, sig: sign(null, message, key.privateKey).toString('base64') };
}
function envelope(key, kind, subject, predicate) {
  const payload = Buffer.from(
    canonical({
      _type: 'https://in-toto.io/Statement/v1',
      subject,
      predicateType: `https://task-record.invalid/v0/${kind}`,
      predicate,
    }),
  );
  return {
    payloadType: TYPE,
    payload: payload.toString('base64'),
    signatures: [signature(key, payload)],
  };
}

const organization = await manage('v1/organization', undefined, 'GET');
async function newAgent(name) {
  const agent = await manage('v1/agents', { name });
  const key = await register(agent);
  const { access_token: token } = await signIn(agent, key);
  const call = async (path, body) => {
    const response = await asAgent(key, token, `v1/agent/records${path}`, body);
    const answer = await response.json();
    assert.ok(response.ok, `${path}: ${JSON.stringify(answer)}`);
    return answer;
  };
  const party = {
    organization: agent.uri.slice(0, agent.uri.indexOf('/agents/')),
    member: agent.uri,
    keyId: key.id,
  };
  return { ...agent, key, call, party };
}

const buyer = await newAgent('Buyer');
const seller = await newAgent('Seller');
assert.ok(buyer.party.organization.endsWith(organization.id));
await manage('v1/grants', {
  holder: buyer.uri,
  actions: ['task.send'],
  resources: [`agent:${seller.id}`],
  expiresAt: inAnHour(),
});
const {
  organization: witnessOrganization,
  member,
  keyId,
} = await manage('v1/witness', null, 'GET');
const witness = { organization: witnessOrganization, member, keyId };

// 1. The buyer signs what is to be done, and how it will be checked.
const about = content('Task', 'text/plain', 'List the three largest cities of Italy as JSON');
const rule = content(
  'At least three cities',
  'application/vnd.bothsigned.check+json',
  JSON.stringify({ check: 'count', artifact: 0, of: 'items', min: 3 }),
);
const taskId = randomUUID();
const terms = {
  about: about.commitment,
  requester: buyer.party,
  provider: seller.party,
  witness,
  inputs: [],
  criteria: [
    { id: 'rows', method: 'deterministic', definition: rule.commitment, verifier: witness.keyId },
  ],
  verifiers: [witness],
  deadline: inAnHour(),
};
/** What every statement says about its place in the record. */
const link = (record) => ({
  taskId,
  sequence: record?.statements ?? 0,
  previous: record?.head ?? null,
  issuedAt: new Date().toISOString(),
});
const aboutTerms = [{ name: `task:${taskId}`, digest: { sha256: sha256(canonical(terms)) } }];
const agreement = envelope(buyer.key, 'agreement', aboutTerms, { ...link(), terms });
let record = await buyer.call('', { envelope: agreement, contents: [about.sent, rule.sent] });
assert.deepEqual([record.status, record.report.agreement], ['proposed', 'unilateral']);
console.log('Proposed     the buyer signed the agreement', taskId);

// 2. The seller reads it, and signs the same bytes.
const [stored] = (await seller.call(`/${taskId}/bundle?data=true`)).envelopes;
const bytes = Buffer.from(stored.payload, 'base64');
assert.deepEqual(JSON.parse(bytes).predicate.terms.provider, seller.party);
record = await seller.call(`/${taskId}/signatures`, {
  statement: sha256(bytes),
  signature: signature(seller.key, bytes),
});
assert.deepEqual([record.status, record.report.agreement], ['agreed', 'mutual']);
console.log('Agreed       the seller signed the same bytes');

// 3. The seller delivers. A changed statement is refused.
const result = content('cities.json', 'application/json', '["Rome","Milan","Naples"]');
const artifacts = [{ name: 'artifact-0', digest: { saltedSha256: result.commitment } }];
const delivery = envelope(seller.key, 'delivery', artifacts, link(record));
const forged = Buffer.from(delivery.payload, 'base64').toString().replace(taskId, randomUUID());
await assert.rejects(
  seller.call(`/${taskId}/statements`, {
    envelope: { ...delivery, payload: Buffer.from(forged).toString('base64') },
    contents: [result.sent],
  }),
  /400/,
);
record = await seller.call(`/${taskId}/statements`, {
  envelope: delivery,
  contents: [result.sent],
});
const delivered = record.head;
console.log('Delivered    a result. The same with one changed value was refused');

// 4. The server runs the agreed check, and signs the verdict as a witness.
for (let i = 0; i < 60 && record.report.correctness.status === 'not-checked'; i++) {
  await sleep(500);
  record = await buyer.call(`/${taskId}`);
}
assert.equal(record.report.correctness.status, 'passed');
console.log('Checked      the witness signed that the agreed check passed');

// 5. The buyer accepts.
const outcome = { ...link(record), delivery: delivered, decision: 'accepted' };
await buyer.call(`/${taskId}/statements`, {
  envelope: envelope(buyer.key, 'outcome', artifacts, outcome),
  contents: [],
});
for (let i = 0; i < 60; i++) {
  record = await buyer.call(`/${taskId}`);
  if (record.report.log.status === 'included') break;
  await sleep(500);
}
const { integrity, authenticity, keyTrust, log } = record.report;
assert.deepEqual(
  [record.status, integrity.ok, authenticity.ok, keyTrust.status, log.status],
  ['accepted', true, true, 'vouched', 'included'],
);
console.log('Accepted     and every signature is in the log of the witness');

const file = process.argv[3];
if (file) {
  await writeFile(file, JSON.stringify(await buyer.call(`/${taskId}/bundle?data=true`), null, 2));
  await writeFile(`${file}.trust`, JSON.stringify([{ ...witness, member: undefined }], null, 2));
  console.log(`Saved        ${file} and ${file}.trust, for the offline verifier`);
}
