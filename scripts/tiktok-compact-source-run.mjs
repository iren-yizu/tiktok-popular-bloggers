import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const sourceAccountId = process.argv[2];
const shouldRunNoTags = process.argv.includes('--no-tags');
const maxAttempts = Number(process.env.SOURCE_RUN_ATTEMPTS || 2);

if (!sourceAccountId) {
  throw new Error('usage: node scripts/tiktok-compact-source-run.mjs <source-account-id> [--no-tags]');
}

function runSourcePackage() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['scripts/tiktok-source-search-package.mjs', sourceAccountId], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        RUN_NO_TAGS: shouldRunNoTags ? '1' : process.env.RUN_NO_TAGS || '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function shorten(text, maxLength = 180) {
  const compactText = String(text || '').replace(/\s+/g, ' ').trim();
  return compactText.length > maxLength ? `${compactText.slice(0, maxLength)}...` : compactText;
}

function compactSearch(searchData) {
  if (!searchData) return null;
  return {
    url: searchData.url,
    bodyPreview: shorten(searchData.bodyText, 500),
    videos: (searchData.videos || []).slice(0, 12).map((video) => ({
      accountId: video.accountId,
      profileUrl: video.profileUrl,
      videoUrl: video.videoUrl,
      text: shorten(video.text),
      isSourceAccount: video.isSourceAccount,
    })),
  };
}

function compactPackage(fullPackage) {
  return {
    sourceAccountId: fullPackage.sourceAccountId,
    sourceProfileUrl: fullPackage.sourceProfileUrl,
    latestThree: fullPackage.latestThree,
    selectedVideo: fullPackage.selectedVideo,
    titleData: fullPackage.titleData,
    taggedSearch: compactSearch(fullPackage.taggedSearch),
    noTagSearch: compactSearch(fullPackage.noTagSearch),
    files: fullPackage.files,
  };
}

async function main() {
  let lastRun = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    lastRun = await runSourcePackage();
    if (lastRun.code === 0) break;
    if (!/no latest videos found|no videos found/i.test(lastRun.stderr) || attempt === maxAttempts) break;
    await new Promise((resolve) => setTimeout(resolve, 8000));
  }

  if (!lastRun || lastRun.code !== 0) {
    process.stderr.write(lastRun?.stderr || 'source package failed without stderr');
    process.exitCode = lastRun?.code || 1;
    return;
  }

  const fullPackage = JSON.parse(lastRun.stdout);
  const outputDirectory = path.join(process.cwd(), 'tmp', 'runs');
  await mkdir(outputDirectory, { recursive: true });
  const fullPath = path.join(outputDirectory, `${sourceAccountId}-full-package.json`);
  const compactPath = path.join(outputDirectory, `${sourceAccountId}-compact-package.json`);
  await writeFile(fullPath, JSON.stringify(fullPackage, null, 2));
  const compact = compactPackage(fullPackage);
  await writeFile(compactPath, JSON.stringify(compact, null, 2));
  console.log(JSON.stringify({ ...compact, fullPackagePath: fullPath, compactPackagePath: compactPath }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
