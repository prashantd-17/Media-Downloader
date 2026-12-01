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

// Per-test state directory. Scenarios that must *change behaviour between invocations* (fail once,
// then succeed) need somewhere to count; spawn() inherits process.env, so the test sets this.
const STATE_DIR = process.env.FAKE_YTDLP_STATE_DIR ?? '';
function recordRun(id) {
  if (!STATE_DIR) return 1;
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const file = path.join(STATE_DIR, 'runs.log');
  const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : [];
  previous.push(id);
  fs.writeFileSync(file, `${previous.join('\n')}\n`);
  return previous.filter((entry) => entry === id).length;
}

if (args.includes('--version')) {
  process.stdout.write('2026.11.23 (fake)\n');
  process.exit(0);
}

// Some behaviours are addressed by video id so they survive the provider's URL canonicalisation
// (extra query parameters are dropped on purpose).
const BY_ID_SCENARIOS = {
  premiumvid1: 'premium',
  formatgone1: 'format-gone',
  nofile00001: 'nofile',
  // Production-shaped failure: yt-dlp 2026.x needs a JavaScript runtime to solve YouTube's player
  // challenges; with none available it warns, degrades to a JS-less client and finds no streams.
  jslessvid01: 'jsless',
  noformats01: 'no-formats',
  // Echoes the exact argv it received so tests can assert which flags we send.
  argvecho001: 'echo-argv',
  slowdump001: 'slow-dump',
  // Retry-policy scenarios: identical to production strings, addressed by id.
  // (extra ids → the same scenario, so independent tests never share a negative cache entry)
  rl429once01: 'ratelimit-once',
  rl429once02: 'ratelimit-once',
  rl429alwys1: 'ratelimit-always',
  rl429alwys2: 'ratelimit-always',
  rl429alwys3: 'ratelimit-always',
  rl429wait01: 'ratelimit-retry-after',
  rl429wait02: 'ratelimit-retry-after',
  netonce0001: 'network-once',
};
const parsedUrl = new URL(url);
const scenario = BY_ID_SCENARIOS[parsedUrl.searchParams.get('v') ?? ''] ?? parsedUrl.searchParams.get('case') ?? parsedUrl.pathname.split('/').pop();

if (args.includes('--dump-single-json')) {
  // Every discovery invocation is recorded (when the test asked for it), so a test can assert how
  // many engine calls one inspection actually cost.
  const runs = recordRun(parsedUrl.searchParams.get('v') ?? scenario);
  if (['ratelimit-once', 'ratelimit-always', 'ratelimit-retry-after', 'network-once'].includes(scenario)) {
    if (scenario === 'ratelimit-always' || (scenario === 'ratelimit-once' && runs <= 1)) {
      process.stderr.write('ERROR: [youtube] abc: Unable to download API page: HTTP Error 429: Too Many Requests\n');
      process.exit(1);
    }
    if (scenario === 'ratelimit-retry-after') {
      process.stderr.write('ERROR: [youtube] abc: HTTP Error 429: Too Many Requests (retry-after: 120)\n');
      process.exit(1);
    }
    if (scenario === 'network-once' && runs <= 1) {
      process.stderr.write('ERROR: [youtube] abc: Unable to download webpage: <urlopen error [Errno 101] Network is unreachable>\n');
      process.exit(1);
    }
  }
  if (scenario === 'echo-argv') {
    process.stdout.write(`${JSON.stringify({ title: 'argv echo', duration: 1, id: 'argvecho001', formats: [], argv: args })}\n`);
    process.exit(0);
  }
  if (scenario === 'jsless') {
    // Verbatim shape of the two lines yt-dlp 2026.11.23 emits in this situation.
    process.stderr.write(
      'WARNING: [youtube] No supported JavaScript runtime could be found. Only deno is enabled by default; '
      + 'to use another runtime add  --js-runtimes RUNTIME[:PATH]  to your command/config. YouTube extraction '
      + 'without a JS runtime has been deprecated, and some formats may be missing.\n',
    );
    process.stderr.write('ERROR: [youtube] abc: No video formats found!\n');
    process.exit(1);
  }
  if (scenario === 'slow-dump') {
    // Never answers: used to verify discovery timeout handling.
    setInterval(() => {}, 1_000);
    await new Promise(() => {});
  }
  if (scenario === 'no-formats') {
    process.stderr.write('ERROR: [youtube] abc: No video formats found!\n');
    process.exit(1);
  }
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
  const premiumOnly = scenario === 'premium';
  const premiumFormats = [
    { format_id: '616', ext: 'webm', vcodec: 'vp09.00.40.08', acodec: 'none', width: 1920, height: 1080, fps: 30, filesize: 1048576, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=616' },
    { format_id: '139-drc', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 48, filesize: 65536, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=139-drc' },
  ];
  const payload = {
    id: 'fakeid00001',
    title: 'Fake fixture video',
    uploader: 'Fake Channel',
    // The premium scenario serves the 3-second fixture files, so its metadata must match them or
    // the duration check would (correctly) fail.
    duration: premiumOnly ? 3 : 12,
    thumbnail: 'https://i.ytimg.com/vi/fakeid00001/hqdefault.jpg',
    formats: (premiumOnly ? [] : [
      { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', width: 1920, height: 1080, fps: 30, filesize: 1048576, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=137' },
      { format_id: '136', ext: 'mp4', vcodec: 'avc1.4d401f', acodec: 'none', width: 1280, height: 720, fps: 30, filesize_approx: 524288, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=136' },
      { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, filesize: 131072, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=140' },
      // YouTube's "Premium" ladder exposes odd ids: 616 (1080p video-only) and 139-drc
      // (48 kbps DRC audio). They exist to keep the selector parser honest about hyphens.
      { format_id: '616', ext: 'webm', vcodec: 'vp09.00.40.08', acodec: 'none', width: 1920, height: 1080, fps: 30, filesize: 1048576, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=616' },
      { format_id: '139-drc', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 48, filesize: 65536, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=139-drc' },
      { format_id: '18', ext: 'mp4', vcodec: 'avc1.42001E', acodec: 'mp4a.40.2', width: 640, height: 360, fps: 30, url: 'https://rr1---sn-fake.googlevideo.com/videoplayback?id=18' },
      { format_id: 'sb0', ext: 'mhtml', format_note: 'storyboard', vcodec: 'none', acodec: 'none', url: null },
    ]).concat(premiumOnly ? premiumFormats : []),
  };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  process.exit(0);
}

if (args.includes('-f')) {
  const selector = args[args.indexOf('-f') + 1] ?? '';
  const templateArg = args[args.indexOf('-o') + 1] ?? '';
  // Write believable bytes for the selector so the real pipeline (probe → plan → merge) runs.
  const audioOnly = /^(139|140|251)/.test(selector);
  const extension = audioOnly ? 'm4a' : 'mp4';
  const outputPath = templateArg.replace('%(ext)s', extension);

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
    const fixtures = path.join(import.meta.dirname);
    const source = audioOnly ? 'sample-audio.m4a' : 'sample-av.mp4';
    fs.writeFileSync(outputPath, fs.readFileSync(path.join(fixtures, source)));
    process.exit(0);
  }
} else {
  process.stderr.write('ERROR: fake yt-dlp received unsupported arguments\n');
  process.exit(2);
}
