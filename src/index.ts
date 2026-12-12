
import "dotenv/config";
import { pathToFileURL } from "node:url";
import { startServer } from "./process-doc-node.ts";
import { logger } from "./logger.ts";

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  logger.info("Starting process-doc server...");
  startServer();
}
