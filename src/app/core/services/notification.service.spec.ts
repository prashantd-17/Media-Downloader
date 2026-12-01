import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { NotificationService } from './notification.service';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('NotificationService', () => {
  let service: NotificationService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(NotificationService);
  });

  it('starts empty', () => {
    expect(service.toasts()).toEqual([]);
  });

  it('appends toasts with kind and detail', () => {
    service.success('Inspected', '2 formats');
    const [toast] = service.toasts();
    expect(toast.kind).toBe('success');
    expect(toast.message).toBe('Inspected');
    expect(toast.detail).toBe('2 formats');
  });

  it('keeps at most four toasts so the view never floods', () => {
    for (let index = 0; index < 6; index += 1) service.info(`message ${index}`, undefined);
    expect(service.toasts()).toHaveLength(4);
    expect(service.toasts().at(-1)?.message).toBe('message 5');
  });

  it('dismisses a toast by id', () => {
    const id = service.error('Boom');
    expect(service.toasts()).toHaveLength(1);
    service.dismiss(id);
    expect(service.toasts()).toHaveLength(0);
  });

  it('auto-dismisses after the configured duration', async () => {
    service.show('Temporary', 'info', { durationMs: 10 });
    expect(service.toasts()).toHaveLength(1);
    await wait(40);
    expect(service.toasts()).toHaveLength(0);
  });

  it('keeps a toast when the duration is zero', async () => {
    service.show('Sticky', 'error', { durationMs: 0 });
    await wait(30);
    expect(service.toasts()).toHaveLength(1);
  });

  it('clears every toast, including pending timers', async () => {
    service.show('one', 'info', { durationMs: 10 });
    service.show('two', 'info', { durationMs: 10 });
    service.clear();
    await wait(30);
    expect(service.toasts()).toEqual([]);
  });
});
