export type ReportErrorCode = "unsupported_dataset_version" | "invalid_dataset" | "amount_out_of_range" | "report_too_large";

export class ReportError extends Error {
  readonly code: ReportErrorCode;

  constructor(code: ReportErrorCode, message: string) {
    super(message);
    this.name = "ReportError";
    this.code = code;
  }
}
