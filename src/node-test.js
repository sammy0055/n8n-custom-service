import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { basename, extname } = require("node:path");
const { createCanvas, loadImage } = require("canvas");
const mupdfModule = import("mupdf");
const routePath = "/grounding-artifact";
const FULL_PAGE = { xmin: 0, ymin: 0, xmax: 1, ymax: 1 };
const logger = {
    info(message) {
        console.info(`[INFO] ${message}`);
    },
    warn(message, error) {
        console.warn(`[WARN] ${message}${formatLogError(error)}`);
    },
    error(message, error) {
        console.error(`[ERROR] ${message}${formatLogError(error)}`);
    },
};
export async function handleNodeGroundingArtifactRequest(request) {
    if (new URL(request.url).pathname !== routePath) {
        return jsonResponse({ error: "Not found." }, 404);
    }
    if (request.method !== "POST") {
        return jsonResponse({ error: "Method not allowed." }, 405, {
            Allow: "POST",
        });
    }
    let file;
    let pageNumber;
    let results;
    try {
        const form = await request.formData();
        const formFile = form.get("file");
        if (!(formFile instanceof File) || formFile.size === 0) {
            logger.warn('Request field "file" is missing or empty.');
            return jsonResponse({ error: 'Form field "file" must contain a non-empty document.' }, 400);
        }
        file = formFile;
        pageNumber = parsePageNumber(form.get("pageNumber"));
        const extractionMetadata = parseJsonObject(form.get("extraction_metadata"), "extraction_metadata");
        const grounding = parseJsonObject(form.get("grounding"), "grounding");
        results = createGroundingResults(extractionMetadata, grounding);
    }
    catch (error) {
        return jsonResponse({ error: errorMessage(error, "Invalid multipart form data.") }, 400);
    }
    try {
        const fileBytes = new Uint8Array(await file.arrayBuffer());
        const mupdf = await mupdfModule;
        const document = mupdf.Document.openDocument(fileBytes, file.type || file.name);
        const isPdf = file.type === "application/pdf" ||
            file.name.toLowerCase().endsWith(".pdf");
        const artifact = await createGroundingArtifact({
            documentName: file.name,
            document,
            pageNumber,
            scaleFactor: isPdf ? 150 / 72 : 1,
            results,
        });
        logger.info(`Generated grounding artifact "${artifact.name}".`);
        return new Response(Uint8Array.from(artifact.data), {
            status: 200,
            headers: {
                "Content-Type": artifact.mimeType,
                "Content-Disposition": `attachment; filename="${artifact.name.replaceAll('"', "_")}"`,
            },
        });
    }
    catch (error) {
        logger.error("Node grounding artifact rendering failed", error);
        return jsonResponse({ error: errorMessage(error, "Could not generate the grounding image.") }, 422);
    }
}
function parsePageNumber(value) {
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
        throwLoggedError('"pageNumber" must be a positive whole number.');
    }
    return Number(value);
}
function parseJsonObject(value, fieldName) {
    if (typeof value !== "string") {
        throwLoggedError(`"${fieldName}" must contain JSON.`);
    }
    let parsed;
    try {
        parsed = JSON.parse(value);
    }
    catch (error) {
        throwLoggedError(`"${fieldName}" must contain valid JSON.`, error);
    }
    if (!isRecord(parsed)) {
        throwLoggedError(`"${fieldName}" must be a JSON object.`);
    }
    return parsed;
}
function createGroundingResults(metadata, grounding) {
    const results = {};
    for (const [field, leaf, blocks] of iterFields(metadata, grounding)) {
        const locations = [];
        for (const sourceRange of leaf.ranges ?? []) {
            if (!blocks)
                continue;
            const location = locate(blocks, sourceRange);
            if (location)
                locations.push(location);
        }
        results[field] = { value: leaf.value, locations };
    }
    return results;
}
function* iterFields(metadata, grounding, path = "") {
    if (Array.isArray(metadata)) {
        const groundingItems = Array.isArray(grounding) ? grounding : [];
        for (let index = 0; index < metadata.length; index++) {
            yield* iterFields(metadata[index], groundingItems[index], `${path}[${index}]`);
        }
        return;
    }
    if (!isRecord(metadata))
        return;
    if (isLeaf(metadata)) {
        yield [path, metadata, readGroundedBlocks(grounding)];
        return;
    }
    for (const [key, child] of Object.entries(metadata)) {
        const groundingChild = isRecord(grounding) ? grounding[key] : undefined;
        yield* iterFields(child, groundingChild, path ? `${path}.${key}` : key);
    }
}
function locate(blocks, sourceRange) {
    const overlapping = blocks.filter((block) => overlaps(block.grounding, sourceRange));
    const parentIds = new Set(overlapping.map((block) => block.parent_id));
    const inRange = overlapping.filter((block) => !parentIds.has(block.block_id));
    if (inRange.length === 0)
        return null;
    const entries = inRange.flatMap((block) => {
        const matches = (block.atomic_grounding ?? []).filter((entry) => overlaps(entry, sourceRange));
        return matches.length ? matches : [block.grounding];
    });
    const firstEntry = entries[0];
    if (!firstEntry)
        return null;
    const page = firstEntry.page;
    const boxes = entries
        .filter((entry) => entry.page === page)
        .map((entry) => entry.box);
    if (boxes.length === 0)
        return null;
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
function overlaps(entry, sourceRange) {
    return (entry.range.start < sourceRange.end && entry.range.end > sourceRange.start);
}
function readGroundedBlocks(value) {
    if (value === null || value === undefined)
        return null;
    if (!Array.isArray(value) || !value.every(isGroundedBlock)) {
        throwLoggedError("Invalid grounding blocks returned for an extracted field.");
    }
    return value;
}
async function renderPng(document, pageNumber, box, scaleFactor) {
    const mupdf = await mupdfModule;
    const page = document.loadPage(pageNumber - 1);
    const bounds = page.getBounds();
    const fullWidth = Math.round((bounds[2] - bounds[0]) * scaleFactor);
    const fullHeight = Math.round((bounds[3] - bounds[1]) * scaleFactor);
    const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [
        Math.round(box.xmin * fullWidth),
        Math.round(box.ymin * fullHeight),
        Math.round(box.xmax * fullWidth),
        Math.round(box.ymax * fullHeight),
    ], false);
    pixmap.clear(255);
    const device = new mupdf.DrawDevice(mupdf.Matrix.scale(scaleFactor, scaleFactor), pixmap);
    page.run(device, mupdf.Matrix.identity);
    device.close();
    return pixmap.asPNG();
}
async function drawLocations(document, pageNumber, labels, scaleFactor) {
    const image = await loadImage(Buffer.from(await renderPng(document, pageNumber, FULL_PAGE, scaleFactor)));
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    context.font = "12px sans-serif";
    for (const { label, box } of labels) {
        const x1 = Math.floor(box.xmin * image.width);
        const y1 = Math.floor(box.ymin * image.height);
        const x2 = Math.floor(box.xmax * image.width);
        const y2 = Math.floor(box.ymax * image.height);
        context.strokeStyle = "rgb(220, 53, 69)";
        context.lineWidth = 3;
        context.strokeRect(x1, y1, x2 - x1, y2 - y1);
        const labelY = Math.max(0, y1 - 20);
        context.fillStyle = "rgb(220, 53, 69)";
        context.fillRect(x1, labelY, label.length * 8, 20);
        context.fillStyle = "white";
        context.fillText(label, x1 + 2, labelY + 14);
    }
    return canvas.toBuffer("image/png");
}
async function createGroundingArtifact(options) {
    const { documentName, document, pageNumber, scaleFactor, results, } = options;
    const documentBaseName = basename(documentName, extname(documentName));
    const outputBaseName = safeFileName(documentBaseName);
    const labels = Object.entries(results).flatMap(([field, result]) => result.locations
        .filter((location) => location.page === pageNumber)
        .map((location, index) => ({
        label: `${field} #${index + 1}`,
        box: location.box,
    })));
    return {
        name: `${outputBaseName}_grounding.png`,
        mimeType: "image/png",
        data: await drawLocations(document, pageNumber, labels, scaleFactor),
    };
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isLeaf(value) {
    return ("value" in value &&
        (value.ranges === undefined ||
            value.ranges === null ||
            (Array.isArray(value.ranges) && value.ranges.every(isRange))));
}
function isRange(value) {
    return (isRecord(value) &&
        typeof value.start === "number" &&
        Number.isInteger(value.start) &&
        value.start >= 0 &&
        typeof value.end === "number" &&
        Number.isInteger(value.end) &&
        value.end >= value.start);
}
function isEntry(value) {
    return (isRecord(value) &&
        typeof value.page === "number" &&
        Number.isInteger(value.page) &&
        value.page > 0 &&
        isRange(value.range) &&
        isBox(value.box));
}
function isBox(value) {
    return (isRecord(value) &&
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
        value.ymin <= value.ymax);
}
function isGroundedBlock(value) {
    return (isRecord(value) &&
        typeof value.block_id === "string" &&
        isEntry(value.grounding) &&
        (value.parent_id === undefined ||
            value.parent_id === null ||
            typeof value.parent_id === "string") &&
        (value.atomic_grounding === undefined ||
            value.atomic_grounding === null ||
            (Array.isArray(value.atomic_grounding) &&
                value.atomic_grounding.every(isEntry))));
}
function safeFileName(value) {
    const sanitized = value
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
        .replace(/[. ]+$/g, "")
        .slice(0, 120);
    return sanitized || "document";
}
function throwLoggedError(message, error) {
    logger.error(message, error);
    throw error instanceof Error ? error : new Error(message);
}
function jsonResponse(body, status, headers = {}) {
    return Response.json(body, { status, headers });
}
function errorMessage(error, fallback) {
    return error instanceof Error ? error.message : fallback;
}
function formatLogError(error) {
    if (error === undefined)
        return "";
    if (error instanceof Error)
        return `: ${error.name}: ${error.message}`;
    return `: ${String(error)}`;
}
