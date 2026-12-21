import { supabase } from "../../supabase";
import { extractionLabels, type ExtractionReport, type ExtractionStatus } from "./courses";
import { documentContentType, documentExtension, MAX_DOCUMENT_FILE_SIZE } from "./documentFiles";

export type ProjectDocument = {
  id: string;
  name: string;
  meta: string;
  state: string;
  icon: "pdf" | "image";
  storagePath: string;
  contentType: string;
  fileSize: number;
  extractionStatus: ExtractionStatus;
  extractionError: string | null;
  extractionReport: ExtractionReport | null;
};

export type ProjectDocumentRow = {
  id: string;
  project_id: string;
  title: string;
  storage_path: string;
  content_type: string;
  file_size: number;
  created_at: string;
  extraction_status: ExtractionStatus;
  extraction_error: string | null;
  extraction_report: ExtractionReport | null;
};

export const projectDocumentColumns = "id, project_id, title, storage_path, content_type, file_size, created_at, extraction_status, extraction_error, extraction_report";
const projectBucket = "project-documents";

export function mapProjectDocument(row: ProjectDocumentRow): ProjectDocument {
  return {
    id: row.id,
    name: row.title,
    meta: `${(row.file_size / (1024 * 1024)).toFixed(1)} Mo · Ajouté le ${new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(new Date(row.created_at))}`,
    state: extractionLabels[row.extraction_status],
    icon: row.content_type.startsWith("image/") ? "image" : "pdf",
    storagePath: row.storage_path,
    contentType: row.content_type,
    fileSize: row.file_size,
    extractionStatus: row.extraction_status,
    extractionError: row.extraction_error,
    extractionReport: row.extraction_report?.schema_version ? row.extraction_report : null,
  };
}

export async function uploadProjectDocument(file: File, userId: string, projectId: string): Promise<ProjectDocument> {
  if (!supabase) throw new Error("Connexion indisponible.");
  const contentType = documentContentType(file.name);
  const extension = documentExtension(file.name);
  if (!contentType || !extension || file.size <= 0 || file.size > MAX_DOCUMENT_FILE_SIZE || file.name.length > 255) {
    throw new Error("Format non accepté ou taille hors limite (50 Mo).");
  }

  const storagePath = `${userId}/${projectId}/${crypto.randomUUID()}.${extension}`;
  const { error: uploadError } = await supabase.storage.from(projectBucket)
    .upload(storagePath, file, { contentType, upsert: false });
  if (uploadError) throw uploadError;

  const { data, error } = await supabase.from("project_documents").insert({
    project_id: projectId,
    title: file.name,
    storage_path: storagePath,
    content_type: contentType,
    file_size: file.size,
  }).select(projectDocumentColumns).single();
  if (error) {
    await supabase.storage.from(projectBucket).remove([storagePath]);
    throw error;
  }
  return mapProjectDocument(data as ProjectDocumentRow);
}