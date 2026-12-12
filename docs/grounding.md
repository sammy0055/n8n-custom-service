# Document grounding

Grounding connects each value extracted from a document to the location where
that value appears on the page. The implementation is in
[`src/helpers.ts`](../src/helpers.ts).

## What the data means

- **Extraction metadata** contains the extracted field values and text ranges.
  A range identifies the part of the parsed text associated with a value.
- **Grounding data** contains blocks that connect ranges of parsed text to
  document pages and bounding boxes.
- A **location** is the page number, bounding box, and matching grounding block
  IDs for an extracted field.

Bounding-box coordinates are normalized: each coordinate is between `0` and
`1`, relative to the page. For example, `xmin: 0.1` means the left edge of the
box is 10% of the way across the page.

## How grounding works

1. `iterFields()` walks extraction metadata and grounding data together. It
   follows matching object keys and array indexes until it finds each
   extracted-value leaf.
2. `overlaps()` checks whether an extracted text range intersects a grounding
   text range.
3. `locate()` chooses the most specific matching blocks. It prefers atomic
   grounding boxes when available, otherwise it uses the block's overall box.
   Matching boxes on the same page are combined into one location.
4. `createGroundingResults()` builds a field-keyed object containing each
   extracted value and its matching locations. A field without a match has an
   empty `locations` array.
5. `drawLocations()` renders the selected page and overlays a red box and field
   label for every matching location on that page.
6. `createGroundingArtifact()` returns the annotated PNG in memory, with a
   filename and MIME type.
7. The processing flow uploads that image to the application's `output_files`
   folder in Google Drive.
8. The Drive `webViewLink` is written to the `grounding_file_link` column on
   the matching document-type sheet row. Extraction values from
   `extractionResult.extraction` are mapped to sheet columns by field key or
   schema title, and `updatedAt` records the update time as an ISO 8601 UTC
   timestamp.
9. `saveGroundingArtifacts()` remains available as an optional debugging helper
   that writes only the annotated PNG to disk.

## Result shape

The in-memory result is keyed by field path. Nested fields use dot-separated
keys, and array items include their index:

```ts
{
  "applicant.name": {
    value: "John Doe",
    locations: [
      {
        page: 1,
        box: { xmin: 0.1, ymin: 0.2, xmax: 0.4, ymax: 0.25 },
        block_ids: ["block-123"]
      }
    ]
  }
}
```

## Image artifact

`createGroundingArtifact()` returns an object shaped like:

```ts
{
  name: "001_application_grounding.png",
  mimeType: "image/png",
  data: Buffer // annotated PNG bytes
}
```

The `data` buffer is uploaded directly to Google Drive by the processing flow;
it is not written to disk. The image link and extraction fields are stored on
the matching document-type sheet row. No JSON result file is written.
`saveGroundingArtifacts()` can still be called explicitly to save the PNG for
debugging.

## Grounding image endpoints

Both image endpoints accept `POST /grounding-artifact` as multipart form data:

- `file` — the source document binary, with its filename.
- `pageNumber` — a positive, one-based page number.

Send `Authorization: Bearer <PROCESS_DOC_API_TOKEN>`. A successful request
returns the annotated PNG as the response body with `Content-Type: image/png`.

The Cloudflare Worker in `src/process-doc.ts` also requires the `groundingResult`
field as JSON in the `GroundingResults` shape shown above. It accepts PNG and
JPEG files and requires page `1`. It uses a pure-JavaScript image codec, so it
avoids the Node-native rendering dependencies. Run it locally with
`npm run dev:worker`; configure `PROCESS_DOC_API_TOKEN` as a Wrangler secret
before deploying.

The Node server in `src/process-doc-node.ts` uses Express and the existing
MuPDF and Canvas renderer, and supports PDF documents as well as images. It
receives the uploaded file in memory and accepts two additional JSON fields:
`extraction_metadata` and `grounding`. It passes those values to
`createGroundingResults()` to construct the field locations before rendering.
An optional `applicationId` field prefixes the output filename; if omitted,
the filename is derived from the uploaded document name. Run it locally with
`npm run dev:grounding-node`; it listens on port `8788` by default and loads
`PROCESS_DOC_API_TOKEN` from `.env`.

Page numbers passed to these helpers start at `1`, even though MuPDF internally
indexes pages starting at `0`. `scaleFactor` controls the rendered image
resolution.
