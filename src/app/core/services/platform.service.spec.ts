import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { PlatformService } from './platform.service';
import { MediaService } from './media.service';
import { MediaServiceStub } from '../../testing/test-doubles';
import { healthReport, capabilities } from '../../testing/fixtures';

describe('PlatformService', () => {
  let service: PlatformService;
  let media: MediaServiceStub;

  beforeEach(() => {
    media = new MediaServiceStub();
    TestBed.configureTestingModule({
      providers: [{ provide: MediaService, useValue: media }],
    });
    service = TestBed.inject(PlatformService);
  });

  it('loads the capability report from the API', () => {
    expect(service.health()).toBeNull();
    service.load();
    expect(media.healthCalls).toBe(1);
    expect(service.health()?.status).toBe('ok');
    expect(service.loading()).toBe(false);
    expect(service.failed()).toBe(false);
  });

  it('loads only once unless a refresh is forced', () => {
    service.load();
    service.load();
    expect(media.healthCalls).toBe(1);
    service.load(true);
    expect(media.healthCalls).toBe(2);
  });

  it('never surfaces internal fixture adapters as user-facing platforms', () => {
    media.healthResult = healthReport({
      providers: [capabilities(), capabilities({ platform: 'fixture', displayName: 'Fixture' })],
    });
    service.load(true);
    expect(service.providers().map((provider) => provider.platform)).toEqual(['youtube']);
  });

  it('exposes the engine state so the UI can warn when processing is unavailable', () => {
    service.load();
    expect(service.engineAvailable()).toBe(true);
    expect(service.status()).toBe('ok');
  });

  it('marks the load as failed when the API is unreachable', () => {
    media.healthResult = new Error('offline');
    service.load();
    expect(service.failed()).toBe(true);
    expect(service.health()).toBeNull();
  });

  it('resolves capabilities per platform', () => {
    service.load();
    expect(service.capabilitiesFor('youtube')?.download).toBe(true);
    expect(service.capabilitiesFor('instagram')?.download).toBe(false);
    expect(service.capabilitiesFor('vimeo')).toBeNull();
  });

  describe('detect', () => {
    it('recognizes YouTube hosts, including short and music URLs', () => {
      expect(service.detect('https://www.youtube.com/watch?v=abc')).toBe('youtube');
      expect(service.detect('https://youtu.be/abc')).toBe('youtube');
      expect(service.detect('https://music.youtube.com/watch?v=abc')).toBe('youtube');
    });

    it('recognizes Instagram hosts', () => {
      expect(service.detect('https://www.instagram.com/p/abc/')).toBe('instagram');
      expect(service.detect('https://instagram.com/reel/abc/')).toBe('instagram');
    });

    it('returns null for unknown or malformed input', () => {
      expect(service.detect('https://example.com/video')).toBeNull();
      expect(service.detect('not a url')).toBeNull();
      expect(service.detect('')).toBeNull();
    });

    it('is not fooled by look-alike domains', () => {
      expect(service.detect('https://youtube.com.evil.example/watch?v=abc')).toBeNull();
    });
  });
});
