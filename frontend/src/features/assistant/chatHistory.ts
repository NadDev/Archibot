import { supabase } from "../../supabase";
import type { AssistantAnswer } from "./api";

export type StoredChatMessage = {
  id: string;
  role: "student" | "assistant";
  content: string;
  image_names: string[];
  answer: AssistantAnswer | null;
  created_at: string;
};

export type ChatMessageToSave = {
  id: string;
  role: "student" | "assistant";
  content: string;
  imageNames?: string[];
  answer?: AssistantAnswer;
  createdAt: string;
};

export async function loadProjectChat(projectId: string): Promise<StoredChatMessage[]> {
  if (!supabase) throw new Error("La connexion à Supabase n’est pas configurée.");
  const { data, error } = await supabase
    .from("project_chat_messages")
    .select("id, role, content, image_names, answer, created_at")
    .eq("project_id", projectId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(2000);
  if (error) throw error;
  return (data ?? []) as StoredChatMessage[];
}

export async function saveProjectChatMessages(
  projectId: string,
  messages: ChatMessageToSave[],
): Promise<void> {
  if (!supabase) throw new Error("La connexion à Supabase n’est pas configurée.");
  if (!messages.length) return;
  const { error } = await supabase.from("project_chat_messages").upsert(
    messages.map((message) => ({
      id: message.id,
      project_id: projectId,
      role: message.role,
      content: message.content,
      image_names: message.imageNames ?? [],
      answer: message.answer ?? null,
      created_at: message.createdAt,
    })),
    { onConflict: "id", ignoreDuplicates: true },
  );
  if (error) throw error;
}
