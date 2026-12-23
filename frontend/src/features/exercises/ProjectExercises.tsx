import { useState, type FormEvent } from "react";
import { ArrowRight, BookOpen, Check, FileText, RefreshCw, Sparkles } from "lucide-react";

import type { AssistantCitation, AssistantProjectContext } from "../assistant/api";
import { correctProjectExercise, generateProjectExercise, type ProjectExercise, type ProjectExerciseCorrection } from "./api";
import type { ProjectDocument } from "../upload/projects";

const focusOptions = [
  "Choix de conception",
  "Site et implantation",
  "Programme et usages",
  "Structure et matériaux",
  "Confort et environnement",
];

type ProjectExerciseContext = Pick<AssistantProjectContext, "name" | "project_type" | "location" | "summary">;

type ProjectExercisesProps = {
  project: ProjectExerciseContext & { id: string };
  documents: ProjectDocument[];
  onShowDocuments: () => void;
};

function ProjectCitations({ citations, documents }: {
  citations: AssistantCitation[];
  documents: ProjectDocument[];
}) {
  if (!citations.length) return null;
  return (
    <div className="exercise-objective">
      <FileText size={15} />
      <span>Passages utilisés :</span>
      {citations.map((citation, index) => {
        const document = documents.find((item) => item.id === citation.source_id);
        const label = document?.name ?? citation.source_id;
        const location = citation.page_number ? `Page ${citation.page_number}` : citation.locator;
        return <details className="citation-link" key={`${citation.source_id}-${citation.page_number ?? index}`}>
          <summary><b>{label}</b>{location && <small>{location}</small>}</summary>
          <blockquote>{citation.excerpt}</blockquote>
        </details>;
      })}
    </div>
  );
}

export default function ProjectExercises({ project, documents, onShowDocuments }: ProjectExercisesProps) {
  const [focus, setFocus] = useState(focusOptions[0]);
  const [exercise, setExercise] = useState<ProjectExercise | null>(null);
  const [answer, setAnswer] = useState("");
  const [correction, setCorrection] = useState<ProjectExerciseCorrection | null>(null);
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [correcting, setCorrecting] = useState(false);

  const projectContext: AssistantProjectContext = {
    name: project.name,
    project_type: project.project_type,
    location: project.location,
    summary: project.summary,
  };

  async function createExercise() {
    setGenerating(true);
    setError("");
    setCorrection(null);
    setAnswer("");
    try {
      setExercise(await generateProjectExercise(project.id, projectContext, focus));
    } catch (caught) {
      setExercise(null);
      setError(caught instanceof Error ? caught.message : "La génération de l’exercice a échoué.");
    } finally {
      setGenerating(false);
    }
  }

  async function submitAnswer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!exercise || !answer.trim()) return;
    setCorrecting(true);
    setError("");
    try {
      setCorrection(await correctProjectExercise(project.id, projectContext, exercise, answer.trim()));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "La correction de la réponse a échoué.");
    } finally {
      setCorrecting(false);
    }
  }

  return (
    <section className="feature-page exercise-page">
      <div className="feature-page-heading">
        <div>
          <div className="eyebrow"><span className="eyebrow-line" /> APPRENTISSAGE ACTIF</div>
          <h2>Exercices &amp; correction</h2>
          <p>Des questions ancrées dans les documents de « {project.name} ».</p>
        </div>
        <button className="secondary-button" type="button" onClick={onShowDocuments}>
          <FileText size={15} /> Documents
        </button>
      </div>

      <div className="exercise-layout">
        <article className="exercise-card">
          <div className="exercise-card-top">
            <label className="exercise-focus" htmlFor="exercise-focus">AXE DE TRAVAIL</label>
            <select id="exercise-focus" value={focus} onChange={(event) => setFocus(event.target.value)} disabled={generating || correcting}>
              {focusOptions.map((option) => <option key={option}>{option}</option>)}
            </select>
          </div>
          <button className="primary-button" type="button" onClick={() => void createExercise()} disabled={generating || correcting}>
            {generating ? <RefreshCw size={15} className="spinning-icon" /> : <Sparkles size={15} />}
            {generating ? "Préparation…" : exercise ? "Générer un autre exercice" : "Générer un exercice"}
          </button>

          {error && <div className="file-notice exercise-error" role="alert"><span>{error}</span><button className="context-link" type="button" onClick={onShowDocuments}>Vérifier les documents <ArrowRight size={14} /></button></div>}

          {exercise && <>
            <div className="exercise-generated">
              <div className="exercise-card-top"><span className="exercise-number">EXERCICE POUR CE PROJET</span><span className="difficulty-pill">{exercise.difficulty}</span></div>
              <h3>{exercise.title}</h3>
              <p className="exercise-prompt">{exercise.prompt}</p>
              <div className="exercise-objective"><BookOpen size={15} /><span>Objectif : {exercise.objective}</span></div>
              <div className="exercise-criteria"><b>Pour construire ta réponse</b><ul>{exercise.criteria.map((criterion) => <li key={criterion}>{criterion}</li>)}</ul></div>
              <ProjectCitations citations={exercise.citations} documents={documents} />
              <form className="exercise-answer" onSubmit={submitAnswer}>
                <label htmlFor="exercise-response">TA RÉPONSE</label>
                <textarea id="exercise-response" rows={5} maxLength={4000} value={answer} onChange={(event) => setAnswer(event.target.value)} placeholder="Décris tes pistes et ton raisonnement…" disabled={correcting} />
                <div className="exercise-answer-footer">
                  <span>{answer.length} / 4000 caractères</span>
                  <button className="primary-button" type="submit" disabled={!answer.trim() || correcting}>
                    {correcting ? "Correction…" : "Analyser ma réponse"}<ArrowRight size={15} />
                  </button>
                </div>
              </form>
            </div>
          </>}
        </article>
        <aside className="exercise-aside">
          <div className="progress-card">
            <div className="context-card-heading"><span className="context-icon context-icon-sage"><BookOpen size={16} /></span><span>CONTEXTE UTILISÉ</span></div>
            <h3>{project.name}</h3>
            <p>{project.project_type}{project.location ? ` · ${project.location}` : ""}</p>
            <div className="source-count"><b>{documents.filter((document) => document.extractionStatus === "extracted").length}</b><span>documents extraits</span></div>
            <button className="context-link" type="button" onClick={onShowDocuments}>Gérer les documents <ArrowRight size={14} /></button>
          </div>
          <div className="teacher-note"><Sparkles size={16} /><p>Les citations ouvrent les passages utilisés. La correction accompagne ton raisonnement sans remplacer le retour de ton enseignant.</p></div>
        </aside>
      </div>

      {correction && <div className="correction-panel" role="status">
        <div className="correction-heading"><span className="context-icon context-icon-sage"><Check size={16} /></span><div><b>Retour sur ta réponse</b><small>Fondé sur les critères de l’exercice et les documents du projet.</small></div></div>
        <p>{correction.feedback}</p>
        {correction.strengths.length > 0 && <div className="exercise-feedback-list"><b>Points solides</b><ul>{correction.strengths.map((item) => <li key={item}>{item}</li>)}</ul></div>}
        {correction.next_steps.length > 0 && <div className="exercise-feedback-list"><b>Pour aller plus loin</b><ul>{correction.next_steps.map((item) => <li key={item}>{item}</li>)}</ul></div>}
        <ProjectCitations citations={correction.citations} documents={documents} />
      </div>}
    </section>
  );
}