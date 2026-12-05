/**
 * The image renders of one process, at most `size` at once; the rest wait in order. Each
 * render already runs on several of libvips's threads, so a few at a time keep the CPU and
 * memory of a burst of first requests in bounds.
 */
export class RenderSlots {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly size: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running < this.size) this.running++;
    // A finished render hands its slot straight on.
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
