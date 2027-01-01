module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'evidence-stands-alone',
      comment: 'The evidence library must run without the server.',
      severity: 'error',
      from: { path: '^packages/evidence/src' },
      to: {
        path: '(^apps/|^packages/(?!evidence)|@nestjs|kysely|bullmq|ioredis|node_modules/pg/)',
      },
    },
    {
      name: 'packages-do-not-use-apps',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'platform-is-the-bottom-layer',
      severity: 'error',
      from: { path: '^apps/server/src/platform/' },
      to: { path: '^apps/server/src/(?!platform/)' },
    },
    {
      name: 'identity-uses-only-platform',
      comment: 'Module order is described in docs/ARCHITECTURE.md.',
      severity: 'error',
      from: { path: '^apps/server/src/identity/' },
      to: { path: '^apps/server/src/(?!platform/|identity/)' },
    },
    {
      name: 'access-uses-only-identity-and-platform',
      severity: 'error',
      from: { path: '^apps/server/src/access/' },
      to: { path: '^apps/server/src/(?!platform/|identity/|access/)' },
    },
    {
      name: 'evidence-uses-only-access-identity-and-platform',
      severity: 'error',
      from: { path: '^apps/server/src/evidence/' },
      to: { path: '^apps/server/src/(?!platform/|identity/|access/|evidence/)' },
    },
    {
      name: 'execution-uses-only-evidence-access-identity-and-platform',
      severity: 'error',
      from: { path: '^apps/server/src/execution/' },
      to: { path: '^apps/server/src/(?!platform/|identity/|access/|evidence/|execution/)' },
    },
    {
      name: 'verification-uses-only-evidence-and-platform',
      comment: 'It handles contents from strangers, so it should know as little as possible.',
      severity: 'error',
      from: { path: '^apps/server/src/verification/' },
      to: { path: '^apps/server/src/(?!platform/|evidence/|verification/)' },
    },
    {
      name: 'registry-uses-only-identity-and-platform',
      severity: 'error',
      from: { path: '^apps/server/src/registry/' },
      to: { path: '^apps/server/src/(?!platform/|identity/|registry/)' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)dist/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
  },
};
