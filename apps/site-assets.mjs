export const assetTypes = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  ico: 'image/x-icon',
  woff2: 'font/woff2',
};

export function pageAsset(path) {
  if (['/', '/studio', '/studio/', '/index.html'].includes(path)) return 'studio.html';
  if (path === '/evidence' || path === '/evidence/' || /^\/deal\/0x[\da-f]{64}\/?$/i.test(path)) return 'index.html';
  const file = /^\/([\w-]+\.(\w+))$/.exec(path);
  return file && Object.hasOwn(assetTypes, file[2]) ? file[1] : null;
}
