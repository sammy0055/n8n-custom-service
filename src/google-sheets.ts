import { sheets } from "@googleapis/sheets";
import { googleAuth } from "./google-auth.ts";
import { logger, throwLoggedError } from "./logger.ts";

export const sheetsClient = sheets({ version: "v4", auth: googleAuth });

export async function getSpreadsheetById(
  spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID,
) {
  try {
    const normalizedSpreadsheetId = normalizeSpreadsheetId(spreadsheetId);
    const metadata = await fetchSpreadsheetMetadata(normalizedSpreadsheetId);
    logger.info(JSON.stringify(metadata, null, 2));
    return metadata;
  } catch (error) {
    throwLoggedError("Failed to get Google spreadsheet", error);
  }
}

export async function getSpreadsheetDataAsJson(
  spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID,
) {
  try {
    const normalizedSpreadsheetId = normalizeSpreadsheetId(spreadsheetId);
    const metadata = await fetchSpreadsheetMetadata(normalizedSpreadsheetId);
    const sheetTabs = (metadata.sheets ?? []).flatMap((sheet) => {
      const properties = sheet.properties;
      return properties?.title
        ? [{ sheetId: properties.sheetId, title: properties.title }]
        : [];
    });

    const valuesResponse =
      sheetTabs.length > 0
        ? await sheetsClient.spreadsheets.values.batchGet({
            spreadsheetId: normalizedSpreadsheetId,
            ranges: sheetTabs.map(
              ({ title }) => `'${title.replaceAll("'", "''")}'!A:ZZZ`,
            ),
            valueRenderOption: "UNFORMATTED_VALUE",
            dateTimeRenderOption: "FORMATTED_STRING",
          })
        : undefined;

    const result = {
      spreadsheetId: normalizedSpreadsheetId,
      title: metadata.properties?.title,
      spreadsheetUrl: metadata.spreadsheetUrl,
      sheets: sheetTabs.map((tab, index) => {
        const rows = valuesResponse?.data.valueRanges?.[index]?.values ?? [];
        return {
          ...tab,
          ...mapRowsToRecords(rows),
        };
      }),
    };

    // logger.info(JSON.stringify(result, null, 2));
    return result;
  } catch (error) {
    throwLoggedError("Failed to get Google spreadsheet data as JSON", error);
  }
}

export async function upsertDocumentExtraction(options: {
  spreadsheetId: string;
  sheetTitle: string;
  applicationId: string;
  extraction: Record<string, unknown>;
  fieldTitles: Record<string, string>;
  groundingFileLink: string;
}): Promise<void> {
  const {
    spreadsheetId,
    sheetTitle,
    applicationId,
    extraction,
    fieldTitles,
    groundingFileLink,
  } = options;

  try {
    const normalizedSpreadsheetId = normalizeSpreadsheetId(spreadsheetId);
    const sheetRange = `${quoteSheetTitle(sheetTitle)}!A:ZZZ`;
    const response = await sheetsClient.spreadsheets.values.get({
      spreadsheetId: normalizedSpreadsheetId,
      range: sheetRange,
      valueRenderOption: "UNFORMATTED_VALUE",
    });
    let rows = response.data.values ?? [];
    if (!rows[0]?.length) {
      const fieldHeaders = Object.entries(fieldTitles).map(
        ([field, title]) => title.trim() || field,
      );
      for (const field of Object.keys(extraction)) {
        if (!(field in fieldTitles)) fieldHeaders.push(field);
      }

      const proposedHeaders = [
        "Application ID",
        "updatedAt",
        ...fieldHeaders,
        "grounding_file_link",
      ];
      const seenHeaders = new Set<string>();
      const initializedHeaders = proposedHeaders.filter((header) => {
        const normalized = normalizeHeader(header);
        if (seenHeaders.has(normalized)) return false;
        seenHeaders.add(normalized);
        return true;
      });

      await sheetsClient.spreadsheets.values.update({
        spreadsheetId: normalizedSpreadsheetId,
        range: `${quoteSheetTitle(sheetTitle)}!A1:${columnToLetter(initializedHeaders.length)}1`,
        valueInputOption: "RAW",
        requestBody: { values: [initializedHeaders] },
      });
      rows = [initializedHeaders];
    }

    const [headerRow, ...dataRows] = rows;
    if (!headerRow?.length) {
      throwLoggedError(`The "${sheetTitle}" sheet has no header row.`);
    }

    const headers = headerRow.map((value) => String(value ?? "").trim());
    const applicationIdColumn = findHeaderIndex(headers, ["Application ID"]);
    if (applicationIdColumn === -1) {
      throwLoggedError(
        `The "${sheetTitle}" sheet must contain an "Application ID" column.`,
      );
    }

    const mappedFields = Object.entries(extraction).map(([key, value]) => {
      const aliases = [key, fieldTitles[key]].filter(
        (alias): alias is string => Boolean(alias),
      );
      const column = findHeaderIndex(headers, aliases);
      if (column === -1) {
        throwLoggedError(
          `No column in "${sheetTitle}" matches extracted field "${key}" or its title.`,
        );
      }
      return { column, value };
    });

    const matchingRows = dataRows
      .map((row, index) => ({ row, sheetRow: index + 2 }))
      .filter(
        ({ row }) =>
          normalizeApplicationId(row[applicationIdColumn]) ===
          normalizeApplicationId(applicationId),
      );
    if (matchingRows.length > 1) {
      throwLoggedError(
        `Application ID "${applicationId}" appears multiple times in "${sheetTitle}".`,
      );
    }

    let groundingLinkColumn = findHeaderIndex(headers, ["grounding_file_link"]);
    if (groundingLinkColumn === -1) {
      groundingLinkColumn = headers.length;
      headers.push("grounding_file_link");
      await sheetsClient.spreadsheets.values.update({
        spreadsheetId: normalizedSpreadsheetId,
        range: `${quoteSheetTitle(sheetTitle)}!${columnToLetter(groundingLinkColumn + 1)}1`,
        valueInputOption: "RAW",
        requestBody: { values: [["grounding_file_link"]] },
      });
    }

    let updatedAtColumn = findHeaderIndex(headers, ["updatedAt"]);
    if (updatedAtColumn === -1) {
      updatedAtColumn = headers.length;
      headers.push("updatedAt");
      await sheetsClient.spreadsheets.values.update({
        spreadsheetId: normalizedSpreadsheetId,
        range: `${quoteSheetTitle(sheetTitle)}!${columnToLetter(updatedAtColumn + 1)}1`,
        valueInputOption: "RAW",
        requestBody: { values: [["updatedAt"]] },
      });
    }

    const existing = matchingRows[0];
    const sheetRow = existing?.sheetRow ?? rows.length + 1;
    const values = Array.from(
      { length: headers.length },
      (_, column) => existing?.row[column] ?? "",
    );

    values[applicationIdColumn] = applicationId;
    for (const { column, value } of mappedFields) {
      values[column] = value ?? "";
    }
    values[groundingLinkColumn] = groundingFileLink;
    values[updatedAtColumn] = new Date().toISOString();

    await sheetsClient.spreadsheets.values.update({
      spreadsheetId: normalizedSpreadsheetId,
      range: `${quoteSheetTitle(sheetTitle)}!A${sheetRow}:${columnToLetter(headers.length)}${sheetRow}`,
      valueInputOption: "RAW",
      requestBody: { values: [values] },
    });
  } catch (error) {
    throwLoggedError(
      `Failed to save extraction to the "${sheetTitle}" sheet`,
      error,
    );
  }
}

export async function updateApplicationProcessingStatus(options: {
  spreadsheetId: string;
  applicationId: string;
  status: string;
  sheetTitle?: string;
}): Promise<void> {
  const {
    spreadsheetId,
    applicationId,
    status,
    sheetTitle = "Sheet1",
  } = options;

  try {
    const normalizedSpreadsheetId = normalizeSpreadsheetId(spreadsheetId);
    const response = await sheetsClient.spreadsheets.values.get({
      spreadsheetId: normalizedSpreadsheetId,
      range: `${quoteSheetTitle(sheetTitle)}!A:ZZZ`,
      valueRenderOption: "UNFORMATTED_VALUE",
    });
    const rows = response.data.values ?? [];
    const [headerRow, ...dataRows] = rows;
    if (!headerRow?.length) {
      throwLoggedError(`The "${sheetTitle}" sheet has no header row.`);
    }

    const headers = headerRow.map((value) => String(value ?? "").trim());
    const applicationIdColumn = findHeaderIndex(headers, ["Application ID"]);
    if (applicationIdColumn === -1) {
      throwLoggedError(
        `The "${sheetTitle}" sheet must contain an "Application ID" column.`,
      );
    }

    const statusColumn = findHeaderIndex(headers, ["Processing Status"]);
    if (statusColumn === -1) {
      throwLoggedError(
        `The "${sheetTitle}" sheet must contain a "Processing Status" column.`,
      );
    }

    const matchingRows = dataRows
      .map((row, index) => ({ row, sheetRow: index + 2 }))
      .filter(
        ({ row }) =>
          normalizeApplicationId(row[applicationIdColumn]) ===
          normalizeApplicationId(applicationId),
      );
    if (matchingRows.length === 0) {
      throwLoggedError(
        `Application ID "${applicationId}" was not found in "${sheetTitle}".`,
      );
    }
    if (matchingRows.length > 1) {
      throwLoggedError(
        `Application ID "${applicationId}" appears multiple times in "${sheetTitle}".`,
      );
    }

    const matchingRow = matchingRows[0];
    if (!matchingRow) {
      throwLoggedError(
        `Application ID "${applicationId}" was not found in "${sheetTitle}".`,
      );
    }

    const statusRange = `${quoteSheetTitle(sheetTitle)}!${columnToLetter(statusColumn + 1)}${matchingRow.sheetRow}`;
    const updateResponse = await sheetsClient.spreadsheets.values.update({
      spreadsheetId: normalizedSpreadsheetId,
      range: statusRange,
      valueInputOption: "RAW",
      requestBody: { values: [[status]] },
    });
    if (updateResponse.data.updatedCells !== 1) {
      throwLoggedError(
        `Google Sheets reported no status cell update for application "${applicationId}" at ${statusRange}.`,
      );
    }

    logger.info(
      `Set "${sheetTitle}"!${columnToLetter(statusColumn + 1)}${matchingRow.sheetRow} to "${status}" for application "${applicationId}".`,
    );
  } catch (error) {
    throwLoggedError(
      `Failed to update processing status for application "${applicationId}"`,
      error,
    );
  }
}

function normalizeSpreadsheetId(spreadsheetId?: string): string {
  const normalizedSpreadsheetId = spreadsheetId?.trim();
  if (!normalizedSpreadsheetId) {
    throwLoggedError(
      "Set GOOGLE_SPREADSHEET_ID to a Google Sheets spreadsheet ID.",
    );
  }
  if (!/^[A-Za-z0-9_-]+$/.test(normalizedSpreadsheetId)) {
    throwLoggedError(
      "GOOGLE_SPREADSHEET_ID must be a spreadsheet ID, not a URL.",
    );
  }

  return normalizedSpreadsheetId;
}

function findHeaderIndex(headers: string[], aliases: string[]): number {
  const normalizedAliases = new Set(aliases.map(normalizeHeader));
  return headers.findIndex((header) =>
    normalizedAliases.has(normalizeHeader(header)),
  );
}

function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function normalizeApplicationId(value: unknown): string {
  const applicationId = String(value ?? "").trim();
  return /^\d+$/.test(applicationId)
    ? applicationId.replace(/^0+(?=\d)/, "")
    : applicationId;
}

function quoteSheetTitle(title: string): string {
  return `'${title.replaceAll("'", "''")}'`;
}

function columnToLetter(column: number): string {
  let result = "";
  let remaining = column;

  while (remaining > 0) {
    const remainder = (remaining - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    remaining = Math.floor((remaining - 1) / 26);
  }

  return result;
}

async function fetchSpreadsheetMetadata(spreadsheetId: string) {
  const response = await sheetsClient.spreadsheets.get({
    spreadsheetId,
    fields:
      "spreadsheetId,spreadsheetUrl,properties(title),sheets(properties(sheetId,title,index))",
  });

  return response.data;
}

function mapRowsToRecords(rows: unknown[][]): {
  columns: string[];
  records: Record<string, unknown>[];
} {
  const [headerRow, ...dataRows] = rows;
  if (!headerRow) {
    return { columns: [], records: [] };
  }

  const columnCount = Math.max(
    headerRow.length,
    ...dataRows.map((row) => row.length),
  );
  const occurrences = new Map<string, number>();
  const columns = Array.from({ length: columnCount }, (_, index) => {
    const header = String(headerRow[index] ?? "").trim() || `Column ${index + 1}`;
    const occurrence = (occurrences.get(header) ?? 0) + 1;
    occurrences.set(header, occurrence);
    return occurrence === 1 ? header : `${header} (${occurrence})`;
  });

  const records = dataRows.map((row) =>
    Object.fromEntries(
      columns.map((column, index) => [column, row[index] ?? ""]),
    ),
  );

  return { columns, records };
}
