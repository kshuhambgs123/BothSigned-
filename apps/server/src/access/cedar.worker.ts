// Runs Cedar on a thread of its own. A policy that crashes Cedar leaves its memory unusable, so the
// thread must be replaceable without stopping the server. Uses only syntax that Node.js can strip.
import cedar from '@cedar-policy/cedar-wasm/nodejs';
import { parentPort } from 'node:worker_threads';
import type { PolicyAnswer, PolicyQuestion } from './policy-engine.js';

const BASE = 'permit (principal, action, resource);';
const MAX_POLICIES = 100;
class BadPolicy extends Error {}
const MAX_CACHED = 200;
/** Policy text to the name under which Cedar keeps it in memory, ready to use. */
const cache = new Map<string, string>();

/** Splits a policy text. Only `forbid` is accepted: a grant is the only way to allow something. */
function load(text: string): string {
  const known = cache.get(text);
  if (known) return known;
  const parts = cedar.policySetTextToParts(text);
  if (parts.type === 'failure') {
    const [error] = parts.errors;
    const at = error?.sourceLocations?.[0]?.start;
    const line = at === undefined ? '' : ` (line ${text.slice(0, at).split('\n').length})`;
    throw new BadPolicy(`${error?.message ?? 'The policy cannot be read'}${line}`);
  }
  if (parts.policy_templates.length > 0) throw new BadPolicy('Policy templates are not supported');
  if (parts.policies.length > MAX_POLICIES) throw new BadPolicy(`At most ${MAX_POLICIES} policies`);
  const policies: Record<string, string> = { base: BASE };
  for (const [i, policy] of parts.policies.entries()) {
    const json = cedar.policyToJson(policy);
    if (json.type === 'failure') throw new BadPolicy(`Policy ${i + 1} cannot be read`);
    if (json.json.effect !== 'forbid') {
      throw new BadPolicy(
        `Policy ${i + 1} is a "permit". Policies can only forbid. Use a grant to allow something`,
      );
    }
    policies[`policy ${i + 1}`] = policy;
  }
  // Names are used again only after everything that referred to them is forgotten.
  if (cache.size >= MAX_CACHED) cache.clear();
  const name = `set ${cache.size}`;
  if (cedar.preparsePolicySet(name, { staticPolicies: policies }).type === 'failure') {
    throw new BadPolicy('The policies cannot be used together');
  }
  cache.set(text, name);
  return name;
}

function decide({ policy, request }: PolicyQuestion): PolicyAnswer {
  let name: string;
  try {
    name = load(policy);
  } catch (error) {
    // Anything else is a crash of Cedar itself, which must end this thread.
    if (!(error instanceof BadPolicy)) throw error;
    return { result: 'error', message: error.message };
  }
  const principal = { type: 'Agent', id: request.agent };
  const resource = { type: 'Resource', id: request.resource };
  const separator = request.resource.indexOf(':');
  const answer = cedar.statefulIsAuthorized({
    principal,
    action: { type: 'Action', id: request.action },
    resource,
    context: { now: request.now, delegations: request.delegations, input: request.input },
    preparsedPolicySetId: name,
    entities: [
      {
        uid: principal,
        attrs: { organization: request.agentOrganization, own: request.ownAgent },
        parents: [],
      },
      {
        uid: resource,
        attrs: {
          type: request.resource.slice(0, separator),
          path: request.resource.slice(separator + 1),
        },
        parents: [],
      },
    ],
  });
  if (answer.type === 'failure') {
    return { result: 'error', message: answer.errors[0]?.message ?? 'unknown' };
  }
  const { decision, diagnostics } = answer.response;
  // Cedar skips a rule that fails and may then answer "allow". A rule that was meant to forbid
  // something must never be skipped, so any error counts as a refusal.
  const [failed] = diagnostics.errors;
  if (failed) return { result: 'error', message: `${failed.policyId}: ${failed.error.message}` };
  return decision === 'allow'
    ? { result: 'allow' }
    : { result: 'forbid', message: diagnostics.reason.join(', ') };
}

parentPort?.on('message', ({ id, question }: { id: number; question: PolicyQuestion }) => {
  // An exception ends the thread, and the engine starts a new one.
  parentPort?.postMessage({ id, answer: decide(question) });
});
