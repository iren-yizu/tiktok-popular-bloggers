import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const inputPath = process.argv[2];

if (!inputPath) {
  throw new Error('usage: node scripts/compact-tiktok-package-json.mjs <full-package-json-path>');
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

function decodeJsonBuffer(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString('utf16le');
  if (buffer[0] === 0xfe && buffer[1] === 0xff) throw new Error(`unsupported UTF-16BE JSON file: ${inputPath}`);
  if (buffer[1] === 0x00 || buffer[3] === 0x00) return buffer.toString('utf16le');
  return buffer.toString('utf8');
}

const fullPackage = JSON.parse(decodeJsonBuffer(await readFile(inputPath)).replace(/^\uFEFF/, ''));
const compact = {
  sourceAccountId: fullPackage.sourceAccountId,
  sourceProfileUrl: fullPackage.sourceProfileUrl,
  latestThree: fullPackage.latestThree,
  selectedVideo: fullPackage.selectedVideo,
  titleData: fullPackage.titleData,
  taggedSearch: compactSearch(fullPackage.taggedSearch),
  noTagSearch: compactSearch(fullPackage.noTagSearch),
  files: fullPackage.files,
};

const outputPath = inputPath.replace(/\.json$/i, '-compact.json');
await writeFile(outputPath, JSON.stringify(compact, null, 2));
console.log(outputPath);
