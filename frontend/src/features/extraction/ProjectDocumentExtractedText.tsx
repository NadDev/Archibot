import { supabase } from "../../supabase";
import type { ProjectDocument } from "../upload/projects";
import DocumentExtractedText, { type ExtractedChunk } from "./DocumentExtractedText";

export default function ProjectDocumentExtractedText({ document }: { document: ProjectDocument }) {
  return <DocumentExtractedText
    documentId={document.id}
    extractionStatus={document.extractionStatus}
    loadChunks={loadProjectDocumentChunks}
  />;
}

async function loadProjectDocumentChunks(documentId: string): Promise<ExtractedChunk[]> {
  if (!supabase) throw new Error("Connexion à la bibliothèque indisponible.");
  const { data, error } = await supabase
    .from("project_document_chunks")
    .select("text, locator, source_order, chunk_index")
    .eq("project_document_id", documentId)
    .order("source_order", { ascending: true })
    .order("chunk_index", { ascending: true });
  if (error) throw error;
  return (data ?? []) as ExtractedChunk[];
}
