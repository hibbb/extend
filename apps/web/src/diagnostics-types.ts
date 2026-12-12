export type DiagnosticFailure = {
  path: number[];
  kind: 'ens-probe' | 'other';
  error: string;
  from?: string;
  to?: string;
};

export type TransactionDiagnostics =
  | { status: 'checked'; failures: DiagnosticFailure[]; outsideFailures: number }
  | { status: 'unavailable' };
