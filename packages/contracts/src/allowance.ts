/** The subscription's allowance (ADR 0059). */
export type AllowanceWindow = {
  window: "session" | "weekly_all" | "weekly_scoped";
  /** The one model the window applies to; null for the whole account. */
  model: string | null;
  usedPercent: number;
  resetsAt: string | null;
};

export type AllowanceReading = { readAt: string; windows: AllowanceWindow[] };

export type AllowanceHold = {
  window: AllowanceWindow["window"];
  model: AllowanceWindow["model"];
  since: string;
  until: string | null;
};

export type AccountAllowance = {
  probe?: { startedAt: string; endedAt: string | null };
  reading?: AllowanceReading;
  holds: AllowanceHold[];
};

/** `allowance.json`; `claude` is keyed by the account's name in the user config. */
export type AllowanceFile = { version: 1; claude: Record<string, AccountAllowance> };

export type AllowanceVerdict = {
  level: "open" | "slow" | "hold";
  window?: AllowanceWindow["window"];
  model?: AllowanceWindow["model"];
  until?: string | null;
};
