import { useEffect, useState } from "react";
import type { ExtractionStatus } from "../upload/courses";

export type ExtractedChunk = {
  text: string;
  locator: string;
  source_order: number;
  chunk_index: number;
};

export default function DocumentExtractedText({ documentId, extractionStatus, loadChunks }: {
  documentId: string;
  extractionStatus: ExtractionStatus;
  loadChunks: (documentId: string) => Promise<ExtractedChunk[]>;
}) {
  const [chunks, setChunks] = useState<ExtractedChunk[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let active = true;
    if (extractionStatus !== "extracted" || !expanded) {
      setLoading(false);
      return () => { active = false; };
    }
    setChunks([]);
    setError("");
    setLoading(true);

    void loadChunks(documentId)
      .then((loadedChunks) => {
        if (active) setChunks(loadedChunks);
      })
      .catch(() => {
        if (active) setError("Le texte extrait est momentanément indisponible.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [documentId, extractionStatus, expanded, loadChunks]);

  if (extractionStatus !== "extracted") return null;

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
