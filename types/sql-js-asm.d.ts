declare module 'sql.js/dist/sql-asm.js' {
  const initSqlJs: (config?: Record<string, unknown>) => Promise<{
    Database: new (data?: Uint8Array) => {
      run(sql: string, params?: unknown[]): unknown;
      prepare(sql: string): {
        bind(params: unknown[]): boolean;
        step(): boolean;
        getAsObject(): Record<string, unknown>;
        free(): void;
      };
      getRowsModified(): number;
      close(): void;
      export(): Uint8Array;
    };
  }>;
  export default initSqlJs;
}
