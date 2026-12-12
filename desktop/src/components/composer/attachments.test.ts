import { afterEach, describe, expect, it, vi } from "vitest";
import { filesToAttachmentPaths } from "./attachments";

const g = globalThis as unknown as { window?: unknown };

afterEach(() => {
  delete g.window;
  vi.restoreAllMocks();
});

describe("filesToAttachmentPaths", () => {
  it("passes real on-disk paths through untouched", async () => {
    g.window = {
      witness: { getPathForFile: (f: File) => `C:\\imgs\\${f.name}` },
    };
    const file = new File(["x"], "a.png", { type: "image/png" });
    const { paths, failed } = await filesToAttachmentPaths([file]);
    expect(failed).toBe(0);
    expect(paths).toEqual(["C:\\imgs\\a.png"]);
  });

  it("materializes clipboard-pasted bytes instead of keeping the bare name", async () => {
    // Regression: getPathForFile("") for pasted screenshots left the
    // attachment path as "image.png", which the server could not find
    // and silently dropped — the image never reached the history.
    const save = vi.fn(async (name: string, data: ArrayBuffer) => {
      expect(name).toBe("image.png");
      expect(new Uint8Array(data).length).toBe(3);
      return "C:\\userData\\attachments\\image.png-1-ab12cd.png";
    });
    g.window = {
      witness: { getPathForFile: () => "", saveAttachmentFile: save },
    };
    const file = new File(["abc"], "image.png", { type: "image/png" });
    const { paths, failed } = await filesToAttachmentPaths([file]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(failed).toBe(0);
    expect(paths).toEqual(["C:\\userData\\attachments\\image.png-1-ab12cd.png"]);
  });

  it("counts a file as failed when bytes cannot be saved", async () => {
    g.window = {
      witness: {
        getPathForFile: () => "",
        saveAttachmentFile: async () => {
          throw new Error("disk full");
        },
      },
    };
    const file = new File(["abc"], "image.png", { type: "image/png" });
    const { paths, failed } = await filesToAttachmentPaths([file]);
    expect(paths).toEqual([]);
    expect(failed).toBe(1);
  });
});
