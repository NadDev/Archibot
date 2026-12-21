import { supabase } from "../../supabase";

export type ProjectDocument = {
  id: string;
  name: string;
  meta: string;
  state: string;
  icon: "pdf" | "image";
  storagePath: string;
  contentType: string;
  fileSize: number;
};

export type ProjectDocumentRow = {
  id: string;
  project_id: string;
  title: string;
  storage_path: string;
  content_type: string;
  file_size: number;
  created_at: string;
};

export const projectDocumentColumns = "id, project_id, title, storage_path, content_type, file_size, created_at";
const projectBucket = "project-documents";
const projectMimeTypes: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  epub: "application/epub+zip",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export function mapProjectDocument(row: ProjectDocumentRow): ProjectDocument {
  return {
    id: row.id,
    name: row.title,
    meta: `${(row.file_size / (1024 * 1024)).toFixed(1)} Mo · Ajouté le ${new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(new Date(row.created_at))}`,
    state: "Fichier enregistré",
    icon: row.content_type.startsWith("image/") ? "image" : "pdf",
    storagePath: row.storage_path,
    contentType: row.content_type,
    fileSize: row.file_size,
  };
}

export async function uploadProjectDocument(file: File, userId: string, projectId: string): Promise<ProjectDocument> {
  if (!supabase) throw new Error("Connexion indisponible.");
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const contentType = projectMimeTypes[extension];
  if (!contentType || file.size <= 0 || file.size > 50 * 1024 * 1024 || file.name.length > 255) {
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