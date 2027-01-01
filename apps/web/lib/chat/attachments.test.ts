import { describe, expect, it } from "vitest";
import { i18n } from "@overtchat/shared/i18n";
import {
  getDataTransferFiles,
  hasDataTransferFiles,
  humanMediaLabel,
  isSupportedAttachment,
  isSupportedDocument,
} from "./attachments";

function file(name: string, type = ""): File {
  return new File(["hello"], name, { type });
}

describe("attachment helpers", () => {
  it("accepts supported files by MIME type", () => {
    expect(isSupportedAttachment(file("screenshot.png", "image/png"))).toBe(true);
    expect(isSupportedAttachment(file("notes.txt", "text/plain"))).toBe(true);
    expect(isSupportedAttachment(file("report.pdf", "application/pdf"))).toBe(true);
  });

  it("accepts supported files by extension when MIME type is missing", () => {
    expect(isSupportedAttachment(file("report.pdf"))).toBe(true);
    expect(isSupportedAttachment(file("document.docx"))).toBe(true);
    expect(isSupportedAttachment(file("sheet.xlsx"))).toBe(true);
    expect(isSupportedAttachment(file("script.ts"))).toBe(true);
  });

  it("rejects unsupported files", () => {
    expect(isSupportedAttachment(file("movie.mp4", "video/mp4"))).toBe(false);
  });

  /**
   * An archive becomes many files, and only messages can take several from one
   * upload. Browsers name its type in different ways or not at all, so all
   * three must be recognized: with only one of them, archives would fail for
   * some people.
   */
  it("takes ZIP archives in a message but not as a project file", () => {
    for (const archive of [
      file("archive.zip", "application/zip"),
      file("archive.zip", "application/x-zip-compressed"),
      file("archive.zip"),
    ]) {
      expect(isSupportedAttachment(archive)).toBe(true);
      expect(isSupportedDocument(archive)).toBe(false);
    }
  });

  it("detects and extracts file items from a data transfer", () => {
    const png = file("screenshot.png", "image/png");
    const data = {
      types: ["Files"],
      files: [],
      items: [{ kind: "file", getAsFile: () => png }],
    } as unknown as DataTransfer;

    expect(hasDataTransferFiles(data)).toBe(true);
    expect(getDataTransferFiles(data)).toEqual([png]);
  });

  it("skips dropped directories", () => {
    const data = {
      types: ["Files"],
      files: [],
      items: [
        {
          kind: "file",
          webkitGetAsEntry: () => ({ isDirectory: true }),
          getAsFile: () => file("folder"),
        },
      ],
    } as unknown as DataTransfer;

    expect(getDataTransferFiles(data)).toEqual([]);
  });

  it("names common file types for people", () => {
    expect(
      [
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/json",
        "application/zip",
        "application/octet-stream",
        "image/png",
        "image/svg+xml",
        "text/x-python",
        "text/csv",
        "application/x-unknown",
        undefined,
      ].map((mediaType) => humanMediaLabel(mediaType, i18n.t)),
    ).toEqual([
      "PowerPoint presentation",
      "JSON",
      "ZIP archive",
      "File",
      "PNG image",
      "SVG image",
      "PYTHON",
      "CSV",
      "application/x-unknown",
      "File",
    ]);
  });
});
