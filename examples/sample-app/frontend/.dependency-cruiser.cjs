/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'logic-not-to-vue',
      comment: '業務ロジックは画面の部品に依存しない',
      severity: 'error',
      from: { path: '^src/.*\\.ts$', pathNot: '\\.spec\\.ts$' },
      to: { path: '\\.vue$' },
    },
  ],
  options: { doNotFollow: { path: 'node_modules' }, tsPreCompilationDeps: true },
};
