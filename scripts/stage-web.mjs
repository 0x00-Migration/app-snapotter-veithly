import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const [source, destination, launcher] = process.argv.slice(2);
cpSync(source, destination, { recursive: true });
const index = join(destination, 'index.html');
const html = readFileSync(index, 'utf8');
const module = /<script type="module" crossorigin src="\.\/(assets\/[\w.-]+\.js)"><\/script>/;
const entry = html.match(module)?.[1];
if (!entry || !html.includes('<base href="/" />') || !html.includes('<div id="root"></div>')) {
  throw new Error('Unexpected SnapOtter/Vite HTML; check the desktop startup entry.');
}
writeFileSync(index, html
  .replace('<base href="/" />', '<base href="/app/snapotter/" />')
  .replace(/(<link\s[^>]*href=")\/(?!\/)/g, '$1./')
  .replace(module, '<script type="module" src="./dopame-boot.js"></script>')
  .replace(/\s*<link rel="modulepreload"[^>]*>/g, '')
  .replace('<div id="root"></div>', `<div id="root" data-entry="${entry}">
      <main class="mx-auto max-w-lg px-8 py-16 text-foreground">
        <h1 class="text-2xl font-semibold">SnapOtter</h1>
        <p id="startup-status" role="status" class="mt-4 text-muted-foreground">Starting local conversion services…</p>
        <button id="startup-retry" type="button" hidden class="mt-4 rounded-md bg-primary px-4 py-2 text-primary-foreground">Try again</button>
      </main>
    </div>`));
cpSync(launcher, join(destination, 'dopame-boot.js'));
for (const name of ['actions.js', 'files.js', 'jobs.js']) {
  cpSync(join(dirname(launcher), 'desktop', name), join(destination, 'desktop', name));
}
