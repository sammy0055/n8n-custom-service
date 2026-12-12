function formatError(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }

  if (typeof error === "string") {
    return error;
  }

  return "Unknown error";
}

const loggedErrors = new WeakSet<Error>();

export function throwLoggedError(
  message: string,
  error?: unknown,
): never {
  if (error instanceof Error && loggedErrors.has(error)) {
    throw error;
  }

  logger.error(message, error);
  if (error instanceof Error) {
    loggedErrors.add(error);
    throw error;
  }
  if (error !== undefined) throw error;

  const loggedError = new Error(message);
  loggedErrors.add(loggedError);
  throw loggedError;
}

export const logger = {
  info(message: string): void {
    console.info(`[INFO] ${message}`);
  },

  warn(message: string): void {
    console.warn(`[WARN] ${message}`);
  },

  error(message: string, error?: unknown): void {
    const formattedMessage = `[ERROR] ${message}`;
    if (error === undefined) {
      console.error(formattedMessage);
      return;
    }

    console.error(`${formattedMessage}: ${formatError(error)}`);
  },
};
