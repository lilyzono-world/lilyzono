/** One inference at a time, no queue of frames. An obsolete task may still be
 * releasing its worker when the next stable frame arrives. */
export class WindowFrames {
  private active?: AbortController;
  private changedAt?: number;
  private submitted = false;

  reset(): void {
    this.active?.abort();
    this.changedAt = undefined;
    this.submitted = false;
  }

  sample(changed: boolean, now: number): AbortSignal | undefined {
    if (changed || this.changedAt === undefined) {
      this.reset();
      this.changedAt = now;
    }
    if (this.active || this.submitted || now - this.changedAt < 240) return;
    this.active = new AbortController();
    this.submitted = true;
    return this.active.signal;
  }

  finish(signal: AbortSignal): void {
    if (this.active?.signal === signal) this.active = undefined;
  }
}
