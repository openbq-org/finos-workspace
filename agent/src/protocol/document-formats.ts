export const IMAGE_FORMATS = ["png", "jpeg", "webp", "gif", "svg"] as const;
export const DOCUMENT_FORMATS = ["pdf", "docx", "txt", "md", "html", "xlsx", ...IMAGE_FORMATS] as const;

export type ImageFormat = (typeof IMAGE_FORMATS)[number];
export type UploadedDocumentFormat = (typeof DOCUMENT_FORMATS)[number];

export function documentFormat(value: unknown): UploadedDocumentFormat | undefined {
  if (typeof value !== "string") return undefined;
  const lower = value.toLowerCase().replace(/^image\//, "");
  if (lower === "svg+xml") return "svg";
  if (lower === "jpg") return "jpeg";
  if (lower === "htm") return "html";
  if (lower === "markdown") return "md";
  return DOCUMENT_FORMATS.find((format) => format === lower);
}

export function isImageFormat(format: unknown): format is ImageFormat {
  return IMAGE_FORMATS.some((image) => image === format);
}

export function itemDocumentFormat(dataType: unknown, url?: string): UploadedDocumentFormat | undefined {
  const format = documentFormat(dataType);
  if (format || !url) return format;
  try {
    return documentFormat(/\.([a-z0-9]{1,12})$/i.exec(new URL(url).pathname)?.[1]);
  } catch {
    return undefined;
  }
}
