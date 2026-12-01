#!/usr/bin/env node
/**
 * Deterministic stand-in for the `yt-dlp` executable, used by unit/integration tests.
 *
 * It reproduces the parts of yt-dlp's contract MediaDock depends on:
 *   --version            → a version string
 *   --dump-single-json   → a metadata JSON document on stdout
 *   -f <selector> -o …   → writes a file and emits progress-template lines on stdout
 * …plus the failure modes we must classify (private, format gone, crash).
 *
 * The URL passed as the last argv entry controls the behaviour, so tests stay explicit.
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const url = args.find((arg) => arg.startsWith('https://')) ?? '';
const PROGRESS_PREFIX = '__MEDIADOCK_PROGRESS__';

if (args.includes('--version')) {
  process.stdout.write('2026.11.23 (fake)\n');
  process.exit(0);
}

const scenario = new URL(url).searchParams.get('case') ?? new URL(url).pathname.split('/').pop();

if (args.includes('--dump-single-json')) {
  if (scenario === 'private') {
    process.stderr.write('ERROR: [youtube] abc: Private video. Sign in if you have been granted access\n');
    process.exit(1);
  }
  if (scenario === 'members') {
    process.stderr.write('ERROR: [youtube] abc: Join this channel to get access to members-only content\n');
    process.exit(1);
  }
  if (scenario === 'age') {
    process.stderr.write('ERROR: [youtube] abc: Sign in to confirm your age\n');
    process.exit(1);
  }
  if (scenario === 'malformed') {
    process.stdout.write('this is not json\n');
    process.exit(0);
  }
  const payload = {
    id: 'fakeid00001',
    title: 'Fake fixture video',
    uploader: 'Fake Channel',
    duration: 12,
    thumbnail: 'https://i.ytimg.com/vi/fakeid00001/hqdefault.jpg',
    formats: [
      { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', width: 1920, height: 1080, fps: 30, filesize: 1048576, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=137' },
      { format_id: '136', ext: 'mp4', vcodec: 'avc1.4d401f', acodec: 'none', width: 1280, height: 720, fps: 30, filesize_approx: 524288, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=136' },
      { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, filesize: 131072, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=140' },
      { format_id: '18', ext: 'mp4', vcodec: 'avc1.42001E', acodec: 'mp4a.40.2', width: 640, height: 360, fps: 30, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=18' },
      { format_id: 'sb0', ext: 'mhtml', format_note: 'storyboard', vcodec: 'none', acodec: 'none', url: null },
    ],
  };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  process.exit(0);
}

if (args.includes('-f')) {
  const selector = args[args.indexOf('-f') + 1] ?? '';
  const templateArg = args[args.indexOf('-o') + 1] ?? '';
  const outputPath = templateArg.replace('%(ext)s', 'mp4');

  if (scenario === 'format-gone') {
    process.stderr.write(`ERROR: [youtube] abc: Requested format is not available. Use --list-formats\n`);
    process.exit(1);
  }
  if (scenario === 'crash') {
    process.stderr.write('Traceback (most recent call last): ...\n');
    process.exit(3);
  }
  if (scenario === 'nofile') {
    process.exit(0);
  }
  if (scenario === 'slowdownload') {
    process.stdout.write(`${PROGRESS_PREFIX} 100 1000 1000\n`);
    setInterval(() => {}, 1000);
    // Never exits: used to verify timeout and cancellation handling.
  } else {
    const total = selector.includes('18') ? 4096 : 8192;
    for (const sent of [total / 4, total / 2, total]) {
      process.stdout.write(`${PROGRESS_PREFIX} ${Math.round(sent)} ${total} ${total}\n`);
    }
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, Buffer.alloc(2048, 7));
    process.exit(0);
  }
} else {
  process.stderr.write('ERROR: fake yt-dlp received unsupported arguments\n');
  process.exit(2);
}
