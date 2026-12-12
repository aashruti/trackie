import { SIGNATURE_IMAGES, type SignatureImage } from "./render";

// Embedding the logos in the signature itself, rather than linking to Trackie,
// is what lets them show when the recipient's mail client blocks external
// images. Outlook turns an embedded image in a signature into an inline (cid:)
// attachment when it sends the mail, which is how other companies' logos show
// without "Download external images".

export type EmbeddedImages = Record<SignatureImage, string>;

// The largest file in public/signature/ is about 29 KB. This cap only guards
// against an error page or a wrong file being embedded in every email.
const MAX_IMAGE_BYTES = 100_000;

export function toDataUri(bytes: Uint8Array, mime: string): string {
  let binary = "";
  // Chunked: String.fromCharCode(...bytes) overflows the stack on large arrays.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

/**
 * Fetches every signature image from `assetBase` and returns each as a data:
 * URI. Rejects if any image is missing or isn't a PNG, so the caller never
 * copies a signature with a broken embedded image.
 */
export async function loadEmbeddedImages(
  assetBase: string,
  fetchImpl: typeof fetch = fetch,
): Promise<EmbeddedImages> {
  const base = assetBase.replace(/\/+$/, "");
  const entries = await Promise.all(
    SIGNATURE_IMAGES.map(async (file) => {
      const res = await fetchImpl(`${base}/signature/${file}`);
      if (!res.ok) throw new Error(`Could not load ${file} (${res.status}).`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`${file} is too large to embed.`);
      if (!isPng(bytes)) throw new Error(`${file} is not a PNG image.`);
      return [file, toDataUri(bytes, "image/png")] as const;
    }),
  );
  return Object.fromEntries(entries) as EmbeddedImages;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPng(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}
