import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';

const target = new URL(process.env.RIZHI_PRIVATE_URL);
if (target.protocol !== 'https:' || target.username || target.password || target.pathname !== '/' || target.search || target.hash) {
  throw new Error('Set RIZHI_PRIVATE_URL to the HTTPS origin of the private Worker.');
}
const migration = await readFile('private/migration.html', 'utf8');
await mkdir('pages_migration/data', {recursive: true});
await writeFile('pages_migration/index.html', migration.replace('__RIZHI_PRIVATE_URL__', target.href));
await copyFile('private/migration.js', 'pages_migration/migration.js');
await copyFile('data/news.json', 'pages_migration/data/news.json');
await copyFile('data/hotboards.json', 'pages_migration/data/hotboards.json');
await writeFile('pages_migration/.nojekyll', '');
