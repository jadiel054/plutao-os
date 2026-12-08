import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/missions/ownership", () => ({ getOwnedMission: vi.fn() }));

import { getDb } from "@/lib/db";
import { getOwnedMission } from "@/lib/missions/ownership";
import {
  buildMissionArtifactValues,
  isPreviewableArtifactType,
  persistMissionExport,
} from "../missionArtifacts";
import { parseExportEvidence } from "../exportEvidence";
import { runExportTool } from "@/lib/runtime/tools/export";
import { resetStorage } from "@/lib/runtime/tools/storage";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const MISSION_ID = "22222222-2222-4222-8222-222222222222";
const EXEC_ID = "test-export-exec";

function makeDb(existing: Array<{ id: string; size: number; metadata: unknown }>) {
  const returning = vi.fn().mockResolvedValue([{ id: "artifact-1" }]);
  const values = vi.fn().mockReturnValue({ returning });
  const insert = vi.fn().mockReturnValue({ values });
  const where = vi.fn().mockResolvedValue(existing);
  const from = vi.fn().mockReturnValue({ where });
  const select = vi.fn().mockReturnValue({ from });
  return { db: { insert, select }, insert, values, returning, select, from, where };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStorage();
  vi.mocked(getOwnedMission).mockResolvedValue({ id: MISSION_ID } as never);
});

describe("buildMissionArtifactValues", () => {
  it("stores html/markdown verbatim as text", () => {
    const values = buildMissionArtifactValues({
      userId: USER_ID,
      missionId: MISSION_ID,
      name: "pagina.html",
      path: "exports/pagina.html",
      format: "html",
      content: Buffer.from("<!DOCTYPE html><p>oi</p>", "utf-8"),
    });
    expect(values.type).toBe("text/html");
    expect(values.content).toBe("<!DOCTYPE html><p>oi</p>");
    expect(values.metadata).toEqual({ source: "mission_export", path: "exports/pagina.html", format: "html" });
  });

  it("stores pdf/xlsx as base64 with encoding metadata", () => {
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const values = buildMissionArtifactValues({
      userId: USER_ID,
      missionId: MISSION_ID,
      name: "doc.pdf",
      path: "exports/doc.pdf",
      format: "pdf",
      content: bytes,
    });
    expect(values.type).toBe("application/pdf");
    expect(values.content).toBe(bytes.toString("base64"));
    expect(values.metadata).toMatchObject({ isBinary: true, encoding: "base64" });
    expect(Buffer.from(values.content, "base64")).toEqual(bytes);
  });

  it("marks base64 artifacts as not previewable as text", () => {
    expect(isPreviewableArtifactType("text/html", null)).toBe(true);
    expect(isPreviewableArtifactType("text/markdown", undefined)).toBe(true);
    expect(isPreviewableArtifactType("application/pdf", "base64")).toBe(false);
    expect(isPreviewableArtifactType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "base64")).toBe(false);
  });
});

describe("persistMissionExport", () => {
  it("inserts a mission-owned artifact row and returns its id", async () => {
    const mock = makeDb([]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);

    const id = await persistMissionExport({
      userId: USER_ID,
      missionId: MISSION_ID,
      name: "pagina.html",
      path: "exports/pagina.html",
      format: "html",
      content: Buffer.from("<p>oi</p>", "utf-8"),
    });

    expect(id).toBe("artifact-1");
    expect(mock.values).toHaveBeenCalledTimes(1);
    expect(mock.values.mock.calls[0][0]).toMatchObject({
      userId: USER_ID,
      missionId: MISSION_ID,
      name: "pagina.html",
      type: "text/html",
      content: "<p>oi</p>",
    });
  });

  it("reuses the existing row on dispatcher retry instead of duplicating", async () => {
    const mock = makeDb([
      { id: "artifact-9", size: 9, metadata: { source: "mission_export", path: "exports/pagina.html", format: "html" } },
    ]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);

    const id = await persistMissionExport({
      userId: USER_ID,
      missionId: MISSION_ID,
      name: "pagina.html",
      path: "exports/pagina.html",
      format: "html",
      content: Buffer.from("<p>oi</p>", "utf-8"),
    });

    expect(id).toBe("artifact-9");
    expect(mock.insert).not.toHaveBeenCalled();
  });

  it("never persists an artifact for a mission the user does not own", async () => {
    const mock = makeDb([]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    vi.mocked(getOwnedMission).mockResolvedValue(null as never);

    const id = await persistMissionExport({
      userId: USER_ID,
      missionId: MISSION_ID,
      name: "pagina.html",
      path: "exports/pagina.html",
      format: "html",
      content: Buffer.from("<p>oi</p>", "utf-8"),
    });

    expect(id).toBeNull();
    expect(mock.insert).not.toHaveBeenCalled();
  });
});

describe("runExportTool with missionId", () => {
  it("persists the artifact and returns its id in the tool output", async () => {
    const mock = makeDb([]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);

    const res = await runExportTool(
      "files.export_html",
      JSON.stringify({ filename: "pagina.html", title: "T", content: "<p>oi</p>" }),
      EXEC_ID,
      USER_ID,
      MISSION_ID
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      const output = JSON.parse(res.output) as Record<string, unknown>;
      expect(output.path).toBe("exports/pagina.html");
      expect(output.artifactId).toBe("artifact-1");
    }
    expect(mock.values.mock.calls[0][0]).toMatchObject({
      missionId: MISSION_ID,
      name: "pagina.html",
      type: "text/html",
    });
    expect(String(mock.values.mock.calls[0][0].content)).toContain("<!DOCTYPE html>");
  });

  it("fails the tool instead of declaring success without a durable artifact", async () => {
    const mock = makeDb([]);
    mock.returning.mockRejectedValue(new Error("db down"));
    vi.mocked(getDb).mockReturnValue(mock.db as never);

    const res = await runExportTool(
      "files.export_html",
      JSON.stringify({ filename: "pagina.html", title: "T", content: "<p>oi</p>" }),
      EXEC_ID,
      USER_ID,
      MISSION_ID
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("ARTIFACT_PERSIST_FAILED");
  });

  it("without missionId behaves as before (chat build, no persistence)", async () => {
    const mock = makeDb([]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);

    const res = await runExportTool(
      "files.export_html",
      JSON.stringify({ filename: "pagina.html", title: "T", content: "<p>oi</p>" }),
      EXEC_ID,
      USER_ID
    );

    expect(res.ok).toBe(true);
    expect(mock.insert).not.toHaveBeenCalled();
  });
});

describe("parseExportEvidence", () => {
  it("extracts path and artifactId from dispatcher evidence", () => {
    expect(
      parseExportEvidence(
        'tool:files.export_html → {"path":"exports/pagina_teste_cafe.html","sizeBytes":1859,"format":"html","artifactId":"abc-123"}'
      )
    ).toEqual({
      path: "exports/pagina_teste_cafe.html",
      format: "html",
      sizeBytes: 1859,
      artifactId: "abc-123",
    });
  });

  it("returns a ref without artifactId for pre-fix evidence", () => {
    expect(
      parseExportEvidence('tool:files.export_html → {"path":"exports/x.html","sizeBytes":10,"format":"html"}')
    ).toMatchObject({ path: "exports/x.html", artifactId: undefined });
  });

  it("returns null for non-export evidence", () => {
    expect(parseExportEvidence("DoD OK — evidências satisfazem os critérios")).toBeNull();
    expect(parseExportEvidence("tool:filesystem → ok")).toBeNull();
  });
});
