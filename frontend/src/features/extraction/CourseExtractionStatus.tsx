import { Database, RefreshCw } from "lucide-react";
import { extractableContentTypes, type CourseDocument } from "../upload/courses";

export default function CourseExtractionStatus({ course, busy, indexing, onExtract, onIndex }: {
  course: CourseDocument;
  busy: boolean;
  indexing: boolean;
  onExtract: (id: string) => void | Promise<void>;
  onIndex: (id: string) => void | Promise<void>;
}) {
  return <div className="course-extraction-status" aria-live="polite">
    <span>{indexing ? "Indexation pour la recherche…" : busy ? "Extraction en cours…" : course.status}</span>
    {!busy && !indexing && extractableContentTypes.has(course.contentType)
      && (course.extractionStatus === "pending" || course.extractionStatus === "failed" || course.extractionStatus === "unsupported")
      && <button className="secondary-button" type="button"
      onClick={() => { void onExtract(course.id); }} title="Réessayer le traitement du document">
      <RefreshCw size={16} /> Réessayer
    </button>}
    {!busy && !indexing && course.extractionStatus === "extracted" && <button className="secondary-button" type="button"
      onClick={() => { void onIndex(course.id); }} title="Indexer le texte extrait pour la recherche">
      <Database size={16} /> Indexer pour la recherche
    </button>}
    {course.extractionError && <p role="alert">{course.extractionError}</p>}
    {course.extractionStatus === "image_only" && <p className="course-extraction-note">
      Aucun texte OCR détecté. L’image originale est conservée; l’analyse visuelle dans la discussion n’est pas encore connectée.
    </p>}
    {course.extractionReport && <p>
      Rapport : {course.extractionReport.duration_ms} ms · {course.extractionReport.source_count} source(s)
      {course.extractionReport.average_ocr_confidence !== null
        && ` · Confiance OCR moyenne : ${Math.round(course.extractionReport.average_ocr_confidence * 100)} %`}
      {course.extractionReport.pages.filter((page) => page.error).map((page) =>
        <span key={`${page.locator_type}-${page.locator}`}> · {page.locator} : {page.error}</span>)}
    </p>}
  </div>;
}