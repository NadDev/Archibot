import { apiFetch } from "../../api";
import type { AssistantCitation, AssistantProjectContext } from "../assistant/api";

export type ProjectExercise = {
  project_id: string;
  title: string;
  prompt: string;
  objective: string;
  difficulty: "débutant" | "intermédiaire" | "avancé";
  criteria: string[];
  citations: AssistantCitation[];
};

export type ProjectExerciseCorrection = {
  feedback: string;
  strengths: string[];
  next_steps: string[];
  citations: AssistantCitation[];
};

export type ProjectExerciseSource = {
  sourceMode: "project" | "document" | "question";
  documentId: string | null;
  sourceQuestion: string;
  includeDocuments: boolean;
};

export type ProjectExerciseOptions = ProjectExerciseSource & {
  focus: string;
  topic: string;
};

async function readApiError(response: Response): Promise<Error> {
  const body = await response.json().catch(() => null) as { detail?: unknown } | null;
  return new Error(typeof body?.detail === "string" ? body.detail : `Erreur API (${response.status}).`);
}

export async function generateProjectExercise(
  projectId: string,
  projectContext: AssistantProjectContext,
  options: ProjectExerciseOptions,
): Promise<ProjectExercise> {
  const response = await apiFetch(`v1/projects/${encodeURIComponent(projectId)}/exercises/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project_context: projectContext,
      focus: options.focus,
      topic: options.topic,
      source_mode: options.sourceMode,
      document_id: options.documentId,
        include_documents: options.includeDocuments,
      source_question: options.sourceQuestion,
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw await readApiError(response);
  return response.json() as Promise<ProjectExercise>;
}

export async function correctProjectExercise(
  projectId: string,
  projectContext: AssistantProjectContext,
  exercise: Pick<ProjectExercise, "prompt" | "criteria">,
  studentAnswer: string,
  source: ProjectExerciseSource,
): Promise<ProjectExerciseCorrection> {
  const response = await apiFetch(`v1/projects/${encodeURIComponent(projectId)}/exercises/correction`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project_context: projectContext,
      exercise_prompt: exercise.prompt,
      criteria: exercise.criteria,
      student_answer: studentAnswer,
      source_mode: source.sourceMode,
      document_id: source.documentId,
        include_documents: source.includeDocuments,
      source_question: source.sourceQuestion,
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw await readApiError(response);
  return response.json() as Promise<ProjectExerciseCorrection>;
}