import { supabase } from "../../supabase";
import type { CourseDocument } from "../upload/courses";
import DocumentExtractedText, { type ExtractedChunk } from "./DocumentExtractedText";

export default function CourseExtractedText({ course }: { course: CourseDocument }) {
  return <DocumentExtractedText
    documentId={course.id}
    extractionStatus={course.extractionStatus}
    loadChunks={loadCourseChunks}
  />;
}

async function loadCourseChunks(courseId: string): Promise<ExtractedChunk[]> {
  if (!supabase) throw new Error("Connexion à la bibliothèque indisponible.");
  const { data, error } = await supabase
    .from("course_chunks")
    .select("text, locator, source_order, chunk_index")
    .eq("course_id", courseId)
    .order("source_order", { ascending: true })
    .order("chunk_index", { ascending: true });
  if (error) throw error;
  return (data ?? []) as ExtractedChunk[];
}