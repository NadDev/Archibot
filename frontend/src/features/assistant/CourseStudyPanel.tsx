import { useEffect, useState, type FormEvent } from "react";
import { BookOpen, Check, RotateCcw, Sparkles } from "lucide-react";

import type { CourseStudyMode, CourseStudyResponse } from "./api";

export default function CourseStudyPanel({
  result,
  busy,
  error,
  ready,
  onGenerate,
}: {
  result: CourseStudyResponse | null;
  busy: boolean;
  error: string;
  ready: boolean;
  onGenerate: (mode: CourseStudyMode) => void;
}) {
  const [selectedAnswers, setSelectedAnswers] = useState<Record<number, number>>({});
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    setSelectedAnswers({});
    setSubmitted(false);
  }, [result]);

  function submitQuiz(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
  }

  const correctCount = result?.questions.filter((question, index) => selectedAnswers[index] === question.correct_index).length ?? 0;
  const allQuestionsAnswered = !!result?.questions.length && Object.keys(selectedAnswers).length === result.questions.length;

  return <section className="course-study-panel" aria-label="Outils de révision assistés">
    <div className="course-study-actions">
      <button className="secondary-button" type="button" disabled={busy || !ready} onClick={() => onGenerate("summary")}><Sparkles size={16} /> Générer une synthèse</button>
      <button className="primary-button" type="button" disabled={busy || !ready} onClick={() => onGenerate("quiz")}><BookOpen size={16} /> Lancer un QCM</button>
    </div>
    {!ready && <p className="course-study-status">L’extraction du texte est nécessaire pour créer un support de révision.</p>}
    {busy && <p className="course-study-status" role="status">L’agent prépare ton support à partir des extraits de ce cours…</p>}
    {error && <p className="course-study-error" role="alert">{error}</p>}
    {result?.mode === "summary" && <article className="course-study-result">
      <div className="course-study-result-heading"><Sparkles size={16} /><h3>Synthèse du cours</h3></div>
      <div className="course-study-summary">{result.summary}</div>
      <StudyCitations citations={result.summary_citations} />
    </article>}
    {result?.mode === "quiz" && <form className="course-study-result course-quiz" onSubmit={submitQuiz}>
      <div className="course-study-result-heading"><BookOpen size={16} /><h3>Vérifie ta compréhension</h3></div>
      <p className="course-quiz-intro">{result.summary}</p>
      {result.questions.map((question, questionIndex) => <fieldset className="course-quiz-question" key={`${questionIndex}-${question.question}`}>
        <legend><span>{String(questionIndex + 1).padStart(2, "0")}</span>{question.question}</legend>
        <div className="course-quiz-choices">{question.choices.map((choice, choiceIndex) => {
          const isCorrect = choiceIndex === question.correct_index;
          const isSelected = selectedAnswers[questionIndex] === choiceIndex;
          const stateClass = submitted && isCorrect ? "is-correct" : submitted && isSelected ? "is-incorrect" : "";
          return <label className={`course-quiz-choice ${stateClass}`} key={`${choiceIndex}-${choice}`}>
            <input type="radio" name={`course-study-question-${questionIndex}`} value={choiceIndex} checked={isSelected} disabled={submitted} onChange={() => setSelectedAnswers((answers) => ({ ...answers, [questionIndex]: choiceIndex }))} />
            <span>{choice}</span>
            {submitted && isCorrect && <Check size={15} />}
          </label>;
        })}</div>
        {submitted && <p className="course-quiz-explanation">{question.explanation}</p>}
        <StudyCitations citations={question.citations} />
      </fieldset>)}
      <div className="course-quiz-footer">
        {submitted && <strong role="status">{correctCount} / {result.questions.length} bonnes réponses</strong>}
        {!submitted
          ? <button className="primary-button" type="submit" disabled={!allQuestionsAnswered}>Corriger le QCM <Check size={15} /></button>
          : <button className="secondary-button" type="button" onClick={() => { setSelectedAnswers({}); setSubmitted(false); }}><RotateCcw size={15} /> Recommencer</button>}
      </div>
    </form>}
  </section>;
}

function StudyCitations({ citations }: { citations: CourseStudyResponse["summary_citations"] }) {
  if (!citations.length) return null;
  return <div className="course-study-citations" aria-label="Passages du cours utilisés">
    <span>PASSAGES UTILISÉS</span>
    {citations.map((citation, index) => <small key={`${citation.source_id}-${citation.page_number}-${index}`}>
      {citation.locator ?? (citation.page_number ? `Page ${citation.page_number}` : "Extrait du cours")} · {citation.excerpt}
    </small>)}
  </div>;
}