import { useRef, useState, type FormEvent } from "react";
import { ArrowRight, BookOpen, Check, FileText, FolderKanban, MessageSquareText, RefreshCw, Sparkles } from "lucide-react";

import type { AssistantCitation, AssistantProjectContext } from "../assistant/api";
import { correctProjectExercise, generateProjectExercise, type ProjectExercise, type ProjectExerciseCorrection, type ProjectExerciseSource } from "./api";
import type { ProjectDocument } from "../upload/projects";
import "./exercises.css";

const exerciseTypes = [
  "Analyser les usages et contraintes",
  "Proposer une solution de conception",
  "Argumenter et comparer des choix",
];

type ProjectExerciseContext = Pick<AssistantProjectContext, "name" | "project_type" | "location" | "summary">;
type ExerciseQuestion = { id: string; text: string };
type ExerciseSourceMode = ProjectExerciseSource["sourceMode"];

type ProjectExercisesProps = {
  project: ProjectExerciseContext & { id: string };
  documents: ProjectDocument[];
  questions: ExerciseQuestion[];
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

export default function ProjectExercises({ project, documents, questions, onShowDocuments }: ProjectExercisesProps) {
  const [focus, setFocus] = useState(exerciseTypes[0]);
  const [sourceMode, setSourceMode] = useState<ExerciseSourceMode>("project");
  const [selectedDocumentId, setSelectedDocumentId] = useState("");
  const [selectedQuestionId, setSelectedQuestionId] = useState("custom");
  const [customQuestion, setCustomQuestion] = useState("");
  const [includeDocuments, setIncludeDocuments] = useState(false);
  const questionInputRef = useRef<HTMLTextAreaElement>(null);
  const [topic, setTopic] = useState("");
  const [exercise, setExercise] = useState<ProjectExercise | null>(null);
  const [generatedSource, setGeneratedSource] = useState<ProjectExerciseSource | null>(null);
  const [answer, setAnswer] = useState("");
  const [correction, setCorrection] = useState<ProjectExerciseCorrection | null>(null);
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const extractedDocuments = documents.filter((document) => document.extractionStatus === "extracted");
  const selectedDocument = extractedDocuments.find((document) => document.id === selectedDocumentId) ?? extractedDocuments[0] ?? null;
  const selectedQuestion = questions.find((question) => question.id === selectedQuestionId) ?? null;
  const sourceQuestion = selectedQuestion?.text ?? customQuestion.trim();
  const canGenerate = sourceMode !== "document" || selectedDocument !== null;
  const hasRequiredQuestion = sourceMode !== "question" || sourceQuestion.trim().length >= 3;

  const projectContext: AssistantProjectContext = {
    name: project.name,
    project_type: project.project_type,
    location: project.location,
    summary: project.summary,
  };

  function clearExercise() {
    setExercise(null);
    setGeneratedSource(null);
    setAnswer("");
    setCorrection(null);
    setError("");
  }

  function changeSourceMode(mode: ExerciseSourceMode) {
    setSourceMode(mode);
    setTopic("");
    clearExercise();
  }

  function startAnotherQuestion() {
    setSelectedQuestionId("custom");
    setCustomQuestion("");
    clearExercise();
    requestAnimationFrame(() => questionInputRef.current?.focus());
  }

  async function createExercise() {
    setGenerating(true);
    setError("");
    setCorrection(null);
    setAnswer("");
    setExercise(null);
    const source: ProjectExerciseSource = {
      sourceMode,
      documentId: sourceMode === "document" ? selectedDocument?.id ?? null : null,
      sourceQuestion: sourceMode === "question" ? sourceQuestion : "",
      includeDocuments: sourceMode !== "question" || includeDocuments,
    };
    try {
      const generatedExercise = await generateProjectExercise(project.id, projectContext, {
        ...source,
        focus,
        topic: topic.trim(),
      });
      setExercise(generatedExercise);
      setGeneratedSource(source);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "La génération de l’exercice a échoué.";
      setError(message);
    } finally {
      setGenerating(false);
    }
  }

  async function submitAnswer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!exercise || !generatedSource || !answer.trim()) return;
    setCorrecting(true);
    setError("");
    try {
      setCorrection(await correctProjectExercise(project.id, projectContext, exercise, answer.trim(), generatedSource));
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
          <p>Pars du projet, d’un document ou d’une question déjà posée. Les documents extraits apportent des citations quand ils sont disponibles.</p>
        </div>
        <button className="secondary-button" type="button" onClick={onShowDocuments}>
          <FileText size={15} /> Documents
        </button>
      </div>

      <div className="exercise-layout">
        <div className="exercise-main">
        <article className="exercise-card">
          <div className="exercise-source-control">
            <span className="exercise-focus">BASE DE L’EXERCICE</span>
            <div className="exercise-source-modes" role="group" aria-label="Base de l’exercice">
              <button className="exercise-source-mode" type="button" aria-pressed={sourceMode === "project"} disabled={generating || correcting} onClick={() => changeSourceMode("project")}><FolderKanban size={16} /><span>Tout le projet</span></button>
              <button className="exercise-source-mode" type="button" aria-pressed={sourceMode === "document"} disabled={generating || correcting} onClick={() => changeSourceMode("document")}><FileText size={16} /><span>Un document</span></button>
              <button className="exercise-source-mode" type="button" aria-pressed={sourceMode === "question"} disabled={generating || correcting} onClick={() => changeSourceMode("question")}><MessageSquareText size={16} /><span>Une question</span></button>
            </div>
          </div>
          {sourceMode === "document" && <div className="exercise-source-panel">
            <label className="exercise-focus" htmlFor="exercise-document">DOCUMENT SOURCE</label>
            <select id="exercise-document" value={selectedDocument?.id ?? ""} onChange={(event) => { setSelectedDocumentId(event.target.value); clearExercise(); }} disabled={!extractedDocuments.length || generating || correcting}>
              {extractedDocuments.length ? extractedDocuments.map((document) => <option key={document.id} value={document.id}>{document.name}</option>) : <option value="">Aucun document extrait</option>}
              {documents.filter((document) => document.extractionStatus !== "extracted").map((document) => <option key={document.id} value={document.id} disabled>{document.name} · {document.state}</option>)}
            </select>
            {!selectedDocument && <div className="exercise-source-empty-state"><span>Aucun document ne peut encore servir de source. Lance l’extraction dans Documents.</span><button className="context-link" type="button" onClick={onShowDocuments}>Ouvrir Documents <ArrowRight size={14} /></button></div>}
          </div>}
          {sourceMode === "question" && <div className="exercise-source-panel">
            <label className="exercise-focus" htmlFor="exercise-question-choice">QUESTION DE DÉPART</label>
            {questions.length > 0 && <select id="exercise-question-choice" value={selectedQuestionId} onChange={(event) => { setSelectedQuestionId(event.target.value); clearExercise(); }} disabled={generating || correcting}>
              <option value="custom">Écrire une question…</option>
              {questions.map((question) => <option value={question.id} key={question.id}>{question.text}</option>)}
            </select>}
            {selectedQuestion ? <blockquote className="exercise-question-preview">{selectedQuestion.text}</blockquote> : <textarea ref={questionInputRef} id={questions.length ? undefined : "exercise-question-choice"} className="exercise-question-input" rows={3} maxLength={2000} value={customQuestion} onChange={(event) => { setCustomQuestion(event.target.value); clearExercise(); }} placeholder="Ex. Comment organiser les circulations dans ce projet ?" disabled={generating || correcting} />}
                      <label className="exercise-documents-toggle">
                        <input type="checkbox" checked={includeDocuments} onChange={(event) => { setIncludeDocuments(event.target.checked); clearExercise(); }} disabled={generating || correcting} />
                        <span><b>Utiliser les documents du projet</b><small>Désactive pour une question générale, indépendante des documents.</small></span>
                      </label>
          </div>}
          <div className="exercise-card-top exercise-type-field">
            <label className="exercise-focus" htmlFor="exercise-focus">TYPE D’EXERCICE</label>
            <select id="exercise-focus" value={focus} onChange={(event) => { setFocus(event.target.value); clearExercise(); }} disabled={generating || correcting}>
              {exerciseTypes.map((option) => <option key={option}>{option}</option>)}
            </select>
          </div>
          {sourceMode !== "question" && <div className="exercise-topic-field">
            <label className="exercise-focus" htmlFor="exercise-topic">PRÉCISION <span>(FACULTATIF)</span></label>
            <input id="exercise-topic" type="text" maxLength={300} value={topic} onChange={(event) => { setTopic(event.target.value); clearExercise(); }} placeholder="Ex. concevoir sur un terrain en pente" disabled={generating || correcting} />
          </div>}
          <button className="primary-button" type="button" onClick={() => sourceMode === "question" && exercise ? startAnotherQuestion() : void createExercise()} disabled={!canGenerate || !hasRequiredQuestion || generating || correcting}>
            {generating ? <RefreshCw size={15} className="spinning-icon" /> : <Sparkles size={15} />}
            {generating ? "Préparation…" : sourceMode === "document" && !selectedDocument ? "Choisir un document extrait" : sourceMode === "question" && !hasRequiredQuestion ? "Choisir ou écrire une question" : sourceMode === "question" ? exercise ? "Nouvelle question" : "Soumettre la question" : exercise ? "Générer un autre exercice" : "Générer un exercice"}
          </button>

          {error && <div className="file-notice exercise-error" role="alert"><span>{error}</span>{sourceMode !== "question" && <button className="context-link" type="button" onClick={onShowDocuments}>Vérifier les documents <ArrowRight size={14} /></button>}</div>}
          {!extractedDocuments.length && sourceMode !== "document" && <div className="file-notice exercise-source-guide" role="status">
            <span className="notice-icon"><FileText size={16} /></span>
            <span className="exercise-source-guide-copy"><b>Aucun texte extrait</b>Tu peux quand même générer depuis le contexte du projet ou une question. Pour obtenir des citations, lance l’extraction d’un document.</span>
            <button className="context-link" type="button" onClick={onShowDocuments}>Documents <ArrowRight size={14} /></button>
          </div>}

          {exercise && <>
            <div className="exercise-generated">
              <div className="exercise-card-top"><span className="exercise-number">EXERCICE POUR CE PROJET</span><span className="difficulty-pill">{exercise.difficulty}</span></div>
              <h3>{exercise.title}</h3>
              <p className="exercise-prompt">{exercise.prompt}</p>
              <div className="exercise-objective"><BookOpen size={15} /><span>Objectif : {exercise.objective}</span></div>
              <div className="exercise-criteria"><b>Pour construire ta réponse</b><ul>{exercise.criteria.map((criterion) => <li key={criterion}>{criterion}</li>)}</ul></div>
              {!exercise.citations.length && <p className="exercise-no-citations">Exercice créé à partir du contexte, sans document extrait.</p>}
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
        {correction && <div className="correction-panel" role="status">
          <div className="correction-heading"><span className="context-icon context-icon-sage"><Check size={16} /></span><div><b>Retour sur ta réponse</b><small>Fondé sur les critères de l’exercice et les documents du projet.</small></div></div>
          <p>{correction.feedback}</p>
          {correction.strengths.length > 0 && <div className="exercise-feedback-list"><b>Points solides</b><ul>{correction.strengths.map((item) => <li key={item}>{item}</li>)}</ul></div>}
          {correction.next_steps.length > 0 && <div className="exercise-feedback-list"><b>Pour aller plus loin</b><ul>{correction.next_steps.map((item) => <li key={item}>{item}</li>)}</ul></div>}
          <ProjectCitations citations={correction.citations} documents={documents} />
        </div>}
        </div>
        <aside className="exercise-aside">
          <div className="progress-card">
            <div className="context-card-heading"><span className="context-icon context-icon-sage"><BookOpen size={16} /></span><span>CONTEXTE UTILISÉ</span></div>
            <h3>{project.name}</h3>
            <p>{project.project_type}{project.location ? ` · ${project.location}` : ""}</p>
            <div className="source-count"><b>{sourceMode === "document" ? selectedDocument ? 1 : 0 : sourceMode === "question" && !includeDocuments ? 0 : extractedDocuments.length}</b><span>{sourceMode === "document" ? "document sélectionné" : sourceMode === "question" && !includeDocuments ? "documents non utilisés" : "documents extraits disponibles"}</span></div>
            {extractedDocuments.length > 0 && !(sourceMode === "question" && !includeDocuments) ? <div className="source-mini-list exercise-source-list">
              {(sourceMode === "document" && selectedDocument ? [selectedDocument] : extractedDocuments).slice(0, 3).map((document) => <div className="source-mini" key={document.id}><span className="mini-file-icon"><FileText size={14} /></span><span><b>{document.name}</b><small>Texte extrait</small></span></div>)}
              {sourceMode !== "document" && extractedDocuments.length > 3 && <small className="exercise-source-more">Et {extractedDocuments.length - 3} autre(s) document(s) extrait(s)</small>}
            </div> : <p className="exercise-source-empty">{sourceMode === "question" && !includeDocuments ? "La question sera traitée sans consulter les documents du projet." : "Le contexte du projet reste utilisable; les citations apparaîtront après extraction d’un document."}</p>}
            <button className="context-link" type="button" onClick={onShowDocuments}>Gérer les documents <ArrowRight size={14} /></button>
          </div>
          <div className="teacher-note"><Sparkles size={16} /><p>Les citations montrent les passages utilisés. La correction accompagne ton raisonnement sans remplacer le retour de ton enseignant.</p></div>
        </aside>
      </div>
    </section>
  );
}