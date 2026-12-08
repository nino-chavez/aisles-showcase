// Browser-safe entry for reading and comparing drafts. It must not reach node:
// modules; the root entry does (compile and pointer hash with node:crypto).
export * from './contracts/layout-table-and-pointer.js';
export * from './contracts/program-run.js';
export * from './contracts/page-manifest.js';
export * from './contracts/brand-config.js';
export * from './contracts/preview.js';
export * from './contracts/copy-variant-and-approved-asset.js';
export * from './compile/diff.js';
export * from './preview/explain.js';
export * from './pointer/segment-key.js';
