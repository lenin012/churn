export const RESPONSE_MS = 55_000;
export const TAIL_BYTES = 4096;

export class CheckProgress {
  name?: string;
  phase = "preparing or waiting";
  private tail = Buffer.alloc(0);
  private started: number;
  completed?: number;
  constructor(started: number) { this.started = started; }
  current(name: string) {
    this.name = name;
    this.phase = "preparing or waiting";
    this.tail = Buffer.alloc(0);
    this.completed = undefined;
  }
  output(chunk: Buffer) {
    this.tail = Buffer.from(chunk.length >= TAIL_BYTES ? chunk.subarray(-TAIL_BYTES) : Buffer.concat([this.tail, chunk]).subarray(-TAIL_BYTES));
  }
  render(now: number, args: unknown) {
    const name = this.name ? ` ${this.name}` : "";
    const count = this.completed === undefined ? "" : `; ${this.completed} files completed`;
    const output = this.tail.length ? `\nRecent output:\n${this.tail.toString()}` : "";
    return `Check${name}: ${this.phase}, ${Math.round((now - this.started) / 1000)} seconds elapsed${count}.${output}\nThis progress is neither a verdict nor a proof. Repeat churn_check with the same arguments ${JSON.stringify(args ?? {})} to collect the verdict.`;
  }
}
