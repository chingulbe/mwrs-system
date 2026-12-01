import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import multer from "multer";
import { fileURLToPath } from "node:url";

const uploadDirectory = fileURLToPath(new URL("../../uploads/", import.meta.url));
mkdirSync(uploadDirectory, { recursive: true });

const extensionForMime = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp"
};

export const profilePhotoUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDirectory,
    filename(_req, file, callback) {
      callback(null, `${randomUUID()}${extensionForMime[file.mimetype] || ".img"}`);
    }
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, callback) {
    if (!Object.hasOwn(extensionForMime, file.mimetype)) return callback(new Error("Profile photo must be JPEG, PNG, or WebP."));
    callback(null, true);
  }
}).single("photo");