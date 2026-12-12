import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { createCanvas, loadImage } from "canvas";
import * as mupdf from "mupdf";
import { throwLoggedError } from "./logger.ts";
import type {
  Box,
  Entry,
  GroundedBlock,
  GroundingArtifact,
  GroundingResults,
  Leaf,
  Location,
  PageLabel,
  Range,
} from "./types.ts";

/**
 * Walks extraction metadata and its matching grounding data in parallel.
 *
 * @param metadata Extracted values and their character ranges; its shape may
 *   contain nested objects and arrays.
 * @param grounding Grounding blocks with the same nested shape as metadata.
 * @param path Current field path, built as nested keys and array indexes are
 *   visited.
 * @returns One tuple per extracted leaf: its field path, leaf data, and
 *   matching grounding blocks (or null when no blocks exist).
 */
export function* iterFields(
  metadata: unknown,
  grounding: unknown,
  path = "",
): Generator<[string, Leaf, GroundedBlock[] | null]> {
  // Arrays in the metadata and grounding data correspond by array index.
  if (Array.isArray(metadata)) {
    const groundingItems = Array.isArray(grounding) ? grounding : [];
    for (let i = 0; i < metadata.length; i++) {
      yield* iterFields(metadata[i], groundingItems[i], `${path}[${i}]`);
    }
    return;
  }

  // Ignore non-object values and objects that are not extracted-value leaves.
  if (!isRecord(metadata)) return;

  if (isLeaf(metadata)) {
    yield [path, metadata, readGroundedBlocks(grounding)];
    return;
  }

  // For a nested object, follow each metadata key into the matching grounding
  // object and extend the path (for example, "address.city").
  for (const [key, child] of Object.entries(metadata)) {
    const groundingChild = isRecord(grounding) ? grounding[key] : undefined;
    yield* iterFields(child, groundingChild, path ? `${path}.${key}` : key);
  }
}

/**
 * Tests whether two character ranges intersect. Ranges that only touch at an
 * endpoint are not considered overlapping.
 *
 * @param entry A character range from a grounding entry.
 * @param sourceRange The extracted field's character range.
 * @returns True when the ranges share at least one character.
 */
export function overlaps(entry: Entry, sourceRange: Range): boolean {
  return (
    entry.range.start < sourceRange.end && entry.range.end > sourceRange.start
  );
}

/**
 * Finds the document location whose grounding text overlaps an extracted
 * field's character range.
 *
 * @param blocks Grounding blocks associated with the extracted field.
 * @param sourceRange The field's character range in the parsed document text.
 * @returns A location containing the page, combined bounding box, and matching
 *   block IDs, or null if no suitable block is found.
 */
export function locate(
  blocks: GroundedBlock[],
  sourceRange: Range,
): Location | null {
  // Keep blocks whose text ranges intersect the extracted field's range.
  const overlapping = blocks.filter((block) =>
    overlaps(block.grounding, sourceRange),
  );

  // When both a parent and its child match, use the child block rather than
  // the broader parent block.
  const parentIds = new Set(overlapping.map((block) => block.parent_id));
  const inRange = overlapping.filter((block) => !parentIds.has(block.block_id));
  if (inRange.length === 0) return null;

  // Prefer precise atomic boxes when available; otherwise use the block's
  // overall box.
  const entries = inRange.flatMap((block) => {
    const matches = (block.atomic_grounding ?? []).filter((entry) =>
      overlaps(entry, sourceRange),
    );
    return matches.length ? matches : [block.grounding];
  });
  const firstEntry = entries[0];
  if (!firstEntry) return null;

  // A single returned location represents one page. Combine all matching boxes
  // on the first matched page into one enclosing rectangle.
  const page = firstEntry.page;
  const boxes = entries
    .filter((entry) => entry.page === page)
    .map((entry) => entry.box);
  if (boxes.length === 0) return null;

  return {
    page,
    box: {
      xmin: Math.min(...boxes.map((box) => box.xmin)),
      ymin: Math.min(...boxes.map((box) => box.ymin)),
      xmax: Math.max(...boxes.map((box) => box.xmax)),
      ymax: Math.max(...boxes.map((box) => box.ymax)),
    },
    block_ids: inRange
      .filter((block) => block.grounding.page === page)
      .map((block) => block.block_id),
  };
}

/**
 * Converts extracted metadata and LandingAI grounding data into a field-keyed
 * result object.
 *
 * @param metadata Extraction metadata containing values and text ranges.
 * @param grounding Grounding data aligned to the metadata's nested structure.
 * @returns An object keyed by field path. Each field contains its extracted
 *   value and the document locations found for its ranges.
 */
export function createGroundingResults(
  metadata: unknown,
  grounding: unknown,
): GroundingResults {
  const results: GroundingResults = {};

  // Resolve each extracted leaf independently so a field can have multiple
  // text ranges and therefore multiple document locations.
  for (const [field, leaf, blocks] of iterFields(metadata, grounding)) {
    const locations: Location[] = [];
    for (const sourceRange of leaf.ranges ?? []) {
      if (!blocks) continue;
      const location = locate(blocks, sourceRange);
      if (location) locations.push(location);
    }
    results[field] = { value: leaf.value, locations };
  }

  return results;
}

/**
 * Renders a rectangular region of one document page as PNG bytes.
 *
 * @param document The opened MuPDF document to render.
 * @param pageNumber The page number using human-friendly, one-based numbering.
 * @param box A normalized rectangle (0 to 1) relative to the full page.
 * @param scaleFactor Render scale; values above 1 produce a larger image.
 * @returns PNG image bytes for the requested region.
 */
export function renderPng(
  document: mupdf.Document,
  pageNumber: number,
  box: Box,
  scaleFactor: number,
): Uint8Array {
  // MuPDF indexes pages from zero, while the rest of this helper uses page
  // numbers starting at one.
  const page = document.loadPage(pageNumber - 1);
  const bounds = page.getBounds();
  const fullWidth = Math.round((bounds[2] - bounds[0]) * scaleFactor);
  const fullHeight = Math.round((bounds[3] - bounds[1]) * scaleFactor);

  // Convert the normalized box into pixel coordinates for the requested scale.
  const pixmap = new mupdf.Pixmap(
    mupdf.ColorSpace.DeviceRGB,
    [
      Math.round(box.xmin * fullWidth),
      Math.round(box.ymin * fullHeight),
      Math.round(box.xmax * fullWidth),
      Math.round(box.ymax * fullHeight),
    ],
    false,
  );
  pixmap.clear(255);

  // Draw the page into the pixmap and encode the resulting pixels as PNG.
  const device = new mupdf.DrawDevice(
    mupdf.Matrix.scale(scaleFactor, scaleFactor),
    pixmap,
  );
  page.run(device, mupdf.Matrix.identity);
  device.close();
  return pixmap.asPNG();
}

/**
 * Renders a full page and overlays a red box and label for each grounded field.
 *
 * @param document The opened MuPDF document to render.
 * @param pageNumber The one-based page number to draw.
 * @param labels Labels and normalized boxes to overlay on that page.
 * @param scaleFactor Render scale passed through to renderPng.
 * @returns The annotated page encoded as a PNG buffer.
 */
export async function drawLocations(
  document: mupdf.Document,
  pageNumber: number,
  labels: PageLabel[],
  scaleFactor: number,
): Promise<Buffer> {
  const image = await loadImage(
    Buffer.from(renderPng(document, pageNumber, FULL_PAGE, scaleFactor)),
  );
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  ctx.font = "12px sans-serif";

  // Convert each normalized box to pixels, draw its outline, then place the
  // field label just above the box (or at the top edge if there is no space).
  for (const { label, box } of labels) {
    const x1 = Math.floor(box.xmin * image.width);
    const y1 = Math.floor(box.ymin * image.height);
    const x2 = Math.floor(box.xmax * image.width);
    const y2 = Math.floor(box.ymax * image.height);
    ctx.strokeStyle = "rgb(220, 53, 69)";
    ctx.lineWidth = 3;
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    const labelY = Math.max(0, y1 - 20);
    ctx.fillStyle = "rgb(220, 53, 69)";
    ctx.fillRect(x1, labelY, label.length * 8, 20);
    ctx.fillStyle = "white";
    ctx.fillText(label, x1 + 2, labelY + 14);
  }

  return canvas.toBuffer("image/png");
}

/**
 * Renders the annotated page as an in-memory PNG artifact for upload.
 *
 * @param options Application/document naming details, opened source document,
 *   page to annotate, render scale, and field-to-location results.
 * @returns A filename, PNG MIME type, and image buffer ready to send to Drive.
 */
export async function createGroundingArtifact(options: {
  applicationId?: string;
  documentName: string;
  document: mupdf.Document;
  pageNumber: number;
  scaleFactor: number;
  results: GroundingResults;
}): Promise<GroundingArtifact> {
  const {
    applicationId,
    documentName,
    document,
    pageNumber,
    scaleFactor,
    results,
  } = options;

  const documentBaseName = basename(documentName, extname(documentName));
  const outputBaseName = safeFileName(
    applicationId?.trim()
      ? `${applicationId.trim()}_${documentBaseName}`
      : documentBaseName,
  );
  const labels: PageLabel[] = Object.entries(results).flatMap(
    ([field, result]) =>
      result.locations
        .filter((location) => location.page === pageNumber)
        .map((location, index) => ({
          label: `${field} #${index + 1}`,
          box: location.box,
        })),
  );

  return {
    name: `${outputBaseName}_grounding.png`,
    mimeType: "image/png",
    data: await drawLocations(document, pageNumber, labels, scaleFactor),
  };
}

/**
 * Saves the annotated image to disk for debugging; normal processing should
 * use createGroundingArtifact() and keep the PNG in memory.
 *
 * @param options Output folder, application/document naming details, opened
 *   source document, page to annotate, render scale, and field locations.
 * @returns The path to the saved PNG image.
 */
export async function saveGroundingArtifacts(options: {
  outputDir: string;
  applicationId?: string;
  documentName: string;
  document: mupdf.Document;
  pageNumber: number;
  scaleFactor: number;
  results: GroundingResults;
}): Promise<string> {
  const { outputDir, ...artifactOptions } = options;
  const artifact = await createGroundingArtifact(artifactOptions);
  await mkdir(outputDir, { recursive: true });

  const imagePath = join(outputDir, artifact.name);
  await writeFile(imagePath, artifact.data);
  return imagePath;
}

/** Checks whether an unknown value is a non-null object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates the numeric start and end offsets used for text ranges. */
function isRange(value: unknown): value is Range {
  return (
    isRecord(value) &&
    typeof value.start === "number" &&
    Number.isInteger(value.start) &&
    value.start >= 0 &&
    typeof value.end === "number" &&
    Number.isInteger(value.end) &&
    value.end >= value.start
  );
}

/** Validates the page, text range, and bounding box in a grounding entry. */
function isEntry(value: unknown): value is Entry {
  return (
    isRecord(value) &&
    typeof value.page === "number" &&
    Number.isInteger(value.page) &&
    value.page > 0 &&
    isRange(value.range) &&
    isBox(value.box)
  );
}

/** Validates a bounding box whose coordinates are numeric. */
function isBox(value: unknown): value is Box {
  return (
    isRecord(value) &&
    typeof value.xmin === "number" &&
    Number.isFinite(value.xmin) &&
    value.xmin >= 0 &&
    typeof value.ymin === "number" &&
    Number.isFinite(value.ymin) &&
    value.ymin >= 0 &&
    typeof value.xmax === "number" &&
    Number.isFinite(value.xmax) &&
    value.xmax <= 1 &&
    typeof value.ymax === "number" &&
    Number.isFinite(value.ymax) &&
    value.ymax <= 1 &&
    value.xmin <= value.xmax &&
    value.ymin <= value.ymax
  );
}

/**
 * Identifies an extracted metadata leaf: it must have a value and either no
 * ranges or an array containing only valid ranges.
 */
function isLeaf(
  value: Record<string, unknown>,
): value is Record<string, unknown> & Leaf {
  return (
    "value" in value &&
    (value.ranges === undefined ||
      value.ranges === null ||
      (Array.isArray(value.ranges) && value.ranges.every(isRange)))
  );
}

/**
 * Converts a nullable grounding value into validated blocks.
 *
 * @param value The grounding data associated with one extracted field.
 * @returns null when the SDK provided no grounding data, otherwise the blocks.
 * @throws If the value exists but is not an array of valid grounding blocks.
 */
function readGroundedBlocks(value: unknown): GroundedBlock[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || !value.every(isGroundedBlock)) {
    const message = "Invalid grounding blocks returned for an extracted field.";
    throwLoggedError(message);
  }

  return value;
}

/** Validates the required and optional properties of one grounding block. */
function isGroundedBlock(value: unknown): value is GroundedBlock {
  return (
    isRecord(value) &&
    typeof value.block_id === "string" &&
    isEntry(value.grounding) &&
    (value.parent_id === undefined ||
      value.parent_id === null ||
      typeof value.parent_id === "string") &&
    (value.atomic_grounding === undefined ||
      value.atomic_grounding === null ||
      (Array.isArray(value.atomic_grounding) &&
        value.atomic_grounding.every(isEntry)))
  );
}

/**
 * Replaces filename characters that are invalid on common operating systems
 * and limits the resulting name's length.
 *
 * @param value The proposed filename or filename component.
 * @returns A safe, non-empty filename string.
 */
function safeFileName(value: string): string {
  const sanitized = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 120);
  return sanitized || "document";
}

// Normalized coordinates for the entire page; used to render the page without
// cropping before drawing grounding boxes on top.
const FULL_PAGE: Box = { xmin: 0, ymin: 0, xmax: 1, ymax: 1 };
