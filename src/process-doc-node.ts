import "dotenv/config";
import express, { type ErrorRequestHandler, type Request } from "express";
import multer from "multer";
import { pathToFileURL } from "node:url";
import * as mupdf from "mupdf";
import {
  createGroundingArtifact,
  createGroundingResults,
} from "./helpers.ts";
import { logger, throwLoggedError } from "./logger.ts";
import type { GroundingResults } from "./types.ts";

const routePath = "/grounding-artifact";
const upload = multer({ storage: multer.memoryStorage() });

export const app = express();

app.post(
  routePath,
  authenticate,
  parseMultipartForm,
  async (request, response) => {
    const file = request.file;
    if (!file || file.size === 0) {
      response.status(400).json({
        error: 'Form field "file" must contain a non-empty document.',
      });
      return;
    }

    let pageNumber: number;
    let applicationId: string | undefined;
    let results: GroundingResults;
    try {
      pageNumber = parsePageNumber(request.body.pageNumber);
      applicationId = parseApplicationId(request.body.applicationId);
      const extractionMetadata = parseJsonObject(
        request.body.extraction_metadata,
        "extraction_metadata",
      );
      const grounding = parseJsonObject(request.body.grounding, "grounding");
      results = createGroundingResults(extractionMetadata, grounding);
    } catch (error) {
      response
        .status(400)
        .json({ error: errorMessage(error, "Invalid grounding form fields.") });
      return;
    }

    try {
      const document = mupdf.Document.openDocument(
        file.buffer,
        file.mimetype || file.originalname,
      );
      const isPdf =
        file.mimetype === "application/pdf" ||
        file.originalname.toLowerCase().endsWith(".pdf");
      const artifact = await createGroundingArtifact({
        documentName: file.originalname,
        ...(applicationId ? { applicationId } : {}),
        document,
        pageNumber,
        scaleFactor: isPdf ? 150 / 72 : 1,
        results,
      });

      response
        .status(200)
        .type(artifact.mimeType)
        .attachment(artifact.name.replaceAll('"', "_"))
        .send(artifact.data);
    } catch (error) {
      logger.error("Node grounding artifact rendering failed", error);
      response.status(422).json({
        error: errorMessage(error, "Could not generate the grounding image."),
      });
    }
  },
);

app.all(routePath, (_request, response) => {
  response
    .set("Allow", "POST")
    .status(405)
    .json({ error: "Method not allowed." });
});

app.use((_request, response) => {
  response.status(404).json({ error: "Not found." });
});

const handleServerError: ErrorRequestHandler = (
  error,
  _request,
  response,
  _next,
) => {
  logger.error("Node endpoint request failed", error);
  response.status(500).json({ error: "Internal server error." });
};

app.use(handleServerError);

function authenticate(
  request: Request,
  response: express.Response,
  next: express.NextFunction,
): void {
  const token = process.env.PROCESS_DOC_API_TOKEN;
  if (!token) {
    response
      .status(500)
      .json({ error: "PROCESS_DOC_API_TOKEN is not configured." });
    return;
  }
  if (request.headers.authorization !== `Bearer ${token}`) {
    response.status(401).json({ error: "Unauthorized." });
    return;
  }
  next();
}

function parseMultipartForm(
  request: Request,
  response: express.Response,
  next: express.NextFunction,
): void {
  upload.single("file")(request, response, (error: unknown) => {
    if (!error) {
      next();
      return;
    }

    logger.warn("Invalid multipart grounding artifact request");
    const status =
      error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE"
        ? 413
        : 400;
    response
      .status(status)
      .json({ error: errorMessage(error, "Invalid multipart form data.") });
  });
}

function parsePageNumber(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throwLoggedError('"pageNumber" must be a positive whole number.');
  }
  return Number(value);
}

function parseJsonObject(
  value: unknown,
  fieldName: string,
): Record<string, unknown> {
  if (typeof value !== "string") {
    throwLoggedError(`"${fieldName}" must contain JSON.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throwLoggedError(`"${fieldName}" must contain valid JSON.`, error);
  }
  if (!isRecord(parsed)) {
    throwLoggedError(`"${fieldName}" must be a JSON object.`);
  }

  return parsed;
}

function parseApplicationId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") {
    throwLoggedError('"applicationId" must be a string when provided.');
  }
  return value.trim() || undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function startServer(): void {
  const port = Number(process.env.PORT ?? 8788);
  app.listen(port, () => {
    logger.info(
      `Node grounding endpoint listening on http://localhost:${port}`,
    );
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  startServer();
}
