import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { judgeFilm } from '../apps/hosted/judge-film.mjs';
import { assetTypes } from '../apps/site-assets.mjs';

const root = new URL('../', import.meta.url);
const output = new URL('dist/vercel-studio/', root);
const web = new URL('apps/web/', root);
const film = new URL('demo/' + judgeFilm.file, root);
const bytes = await readFile(film);
if (bytes.length !== judgeFilm.size || createHash('sha256').update(bytes).digest('hex') !== judgeFilm.sha256) {
  throw Error('The judge film does not match the verified recording.');
}

await rm(output, { recursive: true, force: true });
await mkdir(new URL('media/', output), { recursive: true });
for (const entry of await readdir(web, { withFileTypes: true })) {
  if (!entry.isFile() || !/^[\w-]+\.\w+$/.test(entry.name) || !Object.hasOwn(assetTypes, entry.name.split('.').at(-1))) continue;
  const name = entry.name === 'index.html' ? 'evidence.html' : entry.name;
  await copyFile(new URL(entry.name, web), new URL(name, output));
}
await copyFile(new URL('studio.html', web), new URL('index.html', output));
await copyFile(new URL('services/provider/studio-render.mjs', root), new URL('studio-render.mjs', output));
await copyFile(film, new URL(judgeFilm.path.slice(1), output));
console.log('Built the public studio, evidence viewer, renderer and verified judge film in dist/vercel-studio.');
