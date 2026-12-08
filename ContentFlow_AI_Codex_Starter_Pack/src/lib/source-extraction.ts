import mammoth from "mammoth";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import * as yauzl from "yauzl";
import type { SourceMaterial } from "@/db/schema";

type SourceType = SourceMaterial["sourceType"];

export const MAX_SOURCE_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_EXTRACTED_TEXT_BYTES = 1024 * 1024;
export const MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
export const MAX_DOCX_ENTRIES = 500;
export const MAX_PDF_PAGES = 200;
export const MAX_JSON_REQUEST_BYTES = MAX_EXTRACTED_TEXT_BYTES + 16 * 1024;
export const MAX_MULTIPART_REQUEST_BYTES = MAX_SOURCE_FILE_BYTES + 128 * 1024;

export class MaterialProcessingError extends Error {
  constructor(message: string, readonly status = 422) {
    super(message);
    this.name = "MaterialProcessingError";
  }
}

const supportedMimeTypes: Record<Exclude<SourceType, "text">, string[]> = {
  txt: ["text/plain", "application/octet-stream"],
  docx: [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/octet-stream",
  ],
  pdf: ["application/pdf", "application/octet-stream"],
};

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte);
}

function assertTextSize(text: string): string {
  const size = Buffer.byteLength(text, "utf8");
  if (size > MAX_EXTRACTED_TEXT_BYTES) {
    throw new MaterialProcessingError("Извлечённый текст превышает лимит 1 MiB.", 413);
  }
  if (!text.trim()) {
    throw new MaterialProcessingError("В документе не найден текст.");
  }
  return text;
}

function decodeText(bytes: Uint8Array): string {
  try {
    let text: string;
    if (startsWith(bytes, [0xff, 0xfe])) {
      text = new TextDecoder("utf-16le", { fatal: true }).decode(bytes.subarray(2));
    } else if (startsWith(bytes, [0xfe, 0xff])) {
      const content = bytes.subarray(2);
      if (content.byteLength % 2 !== 0) {
        throw new TypeError("Invalid UTF-16 byte length.");
      }
      const littleEndian = Uint8Array.from(content);
      for (let index = 0; index < littleEndian.length; index += 2) {
        [littleEndian[index], littleEndian[index + 1]] = [littleEndian[index + 1], littleEndian[index]];
      }
      text = new TextDecoder("utf-16le", { fatal: true }).decode(littleEndian);
    } else {
      const content = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? bytes.subarray(3) : bytes;
      text = new TextDecoder("utf-8", { fatal: true }).decode(content);
    }

    if (text.includes("\0")) {
      throw new TypeError("Null bytes are not valid in a text material.");
    }
    return text;
  } catch {
    throw new MaterialProcessingError("Не удалось прочитать TXT. Поддерживаются UTF-8 и UTF-16 с BOM.");
  }
}

export function detectFileType(filename: string, declaredMimeType: string, bytes: Uint8Array): Exclude<SourceType, "text"> {
  const extension = filename.split(".").pop()?.toLowerCase();
  if (extension !== "txt" && extension !== "docx" && extension !== "pdf") {
    throw new MaterialProcessingError("Поддерживаются только файлы TXT, DOCX и PDF.", 415);
  }

  const type = extension as "txt" | "docx" | "pdf";
  const declared = declaredMimeType.split(";")[0].trim().toLowerCase();
  if (declared && !supportedMimeTypes[type].includes(declared)) {
    throw new MaterialProcessingError("Тип файла не соответствует его содержимому.", 415);
  }

  if (type === "pdf" && !startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    throw new MaterialProcessingError("Файл не является PDF-документом.", 415);
  }

  if (type === "docx") {
    inspectDocxArchive(bytes);
  }

  if (type === "txt") {
    decodeText(bytes);
  }

  return type;
}

function inspectDocxArchive(bytes: Uint8Array): void {
  if (!startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || bytes.byteLength < 22) {
    throw new MaterialProcessingError("Файл DOCX повреждён или имеет неверный формат.", 415);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minimumEndOffset = Math.max(0, bytes.byteLength - 65_557);
  let endOffset = -1;
  for (let offset = bytes.byteLength - 22; offset >= minimumEndOffset; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      endOffset = offset;
      break;
    }
  }

  if (endOffset < 0) {
    throw new MaterialProcessingError("Архив DOCX повреждён.");
  }

  const commentLength = view.getUint16(endOffset + 20, true);
  const diskNumber = view.getUint16(endOffset + 4, true);
  const directoryDisk = view.getUint16(endOffset + 6, true);
  const entriesOnDisk = view.getUint16(endOffset + 8, true);
  const entryCount = view.getUint16(endOffset + 10, true);
  const directorySize = view.getUint32(endOffset + 12, true);
  const directoryOffset = view.getUint32(endOffset + 16, true);
  if (
    endOffset + 22 + commentLength !== bytes.byteLength ||
    diskNumber !== 0 ||
    directoryDisk !== 0 ||
    entriesOnDisk !== entryCount ||
    entryCount === 0xffff ||
    directorySize === 0xffffffff ||
    directoryOffset === 0xffffffff ||
    entryCount > MAX_DOCX_ENTRIES ||
    directoryOffset + directorySize > endOffset
  ) {
    throw new MaterialProcessingError("Архив DOCX превышает безопасные ограничения.", 413);
  }

  const filenames = new Set<string>();
  let totalUncompressedBytes = 0;
  let offset = directoryOffset;
  const directoryEnd = directoryOffset + directorySize;

  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > directoryEnd || view.getUint32(offset, true) !== 0x02014b50) {
      throw new MaterialProcessingError("Архив DOCX повреждён.");
    }

    const flags = view.getUint16(offset + 8, true);
    const compressionMethod = view.getUint16(offset + 10, true);
    const compressedBytes = view.getUint32(offset + 20, true);
    const uncompressedBytes = view.getUint32(offset + 24, true);
    const filenameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const entryCommentLength = view.getUint16(offset + 32, true);
    const diskStart = view.getUint16(offset + 34, true);
    const entryEnd = offset + 46 + filenameLength + extraLength + entryCommentLength;
    if (
      entryEnd > directoryEnd ||
      diskStart !== 0 ||
      (flags & 0x0001) !== 0 ||
      (compressionMethod !== 0 && compressionMethod !== 8) ||
      compressedBytes === 0xffffffff ||
      uncompressedBytes === 0xffffffff
    ) {
      throw new MaterialProcessingError("Архив DOCX содержит неподдерживаемые или небезопасные данные.", 415);
    }

    const filenameBytes = bytes.subarray(offset + 46, offset + 46 + filenameLength);
    let filename: string;
    try {
      filename = (flags & 0x0800) !== 0
        ? new TextDecoder("utf-8", { fatal: true }).decode(filenameBytes)
        : new TextDecoder("ascii", { fatal: true }).decode(filenameBytes);
    } catch {
      throw new MaterialProcessingError("Архив DOCX содержит некорректное имя файла.");
    }

    const normalizedName = filename.replace(/\\/g, "/");
    if (
      normalizedName.startsWith("/") ||
      normalizedName.split("/").some((part) => part === "..") ||
      filenames.has(normalizedName) ||
      /(?:^|\/)vbaProject\.bin$/i.test(normalizedName)
    ) {
      throw new MaterialProcessingError("Архив DOCX содержит недопустимый или активный файл.", 415);
    }
    filenames.add(normalizedName);

    totalUncompressedBytes += uncompressedBytes;
    if (
      uncompressedBytes > MAX_DOCX_UNCOMPRESSED_BYTES / 2 ||
      totalUncompressedBytes > MAX_DOCX_UNCOMPRESSED_BYTES ||
      (uncompressedBytes > 1024 * 1024 && uncompressedBytes / Math.max(compressedBytes, 1) > 200)
    ) {
      throw new MaterialProcessingError("Распакованный DOCX превышает безопасные ограничения.", 413);
    }

    offset = entryEnd;
  }

  if (
    offset !== directoryEnd ||
    !filenames.has("[Content_Types].xml") ||
    !filenames.has("word/document.xml")
  ) {
    throw new MaterialProcessingError("Файл DOCX повреждён или не содержит документа.");
  }
}

async function verifyDocxExpandedSize(bytes: Uint8Array): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    yauzl.fromBuffer(
      Buffer.from(bytes),
      { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true },
      (openError, zipFile) => {
        if (openError || !zipFile) {
          reject(new MaterialProcessingError("Архив DOCX повреждён."));
          return;
        }

        let finished = false;
        let entriesRead = 0;
        let totalRead = 0;
        const names = new Set<string>();

        const fail = (error: Error) => {
          if (finished) {
            return;
          }
          finished = true;
          zipFile.close();
          reject(error);
        };

        zipFile.on("error", () => fail(new MaterialProcessingError("Архив DOCX повреждён.")));
        zipFile.on("end", () => {
          if (!names.has("[Content_Types].xml") || !names.has("word/document.xml")) {
            fail(new MaterialProcessingError("Файл DOCX не содержит основного документа."));
            return;
          }
          finished = true;
          zipFile.close();
          resolve();
        });
        zipFile.on("entry", (entry: yauzl.Entry) => {
          entriesRead += 1;
          const name = entry.fileName;
          const isDirectory = name.endsWith("/");
          const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
          const unsafeName =
            name.startsWith("/") ||
            name.includes("\\") ||
            name.split("/").some((part) => part === "..") ||
            (unixMode & 0xf000) === 0xa000;

          if (
            entriesRead > MAX_DOCX_ENTRIES ||
            unsafeName ||
            names.has(name) ||
            entry.isEncrypted() ||
            !entry.canDecodeFileData() ||
            entry.uncompressedSize > MAX_DOCX_UNCOMPRESSED_BYTES / 2 ||
            entry.uncompressedSize > MAX_DOCX_UNCOMPRESSED_BYTES - totalRead
          ) {
            fail(new MaterialProcessingError("Архив DOCX превышает безопасные ограничения.", 413));
            return;
          }
          names.add(name);

          if (isDirectory) {
            zipFile.readEntry();
            return;
          }

          zipFile.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) {
              fail(new MaterialProcessingError("Не удалось прочитать архив DOCX."));
              return;
            }

            let entryRead = 0;
            stream.on("data", (chunk: Buffer) => {
              entryRead += chunk.byteLength;
              totalRead += chunk.byteLength;
              if (
                entryRead > MAX_DOCX_UNCOMPRESSED_BYTES / 2 ||
                totalRead > MAX_DOCX_UNCOMPRESSED_BYTES
              ) {
                stream.destroy();
                fail(new MaterialProcessingError("Распакованный DOCX превышает лимит 50 MiB.", 413));
              }
            });
            stream.on("error", () => fail(new MaterialProcessingError("Не удалось прочитать архив DOCX.")));
            stream.on("end", () => {
              if (finished) {
                return;
              }
              if (entryRead !== entry.uncompressedSize) {
                fail(new MaterialProcessingError("Архив DOCX повреждён."));
                return;
              }
              zipFile.readEntry();
            });
          });
        });

        if (zipFile.entryCount > MAX_DOCX_ENTRIES) {
          fail(new MaterialProcessingError("В DOCX слишком много элементов.", 413));
          return;
        }
        zipFile.readEntry();
      },
    );
  });
}

async function extractDocxText(bytes: Uint8Array): Promise<string> {
  try {
    await verifyDocxExpandedSize(bytes);
    const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    return assertTextSize(result.value.trim());
  } catch (error) {
    if (error instanceof MaterialProcessingError) {
      throw error;
    }
    throw new MaterialProcessingError("Не удалось извлечь текст из DOCX. Проверьте файл.");
  }
}

async function extractPdfText(bytes: Uint8Array): Promise<string> {
  let loadingTask: ReturnType<typeof getDocument> | undefined;
  try {
    loadingTask = getDocument({
      data: Uint8Array.from(bytes),
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
    });
    const pdf = await loadingTask.promise;
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new MaterialProcessingError(`PDF содержит больше ${MAX_PDF_PAGES} страниц.`, 413);
    }

    const textParts: string[] = [];
    let textBytes = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const reader = page.streamTextContent({ includeMarkedContent: false }).getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          for (const item of value.items) {
            if (!("str" in item) || !item.str) {
              continue;
            }
            const part = `${item.str}${item.hasEOL ? "\n" : " "}`;
            textBytes += Buffer.byteLength(part, "utf8");
            if (textBytes > MAX_EXTRACTED_TEXT_BYTES) {
              throw new MaterialProcessingError("Извлечённый текст превышает лимит 1 MiB.", 413);
            }
            textParts.push(part);
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
        page.cleanup();
      }
    }

    const extracted = textParts.join("").trim();
    if (!extracted) {
      throw new MaterialProcessingError("В PDF не найден текстовый слой; распознавание OCR пока не поддерживается.");
    }
    return assertTextSize(extracted);
  } catch (error) {
    if (error instanceof MaterialProcessingError) {
      throw error;
    }
    throw new MaterialProcessingError("Не удалось прочитать PDF. Проверьте, что файл не повреждён.");
  } finally {
    if (loadingTask) {
      await loadingTask.destroy();
    }
  }
}

export async function extractSourceText(
  sourceType: Exclude<SourceType, "text">,
  bytes: Uint8Array,
): Promise<string> {
  if (sourceType === "txt") {
    return assertTextSize(decodeText(bytes));
  }
  if (sourceType === "docx") {
    return extractDocxText(bytes);
  }
  return extractPdfText(bytes);
}
