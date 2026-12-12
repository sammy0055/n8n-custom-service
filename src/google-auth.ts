import "dotenv/config";
import { fileURLToPath } from "node:url";
import { GoogleAuth } from "google-auth-library";
import { throwLoggedError } from "./logger.ts";

const serviceAccountPath = new URL("../service-account.json", import.meta.url);
process.env.GOOGLE_APPLICATION_CREDENTIALS ??=
  fileURLToPath(serviceAccountPath);

export const googleAuth = new GoogleAuth({
  scopes: [
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/spreadsheets",
  ],
});

try {
  await googleAuth.getClient();
} catch (error) {
  throwLoggedError("Google authentication initialization failed", error);
}
