// The in-repo alternative: the schema as one constant, its row types, and a diff that only adds.
type Column = { type: "TEXT" | "INTEGER"; notNull?: true; primaryKey?: true };
type Table = { columns: Record<string, Column>; constraints?: string[] };
export type Schema = Record<string, Table>;

export const schema = {
  orders: {
    columns: {
      order_id: { type: "TEXT", primaryKey: true },
      repo: { type: "TEXT", notNull: true },
      state: { type: "TEXT", notNull: true },
    },
  },
  home_patches: {
    columns: {
      order_id: { type: "TEXT", primaryKey: true },
      base_commit: { type: "TEXT", notNull: true },
      patch_path: { type: "TEXT" },
    },
    constraints: ["FOREIGN KEY (order_id) REFERENCES orders"],
  },
} as const satisfies Schema;

type Value<C> = C extends { type: "INTEGER" } ? number : string;
export type Row<T extends keyof typeof schema> = {
  -readonly [K in keyof (typeof schema)[T]["columns"]]:
    (typeof schema)[T]["columns"][K] extends { notNull: true } | { primaryKey: true }
      ? Value<(typeof schema)[T]["columns"][K]>
      : Value<(typeof schema)[T]["columns"][K]> | null;
};

const columnSql = (name: string, { type, notNull, primaryKey }: Column) =>
  `${name} ${type}${primaryKey ? " PRIMARY KEY" : ""}${notNull ? " NOT NULL" : ""}`;

/** The SQL from `before` to `after`. Anything but a new table or a new nullable column is refused, not guessed. */
export function diff(before: Schema, after: Schema): string[] {
  const gone = Object.keys(before).find((name) => !after[name]);
  if (gone) throw new Error(`table ${gone} was removed: write this migration by hand`);
  return Object.entries(after).flatMap(([table, { columns, constraints = [] }]) => {
    const old = before[table];
    if (!old) {
      const parts = [...Object.entries(columns).map(([name, column]) => columnSql(name, column)), ...constraints];
      return [`CREATE TABLE ${table} (${parts.join(", ")});`];
    }
    const changed = Object.keys(old.columns).some((name) => JSON.stringify(old.columns[name]) !== JSON.stringify(columns[name]));
    if (changed || JSON.stringify(old.constraints ?? []) !== JSON.stringify(constraints)) {
      throw new Error(`table ${table} changed: write this migration by hand`);
    }
    return Object.entries(columns).filter(([name]) => !old.columns[name]).map(([name, column]) => {
      if (column.notNull || column.primaryKey) throw new Error(`column ${table}.${name} cannot be added`);
      return `ALTER TABLE ${table} ADD COLUMN ${columnSql(name, column)};`;
    });
  });
}

/** Never called: the only typing this gives is of rows. Queries stay strings, so a wrong column in one compiles. */
export function typed(db: import("node:sqlite").DatabaseSync) {
  const row = db.prepare("SELECT no_such_column FROM home_patches").get() as Row<"home_patches"> | undefined;
  // @ts-expect-error a field that the row does not have
  row?.patchPath;
  return row;
}
