import { drive } from "@googleapis/drive";
import { Readable } from "node:stream";
import { googleAuth } from "./google-auth.ts";
import { logger, throwLoggedError } from "./logger.ts";
import type { DriveFile, GroundingArtifact } from "./types.ts";

export const driveClient = drive({ version: "v3", auth: googleAuth });
const fileFields = "id,name,mimeType,webViewLink,size,modifiedTime,parents";

export async function listDriveFiles(folderId: string): Promise<DriveFile[]> {
  try {
    const normalizedFolderId = normalizeDriveId(folderId);
    const files = await listFiles(
      `'${normalizedFolderId}' in parents and trashed = false`,
    );

    // logger.info(JSON.stringify(files, null, 2));
    return files;
  } catch (error) {
    throwLoggedError("Failed to list Google Drive files", error);
  }
}

export async function getDriveFileByName(fileName: string): Promise<DriveFile> {
  try {
    const normalizedFileName = fileName.trim();
    if (!normalizedFileName) {
      throwLoggedError("A Google Drive file name is required.");
    }

    const escapedFileName = normalizedFileName
      .replaceAll("\\", "\\\\")
      .replaceAll("'", "\\'");
    const files = await listFiles(
      `name = '${escapedFileName}' and trashed = false`,
    );

    if (files.length === 0) {
      throwLoggedError(
        `No Google Drive file found with name "${normalizedFileName}".`,
      );
    }
    if (files.length > 1) {
      throwLoggedError(
        `Multiple Google Drive files found with name "${normalizedFileName}"; use a file ID.`,
      );
    }

    const [file] = files;
    if (!file) {
      throwLoggedError(
        `No Google Drive file found with name "${normalizedFileName}".`,
      );
    }

    return file;
  } catch (error) {
    throwLoggedError("Failed to get Google Drive file by name", error);
  }
}

export async function getDriveFileById(fileId: string): Promise<DriveFile> {
  try {
    const normalizedFileId = normalizeDriveId(fileId);
    const response = await driveClient.files.get({
      fileId: normalizedFileId,
      supportsAllDrives: true,
      fields: fileFields,
    });

    return response.data;
  } catch (error) {
    throwLoggedError("Failed to get Google Drive file by ID", error);
  }
}

export async function downloadDriveFileById(fileId: string): Promise<Readable> {
  try {
    const normalizedFileId = normalizeDriveId(fileId);
    const response = await driveClient.files.get(
      {
        fileId: normalizedFileId,
        alt: "media",
        supportsAllDrives: true,
      },
      { responseType: "stream" },
    );

    return response.data;
  } catch (error) {
    throwLoggedError("Failed to download Google Drive file", error);
  }
}

export async function createDriveFolder(
  folderName: string,
  parentFolderId: string,
): Promise<DriveFile> {
  try {
    const normalizedParentId = normalizeDriveId(parentFolderId);
    const response = await driveClient.files.create({
      requestBody: {
        name: folderName,
        mimeType: "application/vnd.google-apps.folder",
        parents: [normalizedParentId],
      },
      supportsAllDrives: true,
      fields: fileFields,
    });

    return response.data;
  } catch (error) {
    throwLoggedError(
      `Failed to create Google Drive folder "${folderName}"`,
      error,
    );
  }
}

export async function uploadGroundingArtifact(
  folderId: string,
  artifact: GroundingArtifact,
): Promise<DriveFile> {
  try {
    const normalizedFolderId = normalizeDriveId(folderId);
    const response = await driveClient.files.create({
      requestBody: {
        name: artifact.name,
        parents: [normalizedFolderId],
      },
      media: {
        mimeType: artifact.mimeType,
        body: Readable.from([artifact.data]),
      },
      supportsAllDrives: true,
      fields: fileFields,
    });

    return response.data;
  } catch (error) {
    throwLoggedError(
      `Failed to upload grounding artifact "${artifact.name}" to Google Drive`,
      error,
    );
  }
}

async function listFiles(query: string): Promise<DriveFile[]> {
  const files: DriveFile[] = [];
  let pageToken: string | undefined;

  do {
    const response = await driveClient.files.list({
      corpora: "allDrives",
      includeItemsFromAllDrives: true,
      supportsAllDrives: true,
      pageSize: 1000,
      ...(pageToken ? { pageToken } : {}),
      q: query,
      fields: `nextPageToken, files(${fileFields})`,
    });

    files.push(...(response.data.files ?? []));
    pageToken = response.data.nextPageToken ?? undefined;
  } while (pageToken);

  return files;
}

function normalizeDriveId(id: string): string {
  const normalizedId = id.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(normalizedId)) {
    throwLoggedError("A valid Google Drive file or folder ID is required.");
  }

  return normalizedId;
}
