import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, CornerDownLeft, Download, ExternalLink, FileText } from "lucide-react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";

import { supabase } from "../../supabase";
import type { CourseDocument } from "../upload/courses";

type PreviewDocument = Pick<CourseDocument, "id" | "title" | "storagePath" | "contentType">;

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

export default function CourseDocumentPreview({ file, bucket = "user-courses", initialPage = 1 }: {
  file: PreviewDocument;
  bucket?: "user-courses" | "project-documents";
  initialPage?: number;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [pdfError, setPdfError] = useState("");
  const [pageNumber, setPageNumber] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [pageCount, setPageCount] = useState(0);
  const [pageWidth, setPageWidth] = useState(0);
  const pdfPageRef = useRef<HTMLDivElement>(null);

  function changePage(requestedPage: number) {
    const nextPage = Math.max(1, Math.min(pageCount, requestedPage));
    setPageNumber(nextPage);
    setPageInput(String(nextPage));
  }

  function goToPage() {
    const requestedPage = Number(pageInput);
    if (!pageCount || !Number.isInteger(requestedPage)) {
      setPageInput(String(pageNumber));
      return;
    }
    changePage(requestedPage);
  }

  useEffect(() => {
    let active = true;
    setUrl(null);
    setError("");
    setLoading(true);
    setPdfError("");
    setPageNumber(initialPage);
    setPageInput(String(initialPage));
    setPageCount(0);

    if (!supabase) {
      setError("Connexion au stockage indisponible.");
      setLoading(false);
      return () => { active = false; };
    }

    void supabase.storage.from(bucket).createSignedUrl(file.storagePath, 600)
      .then(({ data, error: signedUrlError }) => {
        if (!active) return;
        if (signedUrlError) {
          setError("Aperçu indisponible. Vérifie l’accès au fichier ou télécharge-le depuis la bibliothèque.");
        } else {
          setUrl(data.signedUrl);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setError("Aperçu indisponible. Vérifie ta connexion puis réessaie.");
        setLoading(false);
      });

    return () => { active = false; };
  }, [bucket, file.id, file.storagePath, initialPage]);

  useEffect(() => {
    const container = pdfPageRef.current;
    if (!container) return;

    const updateWidth = () => {
      setPageWidth(Math.min(960, Math.max(220, Math.floor(container.clientWidth - 24))));
    };
    const observer = new ResizeObserver(updateWidth);
    observer.observe(container);
    updateWidth();
    return () => observer.disconnect();
  }, [file.id, url]);

  return <section className="course-document-preview" aria-label="Document original">
    <div className="course-document-preview-head">
      <span><FileText size={16} /> Document original</span>
      {url && <a href={url} download={file.title}>
        <Download size={15} /> Télécharger
      </a>}
    </div>
    {loading ? <p className="course-document-preview-message" role="status">Chargement du document…</p>
      : error ? <p className="course-document-preview-message" role="alert">{error}</p>
        : url && file.contentType.startsWith("image/")
          ? <div className="course-document-image-wrap"><img src={url} alt={file.title} /></div>
          : url && file.contentType === "application/pdf"
            ? <div className="course-document-pdf" aria-label={`Aperçu de ${file.title}`}>
              <div className="course-document-pdf-controls">
                <button type="button" aria-label="Page précédente" title="Page précédente" disabled={pageNumber <= 1} onClick={() => changePage(pageNumber - 1)}>
                  <ChevronLeft size={17} />
                </button>
                <label className="course-document-page-picker">
                  <span>Page</span>
                  <input
                    aria-label="Aller à la page"
                    type="number"
                    min={1}
                    max={pageCount || undefined}
                    step={1}
                    value={pageInput}
                    disabled={!pageCount}
                    onChange={(event) => setPageInput(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        goToPage();
                      }
                    }}
                  />
                  <span aria-live="polite">sur {pageCount || "…"}</span>
                </label>
                <button type="button" aria-label="Afficher cette page" title="Afficher cette page" disabled={!pageCount} onClick={goToPage}>
                  <CornerDownLeft size={15} />
                </button>
                <button type="button" aria-label="Page suivante" title="Page suivante" disabled={!pageCount || pageNumber >= pageCount} onClick={() => changePage(pageNumber + 1)}>
                  <ChevronRight size={17} />
                </button>
              </div>
              {pdfError
                ? <div className="course-document-preview-message" role="alert">
                  <p>{pdfError}</p>
                  <a href={url} target="_blank" rel="noreferrer"><ExternalLink size={15} /> Ouvrir {file.title}</a>
                </div>
                : <div className="course-document-pdf-page" ref={pdfPageRef}>
                  <Document
                    file={url}
                    onLoadSuccess={({ numPages }) => {
                      const page = Math.max(1, Math.min(numPages, initialPage));
                      setPageCount(numPages);
                      setPageNumber(page);
                      setPageInput(String(page));
                    }}
                    onLoadError={() => setPdfError("Le lecteur n’a pas pu charger ce PDF. Tu peux ouvrir ou télécharger le document original.")}
                    loading={<p className="course-document-preview-message" role="status">Chargement du PDF…</p>}
                    error={<p className="course-document-preview-message" role="alert">Impossible de lire ce PDF.</p>}
                  >
                    {pageWidth > 0 && <Page pageNumber={pageNumber} width={pageWidth} onRenderError={() => setPdfError("Cette page du PDF n’a pas pu être affichée.")} />}
                  </Document>
                </div>}
            </div>
            : url && <div className="course-document-preview-message">
              <p>L’aperçu intégré n’est pas disponible pour ce format.</p>
              <a href={url} target="_blank" rel="noreferrer">
                <ExternalLink size={15} /> Ouvrir {file.title}
              </a>
            </div>}
  </section>;
}
