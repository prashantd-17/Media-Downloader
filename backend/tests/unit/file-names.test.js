import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildOutputFileName,
  contentDisposition,
  contentTypeForFile,
  extensionFor,
  resolveInside,
  sanitizeBaseName,
} from '../../src/utils/file-names.js';
import * as files from '../../src/utils/file-names.js';

describe('file name safety', () => {
  it('strips path separators, control characters and escapes', () => {
    assert.equal(sanitizeBaseName('../../etc/passwd'), 'etc passwd');
    assert.equal(sanitizeBaseName('..\\..\\windows\\system32'), 'windows system32');
    assert.equal(sanitizeBaseName('nice\u0000title\u0007'), 'nice title');
    assert.equal(sanitizeBaseName('a/b/c'), 'a b c');
    assert.equal(sanitizeBaseName('  .hidden.  '), 'hidden');
  });

  it('never returns an empty name', () => {
    assert.equal(sanitizeBaseName(''), 'mediadock-media');
    assert.equal(sanitizeBaseName('///'), 'mediadock-media');
    assert.equal(sanitizeBaseName(null), 'mediadock-media');
    assert.equal(sanitizeBaseName('...'), 'mediadock-media');
  });

  it('avoids Windows reserved device names', () => {
    assert.equal(sanitizeBaseName('CON'), 'CON-media');
    assert.equal(sanitizeBaseName('nul'), 'nul-media');
  });

  it('truncates very long titles', () => {
    const long = 'x'.repeat(500);
    assert.equal([...sanitizeBaseName(long)].length, 80);
  });

  it('keeps unicode but removes combining marks', () => {
    assert.match(sanitizeBaseName('Café — Über'), /Cafe . Uber/);
  });
});

describe('resolveInside', () => {
  it('resolves nested paths inside the root', () => {
    assert.equal(resolveInside('/tmp/root', 'job_1', 'file.mp4'), '/tmp/root/job_1/file.mp4');
  });

  it('blocks traversal in any segment', () => {
    for (const segment of ['../evil', '..', '/etc/passwd', 'a/../../b']) {
      assert.throws(() => resolveInside('/tmp/root', segment), /escapes the storage root/);
    }
  });
});

describe('output naming', () => {
  it('builds a readable, sanitized file name', () => {
    const name = buildOutputFileName({ title: 'Big Buck Bunny: Official', quality: '1080p', extension: '.mp4' });
    assert.equal(name, 'Big Buck Bunny Official [1080p].mp4');
  });

  it('omits the quality tag when absent', () => {
    assert.equal(buildOutputFileName({ title: 'Clip', quality: null, extension: 'mp4' }), 'Clip.mp4');
  });

  it('maps containers to extensions', () => {
    assert.equal(extensionFor('mp4'), '.mp4');
    assert.equal(extensionFor('WEBM'), '.webm');
    assert.equal(extensionFor('exe'), '.mp4');
    assert.equal(extensionFor(null), '.mp4');
  });

  it('maps extensions to content types', () => {
    assert.equal(contentTypeForFile('/a/b.mp4'), 'video/mp4');
    assert.equal(contentTypeForFile('/a/b.m4a'), 'audio/mp4');
    assert.equal(contentTypeForFile('/a/b.unknown'), 'application/octet-stream');
  });

  it('produces an RFC 6266 content disposition', () => {
    const header = contentDisposition('Café [1080p].mp4');
    assert.match(header, /^attachment; filename="[^"]+"; filename\*=UTF-8''/);
    assert.match(header, /Caf%C3%A9%20%5B1080p%5D\.mp4/);
  });
});

describe('module surface', () => {
  it('exposes the storage root guard and no raw path join helper', () => {
    assert.equal(typeof files.resolveInside, 'function');
    assert.deepEqual(Object.keys(files).sort(), [
      'buildOutputFileName',
      'contentDisposition',
      'contentTypeForFile',
      'extensionFor',
      'resolveInside',
      'sanitizeBaseName',
    ]);
  });
});
