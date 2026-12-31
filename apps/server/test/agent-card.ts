/** A complete, ordinary card. Tests change parts of it. */
export const card = (change: Record<string, unknown> = {}) => ({
  name: 'Route planner',
  description: 'Plans delivery routes',
  supportedInterfaces: [
    { url: 'https://routes.example/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
  provider: { organization: 'Example Geo', url: 'https://routes.example' },
  version: '1.2.0',
  capabilities: { streaming: true, pushNotifications: false },
  securitySchemes: {
    main: { httpAuthSecurityScheme: { scheme: 'DPoP' } },
  },
  defaultInputModes: ['application/json'],
  defaultOutputModes: ['application/json'],
  skills: [
    {
      id: 'plan-route',
      name: 'Plan a route',
      description: 'Finds the fastest route between two places',
      tags: ['Maps', 'logistics'],
      examples: ['From Pune to Mumbai'],
    },
  ],
  ...change,
});
