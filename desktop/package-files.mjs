// Only reader files. No hosted service, .env, personal library, traces or catalog packs.
export const serverFiles = [
  'server.mjs', 'ai-traces.mjs', 'catalog-service.mjs', 'model-provider.mjs',
  'paragraph-rules.mjs', 'reader-failures.mjs', 'reader-profile.mjs',
  'LICENSE', 'THIRD_PARTY_NOTICES.md',
];

export function readerFile(name) {
  return /^app\/[\w-]+\.(js|html|css)$/.test(name) ||
    /^app\/(?:sample\.epub|sample-notes\.json|manifest\.webmanifest)$/.test(name) ||
    /^app\/(?:formats\/[\w-]+\.js|assets\/(?:shelf-whale|cover-ink)\.png|assets\/icons\/[\w-]+\.png)$/.test(name) ||
    /^app\/vendor\/(foliate|markdown-it|pdfjs)\/(?:[\w-]+\/)*(?:[\w.-]+\.(?:js|mjs|md|LICENSE|bcmap|pfb|ttf|icc)|LICENSE\w*)$/.test(name);
}
