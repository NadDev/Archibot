import { apiFetch } from "../../api";

export type AssistantCitation = {
  source_id: string;
  excerpt: string;
  score: number;
  page_number: number | null;
  locator_type: "page" | "slide" | "section" | "chapter" | "image" | null;
  locator: string | null;
};

export type CourseStudyMode = "summary" | "quiz";

export type CourseStudyQuestion = {
  question: string;
  choices: string[];
  correct_index: number;
  explanation: string;
  citations: AssistantCitation[];
};

export type CourseStudyResponse = {
  course_id: string;
  mode: CourseStudyMode;
  summary: string;
  summary_citations: AssistantCitation[];
  questions: CourseStudyQuestion[];
};

export type AssistantSection = {
  text: string;
  citations: AssistantCitation[];
};

export type AssistantAnswer = {
  schema_version: string;
  cours: AssistantSection;
  documents_projet: AssistantSection;
  regle_generale: AssistantSection;
  source_reglementaire_locale: AssistantSection;
  warning_no_source: string | null;
  generation_status: "generated" | "retrieval_only" | "no_sources";
};

export type AssistantProjectContext = {
  name: string;
  project_type: string;
  location: string | null;
  summary: string;
};

export type ConversationMessage = {
  role: "user" | "assistant";
  content: string;
};

export type IngestSourceType = "general" | "local_regulation";

export async function generateCourseStudy(courseId: string, mode: CourseStudyMode): Promise<CourseStudyResponse> {
  const response = await apiFetch(`v1/courses/${encodeURIComponent(courseId)}/study`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { detail?: unknown } | null;
    throw new Error(typeof body?.detail === "string" ? body.detail : `Erreur API (${response.status}).`);
  }
  return response.json() as Promise<CourseStudyResponse>;
}

function splitSourceText(text: string, maxLength = 1200): string[] {
  const words = text.trim().split(/\s+/);
  const chunks: string[] = [];
  let current = "";
  for (const word of words) {
    if (word.length > maxLength) {
      if (current) chunks.push(current);
      for (let offset = 0; offset < word.length; offset += maxLength) {
        chunks.push(word.slice(offset, offset + maxLength));
      }
      current = "";
      continue;
    }
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxLength) {
      chunks.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export async function ingestTextSource({
  projectId,
  title,
  text,
  sourceType,
  locality,
}: {
  projectId: string;
  title: string;
  text: string;
  sourceType: IngestSourceType;
  locality?: string;
}): Promise<{ inserted: number }> {
  const sourceId = `${title.trim()} [archiprof:${crypto.randomUUID()}]`;
  const ingestedAt = new Date().toISOString();
  const chunks = splitSourceText(text).map((chunk, index) => ({
    text: chunk,
    metadata: {
      source_type: sourceType,
      source_id: sourceId,
      project_id: projectId,
      doc_version: "v1",
      locality: sourceType === "local_regulation" ? locality?.trim() || null : null,
      chunk_index: index + 1,
      source_order: index + 1,
      ingested_at: ingestedAt,
      visibility: "private",
    },
  }));
  const response = await apiFetch("v1/ingestion/chunks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chunks }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { detail?: unknown } | null;
    throw new Error(typeof payload?.detail === "string" ? payload.detail : `L’enregistrement a échoué (${response.status}).`);
  }
  return response.json() as Promise<{ inserted: number }>;
}

export async function askAssistant(
  question: string,
  projectId: string,
  projectContext?: AssistantProjectContext,
  imageFiles: File[] = [],
  conversationHistory: ConversationMessage[] = [],
): Promise<AssistantAnswer> {
  const imageAttachments = await Promise.all(imageFiles.map(async (file) => {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Lecture de l’image impossible."));
      reader.onerror = () => reject(new Error("Lecture de l’image impossible."));
      reader.readAsDataURL(file);
    });
    return { content_type: file.type, data: dataUrl.slice(dataUrl.indexOf(",") + 1) };
  }));
  const response = await apiFetch("v1/assistant/answer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question,
      project_id: projectId,
      top_k: 5,
      ...(conversationHistory.length ? { conversation_history: conversationHistory } : {}),
      ...(projectContext ? { project_context: projectContext } : {}),
      ...(imageAttachments.length ? { image_attachments: imageAttachments } : {}),
    }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null) as { detail?: unknown } | null;
    const detail = typeof body?.detail === "string" ? body.detail : `Erreur API (${response.status}).`;
    throw new Error(detail);
  }

  return await response.json() as AssistantAnswer;
}