import LandingAIADE, { toFile } from "landingai-ade";
import * as mupdf from "mupdf";
import {
  getSpreadsheetDataAsJson,
  updateApplicationProcessingStatus,
  upsertDocumentExtraction,
} from "./google-sheets.ts";
import { logger, throwLoggedError } from "./logger.ts";
import {
  createDriveFolder,
  downloadDriveFileById,
  getDriveFileByName,
  listDriveFiles,
  uploadGroundingArtifact,
} from "./google-drive.ts";
import { createGroundingArtifact, createGroundingResults } from "./helpers.ts";
import type { DriveFile } from "./types.ts";
import { docTypeJsonSchema, schemaPerDocType } from "./schemas/index.ts";

const client = new LandingAIADE();
logger.info("Authenticated client initialized");

const sheetJson = await getSpreadsheetDataAsJson();
const sheet1Data = sheetJson.sheets.find((sheet) => sheet.title === "Sheet1");
const idSheetData = sheetJson.sheets.find((sheet) => sheet.title === "ID");
const W2SheetData = sheetJson.sheets.find((sheet) => sheet.title === "W2");
const pay_stubSheetData = sheetJson.sheets.find(
  (sheet) => sheet.title === "pay_stub",
);
const bank_statementSheetData = sheetJson.sheets.find(
  (sheet) => sheet.title === "bank_statement",
);
const investment_statementSheetData = sheetJson.sheets.find(
  (sheet) => sheet.title === "investment_statement",
);

const sheetDataMap = {
  ID: idSheetData,
  W2: W2SheetData,
  pay_stub: pay_stubSheetData,
  bank_statement: bank_statementSheetData,
  investment_statement: investment_statementSheetData,
};

if (!sheet1Data) {
  logger.warn('The spreadsheet does not contain a "Sheet1" tab.');
} else {
  for (const record of sheet1Data.records) {
    const applicationId = String(record["Application ID"] ?? "").trim();
    const applicationStatus = String(record["Processing Status"] ?? "").trim();
    if (!applicationId) {
      logger.warn("Skipping a spreadsheet record without an Application ID.");
      continue;
    }

    if (applicationStatus !== "Received") {
      logger.warn("Skipping a spreadsheet record without status recieved.");
      continue;
    }

    try {
      await processApplicationRecord(record, applicationId);
    } catch (error) {
      logger.error(`Application "${applicationId}" processing failed`, error);
      await updateApplicationProcessingStatus({
        spreadsheetId: sheetJson.spreadsheetId,
        applicationId,
        status: "Failed",
      });
      continue;
    }

    await updateApplicationProcessingStatus({
      spreadsheetId: sheetJson.spreadsheetId,
      applicationId,
      status: "Ready for Assessment",
    });
  }
}

async function processApplicationRecord(
  record: Record<string, unknown>,
  applicationId: string,
): Promise<void> {
  const folderName = record["Document Folder"];
  if (typeof folderName !== "string" || !folderName.trim()) {
    throwLoggedError(
      `Application "${applicationId}" has no Document Folder value.`,
    );
  }

  const folder = await getDriveFileByName(folderName);
  if (folder.mimeType !== "application/vnd.google-apps.folder" || !folder.id) {
    throwLoggedError(`"${folderName}" was not found as a Google Drive folder.`);
  }

  const folderContents: DriveFile[] = await listDriveFiles(folder.id);
  const inputFolder = folderContents.find(
    (file) => file.name === "input_files",
  );
  if (!inputFolder?.id) {
    throwLoggedError(`No input_files folder found in "${folderName}".`);
  }

  const applicantUploadedFiles = await listDriveFiles(inputFolder.id);
  if (applicantUploadedFiles.length === 0) {
    throwLoggedError(
      `No uploaded documents found for application "${applicationId}".`,
    );
  }

  for (const file of applicantUploadedFiles) {
    if (!file.id || !file.name) {
      throwLoggedError("A Drive file is missing its ID or name.");
    }

    const fileStream = await downloadDriveFileById(file.id);
    const document = await toFile(
      fileStream,
      file.name,
      file.mimeType ? { type: file.mimeType } : undefined,
    );
    const parsedPageNumber = 1;
    const parseResult = await client.v2.parse({
      document,
      model: "dpt-3-pro-latest",
      options: { pages: [parsedPageNumber] },
    });

    const markdown = parseResult.markdown;
    if (!markdown || !parseResult.structure) {
      throwLoggedError(
        `Parsing "${file.name}" returned no Markdown or structure.`,
      );
    }

    const docTypeResponse = await client.v2.extract({
      schema: docTypeJsonSchema,
      markdown,
    });
    const documentType = docTypeResponse.extraction.type;
    if (!isDocumentType(documentType)) {
      throwLoggedError(
        `Unsupported document type returned for "${file.name}".`,
      );
    }

    const extractionResult = await client.v2.extract({
      schema: schemaPerDocType[documentType],
      markdown,
    });
    if (
      extractionResult.metadata.doc_id &&
      extractionResult.metadata.doc_id !== parseResult.metadata.job_id
    ) {
      throwLoggedError(
        `Extraction metadata for "${file.name}" does not match its parse result.`,
      );
    }

    const groundResponse = await client.v2.ground({
      extraction_metadata: extractionResult.extraction_metadata,
      structure: parseResult.structure as unknown as Record<string, unknown>,
    });
    const groundingResults = createGroundingResults(
      extractionResult.extraction_metadata,
      groundResponse.grounding,
    );
    const documentTypeSheet = sheetDataMap[documentType];
    if (!documentTypeSheet) {
      throwLoggedError(
        `The spreadsheet does not contain a "${documentType}" sheet.`,
      );
    }

    const extraction = extractionResult.extraction;
    const fieldTitles = Object.fromEntries(
      Object.entries(schemaPerDocType[documentType].properties).map(
        ([field, definition]) => [field, definition.title],
      ),
    );

    const documentBytes = Buffer.from(await document.arrayBuffer());
    const renderDocument = mupdf.Document.openDocument(
      documentBytes,
      file.mimeType ?? file.name,
    );
    const scaleFactor =
      file.mimeType === "application/pdf" ||
      file.name.toLowerCase().endsWith(".pdf")
        ? 150 / 72
        : 1;

    const groundingArtifact = await createGroundingArtifact({
      applicationId,
      documentName: file.name,
      document: renderDocument,
      pageNumber: parsedPageNumber,
      scaleFactor,
      results: groundingResults,
    });

    // const outputFolderEntry = folderContents.find(
    //   (file) => file.name === "output_files",
    // );
    // if (
    //   outputFolderEntry &&
    //   outputFolderEntry.mimeType !== "application/vnd.google-apps.folder"
    // ) {
    //   throw new Error(
    //     `"output_files" in "${folderName}" exists but is not a folder.`,
    //   );
    // }

    // const outputFolder =
    //   outputFolderEntry ??
    //   (await createDriveFolder("output_files", folder.id));
    // if (!outputFolder.id) {
    //   throw new Error(`Could not create an output folder in "${folderName}".`);
    // }

    // const uploadedArtifact = await uploadGroundingArtifact(
    //   outputFolder.id,
    //   groundingArtifact,
    // );
    // if (!uploadedArtifact.webViewLink) {
    //   throw new Error(
    //     `Google Drive did not return a link for "${groundingArtifact.name}".`,
    //   );
    // }

    await upsertDocumentExtraction({
      spreadsheetId: sheetJson.spreadsheetId,
      sheetTitle: documentTypeSheet.title,
      applicationId,
      extraction,
      fieldTitles,
      groundingFileLink: "https://google.com",
    });

    logger.info(
      `Processed "${groundingArtifact.name}" and updated the "${documentType}" sheet for application "${applicationId}".`,
    );
  }
}

function isDocumentType(
  value: unknown,
): value is keyof typeof schemaPerDocType {
  return typeof value === "string" && Object.hasOwn(schemaPerDocType, value);
}
