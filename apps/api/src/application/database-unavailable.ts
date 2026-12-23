/** The database did not answer in time. The message stays free of driver details. */
export class DatabaseUnavailable extends Error {
  constructor(cause?: unknown) {
    super("The database is unavailable.", { cause });
    this.name = "DatabaseUnavailable";
  }
}
