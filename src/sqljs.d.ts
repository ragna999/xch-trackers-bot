declare module "sql.js" {
  export type SqlJsStatic = {
    Database: new (data?: Uint8Array) => Database;
  };

  export type Statement = {
    bind(params?: Array<string | number | null>): void;
    step(): boolean;
    getAsObject(): Record<string, unknown>;
    free(): void;
  };

  export type Database = {
    exec(sql: string): void;
    prepare(sql: string): Statement;
    export(): Uint8Array;
    close(): void;
  };

  export default function initSqlJs(options?: {
    locateFile?: (file: string) => string;
  }): Promise<SqlJsStatic>;
}
