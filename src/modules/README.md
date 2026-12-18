# Designer modules

Placeholder. No code lands here before phase 2 (see `docs/designer/PLAN.md`).

Each lane is one folder. Planned contract, to be written in phase 2:

- `manifest.ts`: the module's name, what parts of the core model it reads, what it writes,
  and which command-line commands it adds.
- `index.ts`: the module itself. It talks only to the core model in `src/engine/design/`,
  never to another module.
- `registry.ts` (this folder): loads every manifest, like `cli/lib/registry.ts` loads
  `cli/commands/*.ts` on the extraction branch.
