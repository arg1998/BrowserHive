/** Layer rules for the BrowserHive monorepo (specs/01-overall-architecture.md §4, specs/05 §4.1). */
module.exports = {
  forbidden: [
    {
      name: 'kernel-is-leaf',
      severity: 'error',
      from: { path: '^packages/core/src/kernel' },
      to: { path: '^packages/core/src/(domain|ports|infra|app|interface)' },
    },
    {
      name: 'domain-no-infra',
      severity: 'error',
      from: { path: '^packages/core/src/(domain|ports)' },
      to: { path: '^packages/core/src/(infra|app|interface)' },
    },
    {
      name: 'infra-no-app',
      severity: 'error',
      from: { path: '^packages/core/src/infra' },
      to: { path: '^packages/core/src/(app|interface)' },
    },
    {
      name: 'app-no-infra',
      severity: 'error',
      from: { path: '^packages/core/src/app' },
      to: { path: '^packages/core/src/(infra|interface)' },
    },
    {
      name: 'interface-no-infra',
      severity: 'error',
      from: { path: '^packages/core/src/interface' },
      to: { path: '^packages/core/src/infra' },
    },
    {
      name: 'playwright-only-in-browsers',
      severity: 'error',
      from: {
        path: '^packages/',
        pathNot: ['^packages/core/src/infra/browsers', '^packages/[^/]+/test', '\\.test\\.tsx?$'],
      },
      // Resolved npm paths start with `node_modules/`; reading the driver's `package.json` (its
      // version, for `server_status`) is not a use of the driver. Stock Playwright is also matched
      // here, although `no-stock-playwright` refuses it everywhere.
      to: {
        path: '^node_modules/(playwright|playwright-core|patchright|patchright-core)/',
        pathNot: '/package\\.json$',
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      // D-65: Patchright is the only browser driver. Stock Playwright is not a dependency of the
      // published packages (the dashboard's `@playwright/test` e2e runner is a devDependency of
      // its own package and is not checked here); types come from `patchright`.
      name: 'no-stock-playwright',
      severity: 'error',
      from: { path: '^packages/(contracts|core|browserhive)/' },
      to: { path: '^node_modules/(playwright|playwright-core)/' },
    },
    {
      // Spec 13 §3.13 (PR T0c): no `interface/` module imports `BrowserContext`. dependency-cruiser
      // cannot match imported names, so `interface/` names Playwright types only through
      // `ports/page-types.ts`, which re-exports page-level types and never `BrowserContext` or
      // `Browser`; tools, the live view and the vault reach a session through its `SessionView`.
      name: 'interface-no-playwright',
      severity: 'error',
      from: { path: '^packages/core/src/interface', pathNot: '\\.test\\.tsx?$' },
      to: { path: '^node_modules/(playwright|playwright-core|patchright|patchright-core)/' },
    },
    {
      name: 'sqlite-only-in-persistence',
      severity: 'error',
      from: {
        path: '^packages/',
        pathNot: [
          '^packages/core/src/infra/persistence',
          '^packages/[^/]+/test',
          '\\.test\\.tsx?$',
        ],
      },
      to: { path: '^(node_modules/kysely/|bun:sqlite)' },
    },
    {
      name: 'contracts-platform-neutral',
      severity: 'error',
      from: { path: '^packages/contracts/src', pathNot: '\\.test\\.tsx?$' },
      // `node:fs` resolves to the core module `fs` (the prefix is gone), so match the dependency
      // type; Bun's own modules are matched by name.
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'contracts-platform-neutral-bun',
      severity: 'error',
      from: { path: '^packages/contracts/src', pathNot: '\\.test\\.tsx?$' },
      to: { path: '^(bun:|bun-types|bun$|node_modules/(bun-types|@types/bun)/)' },
    },
    {
      name: 'dashboard-only-contracts',
      severity: 'error',
      from: { path: '^packages/dashboard' },
      to: { path: '^packages/(core|browserhive)' },
    },
    {
      name: 'no-deep-cross-package-imports-contracts',
      severity: 'error',
      from: { path: '^packages/contracts/' },
      to: { path: '^packages/(?!contracts/)[^/]+/', dependencyTypes: ['local'] },
    },
    {
      name: 'no-deep-cross-package-imports-core',
      severity: 'error',
      from: { path: '^packages/core/' },
      to: { path: '^packages/(?!core/)[^/]+/', dependencyTypes: ['local'] },
    },
    {
      name: 'no-deep-cross-package-imports-dashboard',
      severity: 'error',
      from: { path: '^packages/dashboard/' },
      to: { path: '^packages/(?!dashboard/)[^/]+/', dependencyTypes: ['local'] },
    },
    {
      name: 'no-deep-cross-package-imports-browserhive',
      severity: 'error',
      from: { path: '^packages/browserhive/' },
      to: { path: '^packages/(?!browserhive/)[^/]+/', dependencyTypes: ['local'] },
    },
    // Installable app and offline page (D-59, spec 04 §18.10). npm packages are outside the graph
    // (`exclude` drops node_modules), so these rules see local files and unresolved `@/` aliases;
    // `lib/daemon-help/boundaries.test.ts` checks the import specifiers themselves.
    {
      name: 'daemon-help-no-react',
      severity: 'error',
      from: {
        path: '^packages/dashboard/src/lib/(daemon-help/(probe|commands|keys|copy)|install/(support|steps))\\.ts$',
      },
      to: { path: ['\\.tsx$', '^@/', '(^|/)node_modules/(react|react-dom)/'] },
    },
    {
      name: 'offline-page-imports',
      severity: 'error',
      from: { path: '^packages/dashboard/src/offline/', pathNot: '\\.test\\.tsx?$' },
      to: {
        pathNot: [
          '^packages/dashboard/src/offline/',
          '^packages/dashboard/src/lib/daemon-help/(probe|commands|keys|copy)\\.ts$',
          '^packages/dashboard/src/lib/(clock|links|storage|clipboard)\\.ts$',
          '^packages/dashboard/src/theme/resolve\\.ts$',
          '^packages/dashboard/src/styles/tokens\\.css$',
        ],
      },
    },
    {
      name: 'service-worker-imports',
      severity: 'error',
      from: { path: '^packages/dashboard/src/sw/', pathNot: '\\.test\\.ts$' },
      to: { pathNot: ['^packages/dashboard/src/sw/', '^packages/contracts/src/paths/'] },
    },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
  ],
  options: {
    // `node_modules` is not followed, but it is not excluded either: an excluded module vanishes
    // from the dependency list, so no rule could ever match an npm package.
    doNotFollow: { path: 'node_modules' },
    // Anchored to the repository's own build output: an unanchored `dist` also hid every npm
    // package that resolves into its `dist/` (`node_modules/kysely/dist/index.js`).
    exclude: {
      path: ['^dist/', '^packages/[^/]+/dist/', '\\.gen\\.ts$', '^packages/.*/generated/'],
    },
    tsPreCompilationDeps: 'specify',
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'types', 'bun', 'default'],
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.json'],
    },
    reporterOptions: { text: { highlightFocused: true } },
  },
};
