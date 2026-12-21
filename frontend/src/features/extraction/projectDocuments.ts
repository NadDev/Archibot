import { apiFetch } from "../../api";
import type { ExtractionReport, ExtractionStatus } from "../upload/courses";

export type ProjectDocumentExtractionResult = {
  project_id: string;
  document_id: string;
  status: Exclude<ExtractionStatus, "pending">;
  chunk_count: number;
  error: string | null;
  report: ExtractionReport;
};

export async function extractProjectDocument(
  projectId: string,
  documentId: string,
): Promise<ProjectDocumentExtractionResult> {
  const response = await apiFetch(
    `/v1/projects/${encodeURIComponent(projectId)}/documents/${encodeURIComponent(documentId)}/extract`,
    { method: "POST", signal: AbortSignal.timeout(600_000) },
  );
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : "Extraction indisponible. Réessaie.");
  }
  return response.json() as Promise<ProjectDocumentExtractionResult>;
}
