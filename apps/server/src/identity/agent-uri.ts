const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const PATH = new RegExp(`^/v1/organizations/(${UUID})/agents/(${UUID})$`);

/** An agent's permanent ID. Opening it returns the agent's public identity document. */
export const agentUri = (publicUrl: string, organizationId: string, agentId: string) =>
  `${publicUrl}/v1/organizations/${organizationId}/agents/${agentId}`;

export function parseAgentUri(publicUrl: string, uri: string) {
  if (!uri.startsWith(`${publicUrl}/`)) return null;
  const match = PATH.exec(uri.slice(publicUrl.length));
  return match?.[1] && match[2] ? { organizationId: match[1], agentId: match[2] } : null;
}
