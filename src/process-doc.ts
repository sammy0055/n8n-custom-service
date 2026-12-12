import { Jimp, JimpMime } from "jimp";
import { throwLoggedError } from "./logger.ts";
import type { GroundingResults, Location } from "./types.ts";

interface Env {
  PROCESS_DOC_API_TOKEN: string;
}

const routePath = "/grounding-artifact";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== routePath) {
      return jsonResponse({ error: "Not found." }, 404);
    }

    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed." }, 405, {
        Allow: "POST",
      });
    }

    if (!env.PROCESS_DOC_API_TOKEN) {
      return jsonResponse({ error: "Endpoint is not configured." }, 500);
    }

    if (
      request.headers.get("authorization") !==
      `Bearer ${env.PROCESS_DOC_API_TOKEN}`
    ) {
      return jsonResponse({ error: "Unauthorized." }, 401);
    }

    let file: File;
    let pageNumber: number;
    let groundingResults: GroundingResults;
    try {
      const form = await request.formData();
      const formFile = form.get("file");
      if (!(formFile instanceof File) || formFile.size === 0) {
        return jsonResponse(
          { error: 'Form field "file" must contain a non-empty image file.' },
          400,
        );
      }

      file = formFile;
      pageNumber = parsePageNumber(form.get("pageNumber"));
      groundingResults = parseGroundingResults(form.get("groundingResult"));
    } catch (error) {
      return jsonResponse(
        { error: errorMessage(error, "Invalid multipart form data.") },
        400,
      );
    }

    if (pageNumber !== 1) {
      return jsonResponse(
        {
          error:
            "The Cloudflare endpoint supports single-page image files; pageNumber must be 1.",
        },
        400,
      );
    }

    if (!getImageMimeType(file)) {
      return jsonResponse(
        {
          error:
            "The Cloudflare endpoint supports PNG and JPEG files only. Use the Node endpoint for PDFs.",
        },
        415,
      );
    }

    try {
      const image = await Jimp.read(new Uint8Array(await file.arrayBuffer()));
      drawGroundingLocations(image, pageNumber, groundingResults);
      const png = await image.getBuffer(JimpMime.png);
      const outputName = groundingFileName(file.name);
      return new Response(Uint8Array.from(png), {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Content-Disposition": `attachment; filename="${outputName}"`,
        },
      });
    } catch (error) {
      console.error("Grounding artifact rendering failed", error);
      return jsonResponse(
        { error: "The uploaded image could not be decoded or rendered." },
        422,
      );
    }
  },
};

function parsePageNumber(value: FormDataEntryValue | null): number {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throwLoggedError('"pageNumber" must be a positive whole number.');
  }
  return Number(value);
}

function parseGroundingResults(
  value: FormDataEntryValue | null,
): GroundingResults {
  if (typeof value !== "string") {
    throwLoggedError('"groundingResult" must contain JSON.');
  }

  const parsed: unknown = JSON.parse(value);
  if (!isRecord(parsed)) {
    throwLoggedError('"groundingResult" must be a JSON object keyed by field.');
  }

  const results: GroundingResults = {};
  for (const [field, result] of Object.entries(parsed)) {
    if (!isRecord(result) || !Array.isArray(result.locations)) {
      throwLoggedError(`Grounding result for "${field}" has an invalid shape.`);
    }

    const locations: Location[] = result.locations.map((location) => {
      if (!isRecord(location) || !isRecord(location.box)) {
        throwLoggedError(
          `Grounding location for "${field}" has an invalid shape.`,
        );
      }

      const { page, box, block_ids } = location;
      if (
        typeof page !== "number" ||
        !Number.isInteger(page) ||
        typeof box.xmin !== "number" ||
        typeof box.ymin !== "number" ||
        typeof box.xmax !== "number" ||
        typeof box.ymax !== "number" ||
        ![box.xmin, box.ymin, box.xmax, box.ymax].every(
          (coordinate) => coordinate >= 0 && coordinate <= 1,
        ) ||
        box.xmin > box.xmax ||
        box.ymin > box.ymax ||
        !Array.isArray(block_ids) ||
        !block_ids.every((id) => typeof id === "string")
      ) {
        throwLoggedError(
          `Grounding location for "${field}" has invalid values.`,
        );
      }

      return {
        page,
        box: {
          xmin: box.xmin,
          ymin: box.ymin,
          xmax: box.xmax,
          ymax: box.ymax,
        },
        block_ids,
      };
    });

    results[field] = { value: result.value, locations };
  }

  return results;
}

function drawGroundingLocations(
  image: InstanceType<typeof Jimp>,
  pageNumber: number,
  results: GroundingResults,
): void {
  for (const [field, result] of Object.entries(results)) {
    const pageLocations = result.locations.filter(
      (location) => location.page === pageNumber,
    );

    for (const [index, location] of pageLocations.entries()) {
      const x1 = Math.floor(location.box.xmin * image.width);
      const y1 = Math.floor(location.box.ymin * image.height);
      const x2 = Math.floor(location.box.xmax * image.width);
      const y2 = Math.floor(location.box.ymax * image.height);
      const label = `${field} #${index + 1}`;
      const labelY = Math.max(0, y1 - 20);

      drawOutlineRect(
        image,
        x1,
        y1,
        x2 - x1,
        y2 - y1,
        3,
        0xdc3545ff,
      );
      const labelWidth = Math.min(label.length * 8, image.width - x1);
      drawSolidRect(image, x1, labelY, labelWidth, 20, 0xdc3545ff);
      drawBitmapText(image, label, x1 + 2, labelY + 5);
    }
  }
}

function drawOutlineRect(
  image: InstanceType<typeof Jimp>,
  x: number,
  y: number,
  width: number,
  height: number,
  thickness: number,
  color: number,
): void {
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(image.width - 1, x + width - 1);
  const bottom = Math.min(image.height - 1, y + height - 1);
  if (left > right || top > bottom) return;

  for (let offset = 0; offset < thickness; offset++) {
    for (let px = left; px <= right; px++) {
      if (top + offset <= bottom) image.setPixelColor(color, px, top + offset);
      if (bottom - offset >= top) {
        image.setPixelColor(color, px, bottom - offset);
      }
    }
    for (let py = top; py <= bottom; py++) {
      if (left + offset <= right) image.setPixelColor(color, left + offset, py);
      if (right - offset >= left) {
        image.setPixelColor(color, right - offset, py);
      }
    }
  }
}

function drawSolidRect(
  image: InstanceType<typeof Jimp>,
  x: number,
  y: number,
  width: number,
  height: number,
  color: number,
): void {
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(image.width - 1, x + width - 1);
  const bottom = Math.min(image.height - 1, y + height - 1);
  if (left > right || top > bottom) return;

  for (let py = top; py <= bottom; py++) {
    for (let px = left; px <= right; px++) {
      image.setPixelColor(color, px, py);
    }
  }
}

function drawBitmapText(
  image: InstanceType<typeof Jimp>,
  text: string,
  x: number,
  y: number,
): void {
  const glyphs: Record<string, string[]> = {
    A: ["010", "101", "111", "101", "101"],
    B: ["110", "101", "110", "101", "110"],
    C: ["011", "100", "100", "100", "011"],
    D: ["110", "101", "101", "101", "110"],
    E: ["111", "100", "110", "100", "111"],
    F: ["111", "100", "110", "100", "100"],
    G: ["011", "100", "101", "101", "011"],
    H: ["101", "101", "111", "101", "101"],
    I: ["111", "010", "010", "010", "111"],
    J: ["001", "001", "001", "101", "010"],
    K: ["101", "101", "110", "101", "101"],
    L: ["100", "100", "100", "100", "111"],
    M: ["101", "111", "111", "101", "101"],
    N: ["101", "111", "111", "111", "101"],
    O: ["010", "101", "101", "101", "010"],
    P: ["110", "101", "110", "100", "100"],
    Q: ["010", "101", "101", "011", "001"],
    R: ["110", "101", "110", "101", "101"],
    S: ["011", "100", "010", "001", "110"],
    T: ["111", "010", "010", "010", "010"],
    U: ["101", "101", "101", "101", "111"],
    V: ["101", "101", "101", "101", "010"],
    W: ["101", "101", "111", "111", "101"],
    X: ["101", "101", "010", "101", "101"],
    Y: ["101", "101", "010", "010", "010"],
    Z: ["111", "001", "010", "100", "111"],
    "0": ["111", "101", "101", "101", "111"],
    "1": ["010", "110", "010", "010", "111"],
    "2": ["110", "001", "010", "100", "111"],
    "3": ["110", "001", "010", "001", "110"],
    "4": ["101", "101", "111", "001", "001"],
    "5": ["111", "100", "110", "001", "110"],
    "6": ["011", "100", "110", "101", "010"],
    "7": ["111", "001", "010", "010", "010"],
    "8": ["010", "101", "010", "101", "010"],
    "9": ["010", "101", "011", "001", "110"],
    "#": ["101", "111", "101", "111", "101"],
    "_": ["000", "000", "000", "000", "111"],
    ".": ["000", "000", "000", "000", "010"],
    "-": ["000", "000", "111", "000", "000"],
    "?": ["110", "001", "010", "000", "010"],
    " ": ["000", "000", "000", "000", "000"],
  };
  const scale = 2;
  const characterAdvance = 8;

  [...text.toUpperCase()].forEach((character, characterIndex) => {
    const glyph = glyphs[character] ?? glyphs["?"];
    if (!glyph) return;

    glyph.forEach((row, rowIndex) => {
      [...row].forEach((pixel, columnIndex) => {
        if (pixel !== "1") return;
        const pixelX = x + characterIndex * characterAdvance + columnIndex * scale;
        const pixelY = y + rowIndex * scale;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            if (
              pixelX + dx < image.width &&
              pixelY + dy < image.height
            ) {
              image.setPixelColor(0xffffffff, pixelX + dx, pixelY + dy);
            }
          }
        }
      });
    });
  });
}

function getImageMimeType(file: File): "image/png" | "image/jpeg" | null {
  if (file.type === "image/png" || file.type === "image/jpeg") {
    return file.type;
  }

  const name = file.name.toLowerCase();
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  return null;
}

function groundingFileName(documentName: string): string {
  const baseName = documentName
    .replace(/\.[^.]+$/, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 120);
  return `${baseName || "document"}_grounding.png`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function jsonResponse(
  body: Record<string, string>,
  status: number,
  headers: HeadersInit = {},
): Response {
  return Response.json(body, { status, headers });
}