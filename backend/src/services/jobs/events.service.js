import { EventEmitter } from 'node:events';
import { toPublicJob } from './job.store.js';

/**
 * Per-job event fan-out for Server-Sent Events.
 *
 * A job's last event is retained so a client that connects late still gets the current state
 * instead of a blank panel. No event is ever emitted that is not derived from real job state.
 */
export class JobEvents {
  constructor({ logger, maxListeners = 50 } = {}) {
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(maxListeners);
    this.logger = logger;
    this.lastEvents = new Map();
  }

  publish(job, { type = 'state' } = {}) {
    if (!job) return;
    const payload = { type, job: toPublicJob(job), at: new Date().toISOString() };
    this.lastEvents.set(job.id, payload);
    if (this.lastEvents.size > 500) {
      const oldest = this.lastEvents.keys().next().value;
      this.lastEvents.delete(oldest);
    }
    this.emitter.emit(job.id, payload);
  }

  /** @returns {{ last: object|null, unsubscribe: () => void }} */
  subscribe(jobId, listener) {
    this.emitter.on(jobId, listener);
    return {
      last: this.lastEvents.get(jobId) ?? null,
      unsubscribe: () => this.emitter.off(jobId, listener),
    };
  }

  clear(jobId) {
    this.lastEvents.delete(jobId);
  }

  listenerCount(jobId) {
    return this.emitter.listenerCount(jobId);
  }
}
