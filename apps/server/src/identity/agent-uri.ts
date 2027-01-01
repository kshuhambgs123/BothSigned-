const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const PATH = new RegExp(`^/v1/organizations/(${UUID})/agents/(${UUID})$`);

export const organizationUri = (publicUrl: string, organizationId: string) =>
  `${publicUrl}/v1/organizations/${organizationId}`;
/** Names a person in signed records without saying who it is. Cannot be opened. */
export const developerUri = (publicUrl: string, organizationId: string, developerId: string) =>
  `${organizationUri(publicUrl, organizationId)}/developers/${developerId}`;

/** An agent's permanent ID. Opening it returns the agent's public identity document. */
export const agentUri = (publicUrl: string, organizationId: string, agentId: string) =>
  `${organizationUri(publicUrl, organizationId)}/agents/${agentId}`;

export function parseAgentUri(publicUrl: string, uri: string) {
  if (!uri.startsWith(`${publicUrl}/`)) return null;
  const match = PATH.exec(uri.slice(publicUrl.length));
  return match?.[1] && match[2] ? { organizationId: match[1], agentId: match[2] } : null;
}
