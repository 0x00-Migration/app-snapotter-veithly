import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function onePagePdf(width) {
  const content = '0.15 0.45 0.75 rg\n36 36 120 80 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} 400] /Resources << >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const xref = ['0000000000 65535 f \n'];
  for (const [index, object] of objects.entries()) {
    xref.push(`${String(pdf.length).padStart(10, '0')} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return `${pdf}xref\n0 ${xref.length}\n${xref.join('')}trailer\n<< /Root 1 0 R /Size ${xref.length} >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

export async function createFixtures(dir, commands) {
  await mkdir(dir, { recursive: true });
  const ffmpeg = commands ? join(commands, 'ffmpeg') : 'ffmpeg';
  const run = (...args) => execFileSync(ffmpeg, ['-nostdin', '-n', '-v', 'error', ...args], { timeout: 30_000 });
  const image = join(dir, 'sample.png');
  const secondImage = join(dir, 'second.png');
  for (const [size, path] of [['640x360', image], ['768x432', secondImage]]) {
    run('-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=1`, '-frames:v', '1', '-threads', '1', path);
  }
  const pages = [join(dir, '01-cover.pdf'), join(dir, '02-details.pdf')];
  for (const [index, path] of pages.entries()) {
    await writeFile(path, onePagePdf([280, 360][index]), { flag: 'wx' });
  }
  const video = join(dir, 'clip.mp4');
  run('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=12', '-t', '1.5', '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', video);
  return { image, secondImage, pages, video };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('Usage: bun scripts/fixtures.mjs <new-sample-directory> [native-commands-directory]');
  await createFixtures(resolve(process.argv[2]), process.argv[3]);
  console.log(`Samples written to ${resolve(process.argv[2])}`);
}
