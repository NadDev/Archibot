import { apiFetch } from "../../api";
import type { ExtractionReport, ExtractionStatus } from "../upload/courses";

type ExtractionResult = {
  course_id: string;
  status: Exclude<ExtractionStatus, "pending">;
  chunk_count: number;
  error: string | null;
  report: ExtractionReport;
};

export type EmbeddingBackfillResult = {
  course_id: string;
  embedding_model: string;
  embedded_count: number;
  has_more: boolean;
  next_offset: number | null;
};

export async function extractCourse(courseId: string): Promise<ExtractionResult> {
  const response = await apiFetch(`/v1/courses/${encodeURIComponent(courseId)}/extract`, {
    method: "POST",
    signal: AbortSignal.timeout(600_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : "Extraction indisponible. Réessaie.");
  }
  return response.json() as Promise<ExtractionResult>;
}

export async function backfillCourseEmbeddings(courseId: string, offset: number): Promise<EmbeddingBackfillResult> {
  const response = await apiFetch(
    `/v1/courses/${encodeURIComponent(courseId)}/embeddings/backfill?offset=${offset}`,
    { method: "POST", signal: AbortSignal.timeout(120_000) },
  );
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : "Indexation indisponible. Réessaie.");
  }
  return response.json() as Promise<EmbeddingBackfillResult>;
}