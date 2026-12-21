import { useEffect, useState } from "react";
import { supabase } from "../../supabase";
import type { CourseDocument } from "../upload/courses";

type CourseChunk = {
  text: string;
  locator: string;
  source_order: number;
  chunk_index: number;
};

export default function CourseExtractedText({ course }: { course: CourseDocument }) {
  const [chunks, setChunks] = useState<CourseChunk[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let active = true;
    if (course.extractionStatus !== "extracted" || !expanded) {
      setLoading(false);
      return () => { active = false; };
    }
    setChunks([]);
    setError("");
    setLoading(true);

    async function loadChunks() {
      if (!supabase) {
        setError("Connexion à la bibliothèque indisponible.");
        setLoading(false);
        return;
      }
      try {
        const { data, error: queryError } = await supabase
          .from("course_chunks")
          .select("text, locator, source_order, chunk_index")
          .eq("course_id", course.id)
          .order("source_order", { ascending: true })
          .order("chunk_index", { ascending: true });
        if (!active) return;
        if (queryError) setError("Le texte extrait est momentanément indisponible.");
        else setChunks((data ?? []) as CourseChunk[]);
      } catch {
        if (active) setError("Le texte extrait est momentanément indisponible.");
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadChunks();
    return () => { active = false; };
  }, [course.id, course.extractionStatus, expanded]);

  if (course.extractionStatus !== "extracted") return null;

  return <details className="course-extracted-text" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary><span>Texte extrait</span>{chunks.length > 0 && <small>{chunks.length} extraits</small>}</summary>
    {loading ? <p role="status">Chargement du texte…</p>
      : error ? <p role="alert">{error}</p>
        : chunks.length ? <div className="course-extracted-chunks">{chunks.map((chunk, index) =>
          <article key={`${chunk.source_order}-${chunk.chunk_index}`}>
            <h4>{chunk.locator || `Extrait ${index + 1}`}</h4>
            <p>{chunk.text}</p>
          </article>)}</div>
          : <p>Aucun texte extrait n’est disponible pour ce document.</p>}
  </details>;
}