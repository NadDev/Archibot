import { Suspense, lazy, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Download,
  FileImage,
  FileText,
  FolderKanban,
  GraduationCap,
  HardDriveDownload,
  Hammer,
  LibraryBig,
  LogOut,
  Menu,
  MessageSquareText,
  MoreHorizontal,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { Session } from "@supabase/supabase-js";

import AuthScreen from "./AuthScreen";
import { supabase } from "./supabase";
import { courseColumns, courseNameFromFile, courseSubjectCatalog, courseStudyYears, extractionLabels, mapCourse, uploadCourse, type CourseDocument, type CourseRow } from "./features/upload/courses";
import { mapProjectDocument, projectDocumentColumns, uploadProjectDocument, type ProjectDocument, type ProjectDocumentRow } from "./features/upload/projects";
import { backfillCourseEmbeddings, extractCourse } from "./features/extraction/courses";
import { extractProjectDocument } from "./features/extraction/projectDocuments";
import CourseExtractionStatus from "./features/extraction/CourseExtractionStatus";
import CourseExtractedText from "./features/extraction/CourseExtractedText";
import ProjectDocumentExtractedText from "./features/extraction/ProjectDocumentExtractedText";
import { askAssistant, generateCourseStudy, ingestTextSource, type AssistantAnswer, type AssistantCitation, type ConversationMessage, type CourseStudyMode, type CourseStudyResponse, type IngestSourceType } from "./features/assistant/api";
import { loadProjectChat, saveProjectChatMessages, type ChatMessageToSave } from "./features/assistant/chatHistory";
import CourseStudyPanel from "./features/assistant/CourseStudyPanel";
import ProjectExercises from "./features/exercises/ProjectExercises";
import { connectGoogleDrive, disconnectGoogleDrive, getGoogleDriveConfig, isGoogleDriveConfigured, prepareGoogleDrivePicker, saveGoogleDriveConfig, selectGoogleDriveFiles, type GoogleDriveConfig } from "./features/drive/googleDrive";
import "./features/assistant/assistant.css";

const assistantPortrait = new URL("../../docs/image.png", import.meta.url).href;
const CourseDocumentPreview = lazy(() => import("./features/extraction/CourseDocumentPreview"));

type Section = "chat" | "documents" | "exercises" | "notes";
type WorkspaceLocation =
  | { view: "projects" }
  | { view: "courses"; reviewingCourseId: string | null }
  | { view: "google-settings" }
  | { view: "project"; projectId: string; section: Section };
type ProjectStatus = "En cours" | "À reprendre" | "Terminé";
type ProjectNote = { id: string; label: string; text: string; created: string; tone: "clay" | "sage" | "blue" };
type Project = {
  id: string;
  name: string;
  type: string;
  status: ProjectStatus;
  updated: string;
  progress: number;
  location: string;
  term: string;
  summary: string;
  files: ProjectDocument[];
  notes: ProjectNote[];
};
type ProjectRow = {
  id: string;
  name: string;
  project_type: string;
  status: ProjectStatus;
  updated_at: string;
  progress: number;
  location: string;
  term: string;
  summary: string;
};
type ChatItem = { id: number; messageId?: string; createdAt?: string; role: "student" | "assistant"; text: string; time: string; imageNames?: string[]; answer?: AssistantAnswer; error?: string };

function readChatHistory(userId: string): Record<string, ChatItem[]> {
  try {
    const stored = window.localStorage.getItem(`archiprof:chat-history:${userId}`);
    if (!stored) return {};
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, ChatItem[]] =>
      Array.isArray(entry[1]) && entry[1].every((item) =>
        !!item && typeof item === "object" && typeof item.id === "number"
        && (item.role === "student" || item.role === "assistant")
        && typeof item.text === "string" && typeof item.time === "string",
      ),
    ));
  } catch {
    return {};
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return String(error);
}

function getTableSetupMessage(error: unknown, tableLabel: string, sqlFile: string): string {
  const message = getErrorMessage(error);
  if (/PGRST204|PGRST205|could not find the table|schema cache|relation .* does not exist/i.test(message)) {
    return `La configuration ${tableLabel} manque dans Supabase. Exécute backend/sql/${sqlFile} dans le SQL Editor, puis réessaie.`;
  }
  return message;
}

function chatMessageToSave(item: ChatItem): ChatMessageToSave {
  return {
    id: item.messageId ?? crypto.randomUUID(),
    role: item.role,
    content: item.text,
    imageNames: item.imageNames,
    answer: item.answer,
    createdAt: item.createdAt ?? new Date().toISOString(),
  };
}

function assistantContextText(answer: AssistantAnswer): string {
  const sections = [
    answer.cours.citations.length ? `Cours: ${answer.cours.text}` : "",
    answer.documents_projet.citations.length ? `Projet: ${answer.documents_projet.text}` : "",
    answer.regle_generale.text ? `Conseil général: ${answer.regle_generale.text}` : "",
    answer.source_reglementaire_locale.citations.length
      ? `Réglementation locale: ${answer.source_reglementaire_locale.text}`
      : "",
  ].filter(Boolean);
  return sections.join("\n").slice(0, 2000);
}

function conversationHistoryFromChat(messages: ChatItem[]): ConversationMessage[] {
  const history: ConversationMessage[] = [];
  for (const item of messages) {
    if (item.role === "student") {
      history.push({ role: "user", content: item.text.slice(0, 2000) });
      continue;
    }
    if (item.answer) {
      const content = assistantContextText(item.answer);
      if (content) history.push({ role: "assistant", content });
    }
  }
  return history.slice(-16);
}

const studyYearOptions = courseStudyYears;

const suggestedQuestions = [
  "Comment améliorer la lumière naturelle ?",
  "Aide-moi à clarifier mon concept",
  "Propose un exercice sur les portées",
];

const statusClass: Record<ProjectStatus, string> = {
  "En cours": "status-active",
  "À reprendre": "status-paused",
  Terminé: "status-done",
};

function mapProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    type: row.project_type,
    status: row.status,
    updated: `Modifié le ${new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(new Date(row.updated_at))}`,
    progress: row.progress,
    location: row.location,
    term: row.term,
    summary: row.summary,
    files: [],
    notes: [],
  };
}

function ProjectArtwork({ variant = "one" }: { variant?: "one" | "two" | "three" }) {
  const shapes = {
    one: <><path d="M23 83 74 46l51 23-51 38z" /><path d="m36 78 38-27v44L36 122z" /><path d="m79 95 38-27v43l-38 27z" /><path d="m74 46 38 17-38 27-38-12z" /><path d="M42 79v21m14-32v42m44-3V82m12-7v30" className="art-line" /></>,
    two: <><path d="m24 96 43-48 64 24-43 49z" /><path d="m40 88 27-31v41l-27 31z" /><path d="m70 99 44-18v39l-44 17z" /><path d="m67 48 65 24-18 9-47-24z" /><path d="M48 82v24m14-39v43m32-8v24m12-41v37" className="art-line" /></>,
    three: <><path d="m20 91 54-42 55 28-53 39z" /><path d="m31 86 43-32v46l-43 34z" /><path d="m77 108 40-30v39l-40 29z" /><path d="m74 49 55 28-11 8-44-22z" /><path d="M42 80v28m15-39v42m45-5v33m11-48v32" className="art-line" /></>,
  };
  return (
    <div className={`project-art art-${variant}`} aria-hidden="true">
      <span className="art-sun" />
      <svg viewBox="0 0 150 160" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path className="art-ground" d="m8 126 61-32 72 30-62 34z" />
        <g className="art-building" strokeLinejoin="round">{shapes[variant]}</g>
        <path className="art-tree" d="M18 120q-8-21 1-30 12 8 9 22 6-15 15-15 4 12-7 27l-7 12z" />
        <path className="art-tree" d="M122 112q-5-17 4-24 10 10 5 22 6-10 14-7 1 10-9 20l-8 6z" />
        <path className="art-shadow" d="m24 132 50-26 55 21-51 28z" />
      </svg>
      <span className="art-tag">{variant === "one" ? "01 / HABITER" : variant === "two" ? "02 / RENCONTRER" : "03 / RÉHABITER"}</span>
    </div>
  );
}

function ProjectIcon({ kind }: { kind: Project["files"][number]["icon"] }) {
  if (kind === "image") return <FileImage size={18} />;
  return <FileText size={18} />;
}

function citationSourceTitle(
  citation: AssistantCitation,
  generalCourses: CourseDocument[],
  projectDocuments: ProjectDocument[],
  sectionTitle: string,
) {
  const course = generalCourses.find((item) => item.id === citation.source_id);
  if (course) return course.title;
  const projectDocument = projectDocuments.find((item) => item.id === citation.source_id);
  if (projectDocument) return projectDocument.name;
  const enteredTitle = citation.source_id.replace(/ \[archiprof:[a-f0-9-]+\]$/i, "").trim();
  if (enteredTitle !== citation.source_id) return enteredTitle;
  return sectionTitle === "Source réglementaire locale" ? "Référence réglementaire locale" : "Référence générale";
}

function WorkspaceApp({ displayName, greetingName, userEmail, userId, onSignOut }: { displayName: string; greetingName: string | null; userEmail: string; userId: string; onSignOut: () => void }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState("");
  const [projectDocumentsError, setProjectDocumentsError] = useState("");
  const [projectsReloadKey, setProjectsReloadKey] = useState(0);
  const [projectSaving, setProjectSaving] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const activeProjectIdRef = useRef(activeProjectId);
  const workspaceLocationRef = useRef<WorkspaceLocation>({ view: "projects" });
  const [showCourseLibrary, setShowCourseLibrary] = useState(false);
  const [showGoogleSettings, setShowGoogleSettings] = useState(false);
  const [googleAccountEmail, setGoogleAccountEmail] = useState<string | null>(null);
  const [googleAccountBusy, setGoogleAccountBusy] = useState(false);
  const [googleAccountError, setGoogleAccountError] = useState("");
  const [googleDriveConfig, setGoogleDriveConfig] = useState<GoogleDriveConfig>(getGoogleDriveConfig);
  const [googleDriveConfigSaving, setGoogleDriveConfigSaving] = useState(false);
  const [reviewingCourseId, setReviewingCourseId] = useState<string | null>(null);
  const [generalCourses, setGeneralCourses] = useState<CourseDocument[]>([]);
  const [coursesLoading, setCoursesLoading] = useState(true);
  const [coursesError, setCoursesError] = useState("");
  const [coursesReloadKey, setCoursesReloadKey] = useState(0);
  const [courseSaving, setCourseSaving] = useState(false);
  const [driveImporting, setDriveImporting] = useState(false);
  const [drivePickerReady, setDrivePickerReady] = useState(false);
  const [extractingCourseIds, setExtractingCourseIds] = useState<string[]>([]);
  const extractionRequests = useRef(new Set<string>());
  const [extractingProjectDocumentIds, setExtractingProjectDocumentIds] = useState<string[]>([]);
  const projectDocumentExtractionRequests = useRef(new Set<string>());
  const [courseStudies, setCourseStudies] = useState<Record<string, CourseStudyResponse>>({});
  const [courseStudyPendingIds, setCourseStudyPendingIds] = useState<string[]>([]);
  const [courseStudyErrors, setCourseStudyErrors] = useState<Record<string, string>>({});
  const courseStudyRequests = useRef(new Set<string>());
  const [indexingCourseIds, setIndexingCourseIds] = useState<string[]>([]);
  const embeddingBackfillRequests = useRef(new Set<string>());
  const [courseSearch, setCourseSearch] = useState("");
  const [courseSubjectFilter, setCourseSubjectFilter] = useState("all");
  const [courseYearFilter, setCourseYearFilter] = useState("all");
  const [courseContextByProject, setCourseContextByProject] = useState<Record<string, string[]>>({});
  const [newSummary, setNewSummary] = useState("");
  const [newProjectCourseIds, setNewProjectCourseIds] = useState<string[]>([]);
  const [projectCourseSearch, setProjectCourseSearch] = useState("");
  const [section, setSection] = useState<Section>("chat");
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState("Projet d’architecture");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [question, setQuestion] = useState("");
  const [chatImages, setChatImages] = useState<File[]>([]);
  const [chat, setChat] = useState<ChatItem[]>([]);
  const [chatByProject, setChatByProject] = useState<Record<string, ChatItem[]>>(() => readChatHistory(userId));
  const chatByProjectRef = useRef(chatByProject);
  chatByProjectRef.current = chatByProject;
  const [chatPendingProjectId, setChatPendingProjectId] = useState<string | null>(null);
  const [chatHistoryLoadingProjectId, setChatHistoryLoadingProjectId] = useState<string | null>(null);
  const [fileSearch, setFileSearch] = useState("");
  const [sourceSaving, setSourceSaving] = useState(false);
  const [projectUploadBusy, setProjectUploadBusy] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);

  useEffect(() => {
    const initialLocation: WorkspaceLocation = { view: "projects" };
    workspaceLocationRef.current = initialLocation;
    const currentState = window.history.state;
    window.history.replaceState({
      ...(currentState && typeof currentState === "object" ? currentState : {}),
      archiprofLocation: initialLocation,
    }, "");

    function restoreLocation(event: PopStateEvent) {
      const location = (event.state as { archiprofLocation?: WorkspaceLocation } | null)?.archiprofLocation;
      if (!location) return;
      workspaceLocationRef.current = location;
      const projectId = location.view === "project" ? location.projectId : null;
      setActiveProjectId(projectId);
      setShowCourseLibrary(location.view === "courses");
      setShowGoogleSettings(location.view === "google-settings");
      setReviewingCourseId(location.view === "courses" ? location.reviewingCourseId : null);
      setSection(location.view === "project" ? location.section : "chat");
      if (projectId) setChat(chatByProjectRef.current[projectId] ?? []);
      setMobileNavOpen(false);
    }

    window.addEventListener("popstate", restoreLocation);
    return () => window.removeEventListener("popstate", restoreLocation);
  }, []);

  useEffect(() => {
    activeProjectIdRef.current = activeProjectId;
    setChatImages([]);
  }, [activeProjectId]);

  useEffect(() => {
    let active = true;
    setDrivePickerReady(false);
    if (!isGoogleDriveConfigured()) return () => { active = false; };
    void prepareGoogleDrivePicker()
      .catch(() => undefined)
      .finally(() => { if (active) setDrivePickerReady(true); });
    return () => { active = false; };
  }, [googleDriveConfig]);

  useEffect(() => {
    try {
      window.localStorage.setItem(`archiprof:chat-history:${userId}`, JSON.stringify(chatByProject));
    } catch {
      showToast("L’historique n’a pas pu être enregistré sur cet appareil.");
    }
  }, [chatByProject, userId]);

  useEffect(() => {
    const projectId: string = activeProjectId ?? "";
    if (!projectId) return;
    let isCurrent = true;
    setChatHistoryLoadingProjectId(projectId);
    async function loadConversation() {
      try {
        const storedMessages = await loadProjectChat(projectId);
        if (!isCurrent) return;
        if (!storedMessages.length) {
          const cachedMessages = (chatByProject[projectId] ?? [])
            .filter((item) => item.role === "student" || item.answer);
          if (!cachedMessages.length) return;
          const legacyMessages = cachedMessages.map((item) => ({
            ...item,
            messageId: item.messageId ?? `legacy-${projectId}-${item.role}-${item.id}`,
            createdAt: item.createdAt ?? new Date().toISOString(),
          }));
          await saveProjectChatMessages(projectId, legacyMessages.map(chatMessageToSave));
          if (!isCurrent) return;
          setChatByProject((items) => ({ ...items, [projectId]: legacyMessages }));
          setChat(legacyMessages);
          return;
        }
        const restoredMessages: ChatItem[] = storedMessages.map((item, index) => ({
          id: Date.parse(item.created_at) + index,
          messageId: item.id,
          createdAt: item.created_at,
          role: item.role,
          text: item.content,
          time: new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" }).format(new Date(item.created_at)),
          imageNames: item.image_names,
          ...(item.answer ? { answer: item.answer } : {}),
        }));
        const restoredById = new Map(restoredMessages.map((item) => [item.messageId, item]));
        const cachedIds = new Set<string>();
        const cachedOrder = (chatByProject[projectId] ?? []).flatMap((item) => {
          const messageId = item.messageId;
          const restored = messageId ? restoredById.get(messageId) : undefined;
          if (!messageId || !restored || cachedIds.has(messageId)) return [];
          cachedIds.add(messageId);
          return [restored];
        });
        const studentMessages = restoredMessages.filter((item) => item.role === "student");
        const assistantMessages = restoredMessages.filter((item) => item.role === "assistant");
        const hasCompleteTurns = studentMessages.length === assistantMessages.length;
        const conversation = hasCompleteTurns
          ? studentMessages.flatMap((studentMessage, index) => [studentMessage, assistantMessages[index]])
          : cachedOrder.length === restoredMessages.length ? cachedOrder : restoredMessages;
        setChatByProject((items) => ({ ...items, [projectId]: conversation }));
        if (activeProjectIdRef.current === projectId) setChat(conversation);
      } catch (error) {
        if (isCurrent) showToast(getTableSetupMessage(error, "l’historique des conversations", "project_chat_messages.sql"));
      } finally {
        if (isCurrent) setChatHistoryLoadingProjectId(null);
      }
    }
    void loadConversation();
    return () => { isCurrent = false; };
  }, [activeProjectId, userId]);

  useEffect(() => {
    let isCurrent = true;
    async function loadProjects() {
      setProjectsLoading(true);
      setProjectsError("");
      setProjectDocumentsError("");
      try {
        if (!supabase) throw new Error("La connexion à Supabase n’est pas configurée.");
        const { data, error } = await supabase
          .from("projects")
          .select("id, name, project_type, status, updated_at, progress, location, term, summary")
          .order("updated_at", { ascending: false });
        if (error) throw error;
        const mappedProjects = (data ?? []).map((row) => mapProject(row as ProjectRow));
        if (!mappedProjects.length) {
          if (isCurrent) setProjects([]);
          return;
        }
        const { data: documentRows, error: documentError } = await supabase
          .from("project_documents")
          .select(projectDocumentColumns)
          .in("project_id", mappedProjects.map((project) => project.id))
          .order("created_at", { ascending: false });
        if (!isCurrent) return;
        if (documentError) {
          setProjects(mappedProjects);
          setProjectDocumentsError(getTableSetupMessage(
            documentError,
            "des documents de projet",
            "project_documents.sql puis project_document_extraction.sql",
          ));
        } else {
          const documentsByProject = new Map<string, ProjectDocument[]>();
          for (const row of documentRows ?? []) {
            const document = mapProjectDocument(row as ProjectDocumentRow);
            const projectDocuments = documentsByProject.get((row as ProjectDocumentRow).project_id) ?? [];
            projectDocuments.push(document);
            documentsByProject.set((row as ProjectDocumentRow).project_id, projectDocuments);
          }
          setProjects(mappedProjects.map((project) => ({
            ...project,
            files: documentsByProject.get(project.id) ?? [],
          })));
        }
      } catch (error) {
        if (isCurrent) {
          setProjectsError(getTableSetupMessage(error, "des projets", "projects.sql"));
        }
      } finally {
        if (isCurrent) setProjectsLoading(false);
      }
    }
    void loadProjects();
    return () => { isCurrent = false; };
  }, [userId, projectsReloadKey]);

  useEffect(() => {
    let isCurrent = true;
    async function loadCourses() {
      setCoursesLoading(true);
      setCoursesError("");
      try {
        if (!supabase) throw new Error("La connexion à Supabase n’est pas configurée.");
        const { data, error } = await supabase
          .from("user_courses")
          .select(courseColumns)
          .order("created_at", { ascending: false });
        if (error) throw error;
        if (isCurrent) setGeneralCourses((data ?? []).map((row) => mapCourse(row as CourseRow)));
      } catch (error) {
        if (isCurrent) {
          setCoursesError(getTableSetupMessage(error, "des cours personnels", "user_courses.sql"));
        }
      } finally {
        if (isCurrent) setCoursesLoading(false);
      }
    }
    void loadCourses();
    return () => { isCurrent = false; };
  }, [userId, coursesReloadKey]);

  useEffect(() => {
    let isCurrent = true;
    async function loadProjectCourses() {
      if (!supabase) return;
      const { data, error } = await supabase.from("project_course_links").select("project_id, course_id");
      if (!isCurrent) return;
      if (error) {
        showToast(getTableSetupMessage(error, "des associations cours-projets", "project_courses.sql"));
        return;
      }
      const links: Record<string, string[]> = {};
      for (const row of data ?? []) {
        const link = row as { project_id: string; course_id: string };
        (links[link.project_id] ??= []).push(link.course_id);
      }
      setCourseContextByProject(links);
    }
    void loadProjectCourses();
    return () => { isCurrent = false; };
  }, [userId]);

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  const visibleProjects = useMemo(() => projects.filter((project) =>
    `${project.name} ${project.type} ${project.status}`.toLowerCase().includes(search.toLowerCase()),
  ), [projects, search]);
  const visibleFiles = activeProject?.files.filter((file) =>
    `${file.name} ${file.meta} ${file.state}`.toLowerCase().includes(fileSearch.toLowerCase()),
  ) ?? [];
  const visibleGeneralCourses = generalCourses.filter((course) =>
    `${course.title} ${course.course} ${course.subject} ${course.studyYear}`.toLowerCase().includes(courseSearch.toLowerCase())
      && (courseSubjectFilter === "all" || course.subject === courseSubjectFilter)
      && (courseYearFilter === "all" || course.studyYear === courseYearFilter),
  );
  const visibleProjectCourses = useMemo(() => generalCourses.filter((course) =>
    `${course.title} ${course.course} ${course.subject} ${course.studyYear}`.toLowerCase().includes(projectCourseSearch.toLowerCase()),
  ), [generalCourses, projectCourseSearch]);

  function rememberWorkspaceLocation(location: WorkspaceLocation) {
    if (JSON.stringify(workspaceLocationRef.current) === JSON.stringify(location)) return;
    const currentState = window.history.state;
    window.history.pushState({
      ...(currentState && typeof currentState === "object" ? currentState : {}),
      archiprofLocation: location,
    }, "");
    workspaceLocationRef.current = location;
  }

  function showToast(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2600);
  }

  function openProject(projectId: string) {
    rememberWorkspaceLocation({ view: "project", projectId, section: "chat" });
    setActiveProjectId(projectId);
    setShowCourseLibrary(false);
    setShowGoogleSettings(false);
    setReviewingCourseId(null);
    setSection("chat");
    const project = projects.find((item) => item.id === projectId);
    setChat(chatByProject[projectId] ?? [{
      id: Date.now(),
      role: "assistant",
      text: `Bonjour${greetingName ? ` ${greetingName}` : ""} ! Cet espace est dédié à « ${project?.name ?? "ton projet"} ». Ajoute tes documents ou pose une question pour commencer.`,
      time: "—",
    }]);
    setMobileNavOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openProjects() {
    rememberWorkspaceLocation({ view: "projects" });
    setActiveProjectId(null);
    setShowCourseLibrary(false);
    setShowGoogleSettings(false);
    setReviewingCourseId(null);
  }

  function openCourseLibrary(reviewingCourseId: string | null = null) {
    rememberWorkspaceLocation({ view: "courses", reviewingCourseId });
    setActiveProjectId(null);
    setShowCourseLibrary(true);
    setShowGoogleSettings(false);
    setReviewingCourseId(reviewingCourseId);
  }

  function openGoogleSettings() {
    rememberWorkspaceLocation({ view: "google-settings" });
    setActiveProjectId(null);
    setShowCourseLibrary(false);
    setShowGoogleSettings(true);
    setReviewingCourseId(null);
  }

  async function connectGoogleAccount() {
    setGoogleAccountBusy(true);
    setGoogleAccountError("");
    try {
      setGoogleAccountEmail(await connectGoogleDrive());
    } catch (error) {
      setGoogleAccountError(getErrorMessage(error));
    } finally {
      setGoogleAccountBusy(false);
    }
  }

  async function updateGoogleDriveConfig(config: GoogleDriveConfig) {
    setGoogleDriveConfigSaving(true);
    setGoogleAccountError("");
    try {
      await disconnectGoogleDrive();
      saveGoogleDriveConfig(config);
      setGoogleDriveConfig({ clientId: config.clientId.trim(), apiKey: config.apiKey.trim(), appId: config.appId.trim() });
      setGoogleAccountEmail(null);
    } catch (error) {
      setGoogleAccountError(`Configuration non enregistrée : ${getErrorMessage(error)}`);
    } finally {
      setGoogleDriveConfigSaving(false);
    }
  }

  async function disconnectGoogleAccount() {
    setGoogleAccountBusy(true);
    await disconnectGoogleDrive();
    setGoogleAccountEmail(null);
    setGoogleAccountBusy(false);
  }

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanedName = newName.trim();
    if (!cleanedName) return;
    if (!supabase) {
      showToast("La connexion à Supabase n’est pas disponible.");
      return;
    }
    setProjectSaving(true);
    try {
      const selectedCourseIds = newProjectCourseIds.filter((id) => generalCourses.some((course) => course.id === id));
      const { data, error } = await supabase.from("projects").insert({
        name: cleanedName,
        project_type: newType,
        summary: newSummary.trim() || "Ajoute un peu de contexte pour commencer à organiser ton travail et tes références.",
      }).select("id, name, project_type, status, updated_at, progress, location, term, summary").single();
      if (error) throw error;
      if (selectedCourseIds.length) {
        const { error: linksError } = await supabase.from("project_course_links").insert(
          selectedCourseIds.map((courseId) => ({ project_id: data.id, course_id: courseId })),
        );
        if (linksError) {
          const { error: rollbackError } = await supabase.from("projects").delete().eq("id", data.id);
          if (rollbackError) throw new Error(`${linksError.message} Le projet a été créé, mais son nettoyage a échoué : ${rollbackError.message}`);
          throw linksError;
        }
      }
      const project = mapProject(data as ProjectRow);
      setProjects((items) => [project, ...items]);
      setCourseContextByProject((items) => ({ ...items, [project.id]: selectedCourseIds }));
      const welcome: ChatItem[] = [{ id: Date.now(), role: "assistant", text: `Bienvenue dans « ${project.name} ». Les informations du projet sont enregistrées dans ton compte.`, time: "—" }];
      setChatByProject((items) => ({ ...items, [project.id]: welcome }));
      setChat(welcome);
      setNewName("");
      setNewSummary("");
      setNewProjectCourseIds([]);
      setProjectCourseSearch("");
      setShowCreate(false);
      rememberWorkspaceLocation({ view: "project", projectId: project.id, section: "chat" });
      setActiveProjectId(project.id);
      setSection("chat");
      showToast("Projet enregistré.");
    } catch (error) {
      const message = getErrorMessage(error);
      showToast(`Projet non enregistré : ${message}`);
    } finally {
      setProjectSaving(false);
    }
  }

  async function addQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const questionText = question.trim();
    const images = chatImages;
    if ((!questionText && !images.length) || !activeProjectId || chatPendingProjectId || chatHistoryLoadingProjectId === activeProjectId) return;
    const text = questionText || "Analyse cette image pour mon projet.";
    const projectId = activeProjectId;
    const conversationHistory = conversationHistoryFromChat(chat);
    const time = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" }).format(new Date());
    const studentMessage: ChatItem = { id: Date.now(), messageId: crypto.randomUUID(), createdAt: new Date().toISOString(), role: "student", text, time, imageNames: images.map((image) => image.name) };
    const pendingChat = [...chat, studentMessage];
    setChat(pendingChat);
    setChatByProject((items) => ({ ...items, [projectId]: pendingChat }));
    setQuestion("");
    setChatPendingProjectId(projectId);
    try {
      try {
        await saveProjectChatMessages(projectId, [chatMessageToSave(studentMessage)]);
      } catch (error) {
        showToast(`Question non enregistrée dans l’historique : ${getTableSetupMessage(error, "l’historique des conversations", "project_chat_messages.sql")}`);
      }
      const projectContext = activeProject ? {
        name: activeProject.name,
        project_type: activeProject.type,
        location: activeProject.location || null,
        summary: activeProject.summary,
      } : undefined;
      const answer = await askAssistant(text, projectId, projectContext, images, conversationHistory);
      setChatImages([]);
      const assistantMessage: ChatItem = {
        id: Date.now(),
        messageId: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        role: "assistant",
        text: answer.generation_status === "generated"
          ? "Réponse générée pour ce projet."
          : answer.generation_status === "no_sources"
            ? "Aucune source pertinente n’a été retrouvée et la génération IA n’est pas activée."
            : "Voici les passages retrouvés. Aucun modèle génératif n’a été utilisé.",
        time,
        answer,
      };
      const updatedChat = [...pendingChat, assistantMessage];
      setChatByProject((items) => ({ ...items, [projectId]: updatedChat }));
      try {
        await saveProjectChatMessages(projectId, [chatMessageToSave(assistantMessage)]);
      } catch (error) {
        showToast(`Réponse reçue, mais historique non enregistré : ${getTableSetupMessage(error, "l’historique des conversations", "project_chat_messages.sql")}`);
      }
      if (activeProjectIdRef.current === projectId) {
        setChat(updatedChat);
        window.setTimeout(() => document.getElementById(`message-${assistantMessage.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 30);
      }
    } catch (error) {
      const assistantMessage: ChatItem = {
        id: Date.now(),
        messageId: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        role: "assistant",
        text: "La recherche n’a pas abouti.",
        time,
        error: getErrorMessage(error),
      };
      const updatedChat = [...pendingChat, assistantMessage];
      setChatByProject((items) => ({ ...items, [projectId]: updatedChat }));
      if (activeProjectIdRef.current === projectId) setChat(updatedChat);
    } finally {
      setChatPendingProjectId(null);
    }
  }

  function addChatImages(files: FileList | null) {
    if (!files?.length) return;
    const accepted: File[] = [];
    for (const file of Array.from(files)) {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
        showToast("Choisis une image JPEG, PNG ou WebP de 5 Mo maximum.");
      } else {
        accepted.push(file);
      }
    }
    const remaining = Math.max(0, 3 - chatImages.length);
    if (accepted.length > remaining) showToast("Trois images maximum par question.");
    setChatImages((current) => [...current, ...accepted.slice(0, remaining)]);
  }

  async function attachProjectImage(file: ProjectDocument) {
    if (file.fileSize > 5 * 1024 * 1024) {
      showToast("Cette image dépasse la limite d’analyse de 5 Mo.");
      return;
    }
    if (chatImages.length >= 3) {
      showToast("Trois images maximum par question.");
      return;
    }
    if (!supabase) {
      showToast("Connexion au stockage indisponible.");
      return;
    }
    try {
      const { data, error } = await supabase.storage.from("project-documents").download(file.storagePath);
      if (error) throw error;
      setChatImages((current) => [...current, new File([data], file.name, { type: file.contentType })].slice(0, 3));
      selectSection("chat");
      showToast(`${file.name} est jointe à ta prochaine question.`);
    } catch (error) {
      showToast(`Image indisponible : ${getErrorMessage(error)}`);
    }
  }

  async function addFiles(files: FileList | null) {
    if (!files?.length || !activeProject) return;
    setProjectUploadBusy(true);
    const additions: ProjectDocument[] = [];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      try {
        additions.push(await uploadProjectDocument(file, userId, activeProject.id));
      } catch (error) {
        errors.push(`${file.name} : ${getErrorMessage(error)}`);
      }
    }
    if (additions.length) {
      setProjects((items) => items.map((project) => project.id === activeProject.id
        ? { ...project, files: [...additions, ...project.files] }
        : project));
    }
    if (errors.length) showToast(`Échec d’envoi : ${errors[0]}`);
    else showToast(`${additions.length} fichier${additions.length > 1 ? "s" : ""} enregistré${additions.length > 1 ? "s" : ""} dans le projet.`);
    setProjectUploadBusy(false);
  }

  async function addTextSource(input: { title: string; text: string; sourceType: IngestSourceType; locality: string }) {
    if (!activeProject) return;
    setSourceSaving(true);
    try {
      const result = await ingestTextSource({
        projectId: activeProject.id,
        title: input.title,
        text: input.text,
        sourceType: input.sourceType,
        locality: input.locality,
      });
      showToast(`${result.inserted} passage(s) ajouté(s) aux sources du projet.`);
    } finally {
      setSourceSaving(false);
    }
  }

  async function runCourseExtraction(id: string) {
    if (extractionRequests.current.has(id)) return;
    extractionRequests.current.add(id);
    setExtractingCourseIds((ids) => [...ids, id]);
    setGeneralCourses((items) => items.map((course) => course.id === id
      ? { ...course, status: "Extraction en cours…", extractionError: null, extractionReport: null } : course));
    try {
      const result = await extractCourse(id);
      setGeneralCourses((items) => items.map((course) => course.id === id
        ? { ...course, status: extractionLabels[result.status], extractionStatus: result.status, extractionError: result.error, extractionReport: result.report } : course));
    } catch (error) {
      setGeneralCourses((items) => items.map((course) => course.id === id
        ? { ...course, status: "Extraction à relancer", extractionStatus: "failed", extractionError: getErrorMessage(error) } : course));
    } finally {
      extractionRequests.current.delete(id);
      setExtractingCourseIds((ids) => ids.filter((courseId) => courseId !== id));
    }
  }

  async function runProjectDocumentExtraction(projectId: string, documentId: string) {
    if (projectDocumentExtractionRequests.current.has(documentId)) return;
    projectDocumentExtractionRequests.current.add(documentId);
    setExtractingProjectDocumentIds((ids) => [...ids, documentId]);
    setProjects((items) => items.map((project) => project.id === projectId
      ? {
        ...project,
        files: project.files.map((file) => file.id === documentId
          ? { ...file, state: "Extraction en cours…", extractionError: null, extractionReport: null }
          : file),
      }
      : project));
    try {
      const result = await extractProjectDocument(projectId, documentId);
      setProjects((items) => items.map((project) => project.id === projectId
        ? {
          ...project,
          files: project.files.map((file) => file.id === documentId
            ? {
              ...file,
              state: extractionLabels[result.status],
              extractionStatus: result.status,
              extractionError: result.error,
              extractionReport: result.report,
            }
            : file),
        }
        : project));
    } catch (error) {
      setProjects((items) => items.map((project) => project.id === projectId
        ? {
          ...project,
          files: project.files.map((file) => file.id === documentId
            ? { ...file, state: "Extraction à relancer", extractionStatus: "failed", extractionError: getErrorMessage(error) }
            : file),
        }
        : project));
    } finally {
      projectDocumentExtractionRequests.current.delete(documentId);
      setExtractingProjectDocumentIds((ids) => ids.filter((id) => id !== documentId));
    }
  }

  async function runCourseStudy(id: string, mode: CourseStudyMode) {
    if (courseStudyRequests.current.has(id)) return;
    courseStudyRequests.current.add(id);
    setCourseStudyPendingIds((ids) => [...ids, id]);
    setCourseStudyErrors((errors) => { const next = { ...errors }; delete next[id]; return next; });
    setCourseStudies((studies) => { const next = { ...studies }; delete next[id]; return next; });
    try {
      const result = await generateCourseStudy(id, mode);
      setCourseStudies((studies) => ({ ...studies, [id]: result }));
    } catch (error) {
      setCourseStudyErrors((errors) => ({ ...errors, [id]: getErrorMessage(error) }));
    } finally {
      courseStudyRequests.current.delete(id);
      setCourseStudyPendingIds((ids) => ids.filter((courseId) => courseId !== id));
    }
  }

  async function runCourseEmbeddingBackfill(id: string) {
    if (embeddingBackfillRequests.current.has(id)) return;
    embeddingBackfillRequests.current.add(id);
    setIndexingCourseIds((ids) => [...ids, id]);
    try {
      let offset = 0;
      let embeddedCount = 0;
      while (true) {
        const result = await backfillCourseEmbeddings(id, offset);
        embeddedCount += result.embedded_count;
        if (!result.has_more || result.next_offset === null) break;
        offset = result.next_offset;
      }
      showToast(embeddedCount > 0
        ? `${embeddedCount} passage(s) indexé(s) pour la recherche.`
        : "Ce cours est déjà indexé pour la recherche.");
    } catch (error) {
      showToast(`Indexation impossible : ${getErrorMessage(error)}`);
    } finally {
      embeddingBackfillRequests.current.delete(id);
      setIndexingCourseIds((ids) => ids.filter((courseId) => courseId !== id));
    }
  }

  async function addGeneralCourseFiles(files: FileList | File[] | null, projectId?: string) {
    if (!files?.length) return;
    if (!supabase) {
      showToast("La connexion à Supabase n’est pas disponible.");
      return;
    }
    let uploaded = 0;
    let failedUploads = 0;
    let failedAssociations = 0;
    setCourseSaving(true);
    try {
      for (const file of Array.from(files)) {
        try {
          const course = await uploadCourse(file, userId, "À classer", "Non précisée");
          uploaded += 1;
          setGeneralCourses((items) => [course, ...items]);
          if (projectId) {
            const { error: linkError } = await supabase.from("project_course_links").insert({ project_id: projectId, course_id: course.id });
            if (linkError) failedAssociations += 1;
            else setCourseContextByProject((items) => ({
              ...items,
              [projectId]: [...new Set([...(items[projectId] ?? []), course.id])],
            }));
          }
          await runCourseExtraction(course.id);
        } catch {
          failedUploads += 1;
        }
      }
      const messages = [`${uploaded} cours importé(s).`];
      if (failedUploads) messages.push(`${failedUploads} échec(s) d’import.`);
      if (failedAssociations) messages.push(`${failedAssociations} cours non associé(s) au projet.`);
      showToast(messages.join(" "));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erreur inconnue";
      showToast(`Envoi interrompu : ${message}`);
    } finally {
      setCourseSaving(false);
    }
  }

  async function importDriveFiles(projectId?: string) {
    if (!isGoogleDriveConfigured()) {
      openGoogleSettings();
      showToast("Configure l’intégration dans l’écran Compte Google pour continuer.");
      return;
    }
    setDriveImporting(true);
    try {
      const files = await selectGoogleDriveFiles();
      if (files.length) await addGeneralCourseFiles(files, projectId);
    } catch (error) {
      showToast(`Import Drive impossible : ${getErrorMessage(error)}`);
    } finally {
      setDriveImporting(false);
    }
  }

  async function updateGeneralCourseClassification(id: string, subject: string, studyYear: string, courseName?: string) {
    const course = generalCourses.find((item) => item.id === id);
    if (!course) return;
    const cleanCourseName = courseName?.trim() || course.course || courseNameFromFile(course.title);
    const cleanSubject = subject.trim() || course.subject;
    setGeneralCourses((items) => items.map((course) => course.id === id
      ? { ...course, course: cleanCourseName, subject: cleanSubject, studyYear }
      : course));
    if (!supabase) return;
    const { error } = await supabase.from("user_courses").update({
      course: cleanCourseName,
      subject: cleanSubject,
      study_year: studyYear,
    }).eq("id", id);
    if (error) {
      showToast(`Classement non enregistré : ${error.message}`);
      setCoursesReloadKey((key) => key + 1);
    }
  }

  async function downloadGeneralCourse(id: string) {
    const course = generalCourses.find((item) => item.id === id);
    if (!course || !supabase) return;
    const { data, error } = await supabase.storage.from("user-courses").download(course.storagePath);
    if (error) {
      showToast(`Téléchargement impossible : ${error.message}`);
      return;
    }
    const url = URL.createObjectURL(data);
    const link = document.createElement("a");
    link.href = url;
    link.download = course.title;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function deleteGeneralCourse(id: string) {
    const course = generalCourses.find((item) => item.id === id);
    if (!course || !supabase || !window.confirm(`Supprimer définitivement « ${course.title} » ?`)) return;
    const { error: storageError } = await supabase.storage.from("user-courses").remove([course.storagePath]);
    if (storageError) {
      showToast(`Fichier non supprimé : ${storageError.message}`);
      return;
    }
    const { error } = await supabase.from("user_courses").delete().eq("id", id);
    if (error) {
      showToast(`Fiche non supprimée : ${error.message}`);
      return;
    }
    setGeneralCourses((items) => items.filter((item) => item.id !== id));
    if (reviewingCourseId === id) setReviewingCourseId(null);
    showToast("Cours supprimé.");
  }

  async function toggleCourseContext(projectId: string, courseId: string) {
    const current = courseContextByProject[projectId] ?? [];
    const wasSelected = current.includes(courseId);
    const next = wasSelected ? current.filter((id) => id !== courseId) : [...current, courseId];
    setCourseContextByProject((items) => ({ ...items, [projectId]: next }));
    if (!supabase) return;
    const { error } = wasSelected
      ? await supabase.from("project_course_links").delete().eq("project_id", projectId).eq("course_id", courseId)
      : await supabase.from("project_course_links").insert({ project_id: projectId, course_id: courseId });
    if (error) {
      setCourseContextByProject((items) => ({ ...items, [projectId]: current }));
      showToast(`Association non enregistrée : ${getTableSetupMessage(error, "des associations cours-projets", "project_courses.sql")}`);
    }
  }

  function selectSection(next: Section) {
    if (activeProjectId) rememberWorkspaceLocation({ view: "project", projectId: activeProjectId, section: next });
    setSection(next);
    setMobileNavOpen(false);
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <button className="brand-lockup" type="button" onClick={openProjects} aria-label="Retour à mes projets">
          <span className="brand-mark"><GraduationCap size={19} strokeWidth={1.8} /></span>
          <span className="brand-word">archi<span>prof</span><small>ATELIER D’APPRENTISSAGE</small></span>
        </button>
        <div className="topbar-right">
          <button className="secondary-button topbar-google-button" type="button" onClick={openGoogleSettings}><HardDriveDownload size={15} /><span>Google Drive</span></button>
          <button className="profile-chip authenticated-profile" type="button" onClick={onSignOut} aria-label={`Se déconnecter de ${displayName}`} title={userEmail}>
            <span className="profile-avatar">{displayName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span><span className="profile-name">{displayName}</span><LogOut size={15} />
          </button>
          {activeProject && <button className="mobile-menu-button" type="button" onClick={() => setMobileNavOpen((value) => !value)} aria-label="Ouvrir le menu"><Menu size={20} /></button>}
        </div>
      </header>

      <main className="main-frame">
        {!activeProject ? (
          showGoogleSettings ? (
            <GoogleDriveSettingsView configured={isGoogleDriveConfigured()} ready={drivePickerReady} config={googleDriveConfig} configSaving={googleDriveConfigSaving} email={googleAccountEmail} busy={googleAccountBusy} error={googleAccountError} onBack={openProjects} onConnect={() => { void connectGoogleAccount(); }} onDisconnect={() => { void disconnectGoogleAccount(); }} onSaveConfig={(config) => { void updateGoogleDriveConfig(config); }} />
          ) : showCourseLibrary ? (
            <GeneralCoursesView
              courses={visibleGeneralCourses}
              allCourses={generalCourses}
              loading={coursesLoading}
              error={coursesError}
              saving={courseSaving}
              search={courseSearch}
              subjectFilter={courseSubjectFilter}
              yearFilter={courseYearFilter}
              reviewingCourse={generalCourses.find((course) => course.id === reviewingCourseId) ?? null}
              onSearch={setCourseSearch}
              onSubjectFilter={setCourseSubjectFilter}
              onYearFilter={setCourseYearFilter}
              onFiles={addGeneralCourseFiles}
              onImportDrive={() => { void importDriveFiles(); }}
              driveImporting={driveImporting || (isGoogleDriveConfigured() && !drivePickerReady)}
              onSaveClassification={updateGeneralCourseClassification}
              onDownload={downloadGeneralCourse}
              onDelete={deleteGeneralCourse}
              onReview={(courseId) => openCourseLibrary(courseId)}
              onBack={openProjects}
              onExitReview={() => openCourseLibrary()}
              onRetry={() => setCoursesReloadKey((key) => key + 1)}
              onExtract={runCourseExtraction}
              onIndex={runCourseEmbeddingBackfill}
              onStudy={runCourseStudy}
              study={reviewingCourseId ? courseStudies[reviewingCourseId] ?? null : null}
              studyBusy={reviewingCourseId ? courseStudyPendingIds.includes(reviewingCourseId) : false}
              studyError={reviewingCourseId ? courseStudyErrors[reviewingCourseId] ?? "" : ""}
              extractingCourseIds={extractingCourseIds}
              indexingCourseIds={indexingCourseIds}
            />
          ) : (
            <ProjectsHome
              projects={visibleProjects}
              greetingName={greetingName}
              loading={projectsLoading}
              error={projectsError}
              search={search}
              onSearch={setSearch}
              onOpen={openProject}
              onCreate={() => setShowCreate(true)}
              onOpenCourses={openCourseLibrary}
              onRetry={() => setProjectsReloadKey((key) => key + 1)}
            />
          )
        ) : (
          <div className="workspace-layout">
            <aside className={`workspace-sidebar ${mobileNavOpen ? "is-open" : ""}`}>
              <button className="back-projects" type="button" onClick={openProjects}>
                <ArrowLeft size={15} /> <span>Mes projets</span>
              </button>
              <div className="sidebar-project-switcher">
                <span className="switcher-caption">PROJET ACTIF</span>
                <select value={activeProject.id} onChange={(event) => openProject(event.target.value)} aria-label="Changer de projet">
                  {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
                <ChevronDown className="switcher-chevron" size={15} />
              </div>
              <div className="sidebar-label">ESPACE DE TRAVAIL</div>
              <nav className="workspace-nav" aria-label="Sections du projet">
                <NavItem active={section === "chat"} icon={<MessageSquareText size={18} />} label="Assistant" onClick={() => selectSection("chat")} />
                <NavItem active={section === "documents"} icon={<LibraryBig size={18} />} label="Documents" count={activeProject.files.length} onClick={() => selectSection("documents")} />
                <NavItem active={section === "exercises"} icon={<BookOpen size={18} />} label="Exercices" onClick={() => selectSection("exercises")} />
                <NavItem active={section === "notes"} icon={<FileText size={18} />} label="Notes de projet" onClick={() => selectSection("notes")} />
              </nav>
              <div className="sidebar-bottom">
                <div className="side-tip"><Sparkles size={16} /><span>Chaque projet garde son propre contexte et ses documents.</span></div>
              </div>
            </aside>

            <section className="workspace-content">
              <div className="workspace-heading">
                <div className="breadcrumbs"><button type="button" onClick={openProjects}>Mes projets</button><ChevronRight size={14} /><span>{activeProject.name}</span></div>
                <div className="project-heading-row">
                  <div>
                    <div className="project-kicker"><span className={`status-dot ${statusClass[activeProject.status]}`} />{activeProject.status}<span className="heading-separator">·</span>{activeProject.type}</div>
                    <h1>{activeProject.name}</h1>
                    <p>{activeProject.term} <span>·</span> {activeProject.location}</p>
                  </div>
                </div>
              </div>

              {section === "chat" && <ChatView project={activeProject} chat={chat} question={question} imageFiles={chatImages} generalCourses={generalCourses} selectedCourseIds={courseContextByProject[activeProject.id] ?? []} isSubmitting={chatPendingProjectId !== null} isLoadingThisChat={chatPendingProjectId === activeProject.id} isHistoryLoading={chatHistoryLoadingProjectId === activeProject.id} onToggleCourse={(courseId) => toggleCourseContext(activeProject.id, courseId)} onQuestion={setQuestion} onImageFiles={addChatImages} onRemoveImage={(index) => setChatImages((images) => images.filter((_, itemIndex) => itemIndex !== index))} onSubmit={addQuestion} onNavigate={selectSection} showAllHistory={showAllHistory} onShowHistory={() => setShowAllHistory((value) => !value)} />}
              {section === "documents" && <DocumentsView project={activeProject} files={visibleFiles} linkedCourses={generalCourses.filter((course) => (courseContextByProject[activeProject.id] ?? []).includes(course.id))} search={fileSearch} onSearch={setFileSearch} onFiles={addFiles} onAddSource={addTextSource} sourceSaving={sourceSaving} uploadBusy={projectUploadBusy} documentsError={projectDocumentsError} extractingDocumentIds={extractingProjectDocumentIds} onExtractDocument={(documentId) => runProjectDocumentExtraction(activeProject.id, documentId)} driveImporting={driveImporting || (isGoogleDriveConfigured() && !drivePickerReady)} onImportDrive={() => { void importDriveFiles(activeProject.id); }} onReviewCourse={(courseId) => openCourseLibrary(courseId)} onAnalyzeImage={attachProjectImage} />}
              {section === "exercises" && <ProjectExercises key={activeProject.id} project={{ id: activeProject.id, name: activeProject.name, project_type: activeProject.type, location: activeProject.location || null, summary: activeProject.summary }} documents={activeProject.files} questions={chat.filter((item) => item.role === "student" && item.text.trim()).map((item) => ({ id: item.messageId ?? String(item.id), text: item.text }))} onShowDocuments={() => selectSection("documents")} />}
              {section === "notes" && <NotesView project={activeProject} />}
            </section>
          </div>
        )}
      </main>

      {showCreate && <CreateProjectDialog name={newName} type={newType} description={newSummary} courses={visibleProjectCourses} coursesLoading={coursesLoading} coursesError={coursesError} courseSearch={projectCourseSearch} selectedCourseIds={newProjectCourseIds} saving={projectSaving} onName={setNewName} onType={setNewType} onDescription={setNewSummary} onCourseSearch={setProjectCourseSearch} onToggleCourse={(courseId) => setNewProjectCourseIds((current) => current.includes(courseId) ? current.filter((id) => id !== courseId) : [...current, courseId])} onClose={() => setShowCreate(false)} onSubmit={createProject} />}
      {toast && <div className="toast-message" role="status"><Check size={16} />{toast}</div>}
    </div>
  );
}

function GoogleDriveSettingsView({ configured, ready, config, configSaving, email, busy, error, onBack, onConnect, onDisconnect, onSaveConfig }: {
  configured: boolean;
  ready: boolean;
  config: GoogleDriveConfig;
  configSaving: boolean;
  email: string | null;
  busy: boolean;
  error: string;
  onBack: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onSaveConfig: (config: GoogleDriveConfig) => void;
}) {
  const [clientId, setClientId] = useState(config.clientId);
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [appId, setAppId] = useState(config.appId);

  useEffect(() => {
    setClientId(config.clientId);
    setApiKey(config.apiKey);
    setAppId(config.appId);
  }, [config]);

  return (
    <section className="projects-home general-courses-home google-drive-settings">
      <button className="back-projects" type="button" onClick={onBack}><ArrowLeft size={15} /> <span>Mes projets</span></button>
      <div className="home-intro general-courses-intro">
        <div className="eyebrow"><span className="eyebrow-line" /> CONNEXIONS</div>
        <div className="home-heading-row"><div><h1>Compte Google<span className="hello-period">.</span></h1><p>Connecte ton compte pour importer tes documents Drive dans ta bibliothèque privée.</p></div></div>
      </div>
      <section className="google-drive-account-panel" aria-labelledby="google-drive-account-title">
        <div className="google-drive-account-mark"><HardDriveDownload size={21} /></div>
        <div className="google-drive-account-details">
          <h2 id="google-drive-account-title">Google Drive</h2>
          {email ? <><p className="google-drive-account-email">{email}</p><p className="google-drive-account-status"><span className="status-dot status-active" /> Compte connecté pour cette session</p></> : configured ? <p>{ready ? "Aucun compte Google connecté." : "Préparation de la connexion Google…"}</p> : <p>Renseigne les paramètres de l’application ci-dessous pour activer la connexion.</p>}
        </div>
        {email ? <button className="secondary-button" type="button" onClick={onDisconnect} disabled={busy}>{busy ? "Déconnexion…" : "Déconnecter"}</button> : <button className="primary-button" type="button" onClick={onConnect} disabled={!configured || !ready || busy}><HardDriveDownload size={16} /> {busy ? "Connexion…" : "Connecter un compte Google"}</button>}
      </section>
      <section className="google-drive-config-panel" aria-labelledby="google-drive-config-title">
        <div><h2 id="google-drive-config-title">Configuration Google</h2><p>Ces paramètres identifient l’application, pas ton compte personnel. Ils sont enregistrés dans ce navigateur.</p></div>
        <form onSubmit={(event) => { event.preventDefault(); onSaveConfig({ clientId, apiKey, appId }); }}>
          <label className="google-drive-config-field"><span>Client OAuth Web</span><input value={clientId} onChange={(event) => setClientId(event.target.value)} placeholder="…apps.googleusercontent.com" autoComplete="off" required disabled={configSaving} /></label>
          <label className="google-drive-config-field"><span>Clé API Google</span><input value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Clé API restreinte" autoComplete="off" required disabled={configSaving} /></label>
          <label className="google-drive-config-field"><span>Numéro du projet Google Cloud</span><input value={appId} onChange={(event) => setAppId(event.target.value)} placeholder="Ex. 123456789012" inputMode="numeric" autoComplete="off" required disabled={configSaving} /></label>
          <button className="primary-button" type="submit" disabled={configSaving || !clientId.trim() || !apiKey.trim() || !appId.trim()}>{configSaving ? "Enregistrement…" : "Enregistrer la configuration"}</button>
        </form>
        <p className="google-drive-config-hint">Dans Google Cloud, active Google Picker API et Drive API. Restreins la clé API à ces API et aux domaines autorisés de ton application. N’utilise jamais de secret client dans le navigateur.</p>
      </section>
      {error && <div className="file-notice" role="alert"><span className="notice-icon"><CircleHelp size={16} /></span><span><b>Connexion impossible</b> · {error}</span></div>}
      <p className="google-drive-privacy-note">L’autorisation est demandée par Google. ArchiProf ne conserve ni ton mot de passe ni le jeton d’accès après la session; seuls les fichiers que tu importes sont copiés dans ta bibliothèque privée.</p>
    </section>
  );
}

function ProjectsHome({
  projects,
  greetingName,
  loading,
  error,
  search,
  onSearch,
  onOpen,
  onCreate,
  onOpenCourses,
  onRetry,
}: {
  projects: Project[];
  greetingName: string | null;
  loading: boolean;
  error: string;
  search: string;
  onSearch: (value: string) => void;
  onOpen: (id: string) => void;
  onCreate: () => void;
  onOpenCourses: () => void;
  onRetry: () => void;
}) {
  return (
    <section className="projects-home">
      <div className="home-intro">
        <div className="eyebrow"><span className="eyebrow-line" /> TON ESPACE DE TRAVAIL</div>
        <div className="home-heading-row">
          <div><h1>{greetingName ? <>Bonjour {greetingName}</> : "Mon espace de travail"}<span className="hello-period">.</span></h1><p>Reprends là où tu en étais, ou ouvre un nouvel atelier.</p></div>
          <div className="home-actions"><button className="primary-button create-project-button" type="button" onClick={onCreate}><Plus size={18} /> Nouveau projet</button><button className="secondary-button" type="button" onClick={() => onOpenCourses()}><BookOpen size={17} /> Cours généraux</button></div>
        </div>
        <div className="home-meta-row"><span><FolderKanban size={16} /> {loading ? "…" : projects.length} projets</span><span className="meta-divider" /><span><Clock3 size={16} /> Tes espaces restent séparés</span></div>
      </div>

      <section className="projects-section" aria-labelledby="projects-title">
        <div className="section-heading-row">
          <div><h2 id="projects-title">Mes projets <span className="muted-count">{loading ? "…" : projects.length}</span></h2><p>Retrouve tes projets, leurs documents et tes conversations avec l’assistant.</p></div>
          <label className="search-box project-search"><Search size={17} /><input value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Rechercher un projet" aria-label="Rechercher un projet" />{search && <button type="button" onClick={() => onSearch("")} aria-label="Effacer la recherche"><X size={15} /></button>}</label>
        </div>
        {loading ? (
          <div className="empty-projects" role="status"><h3>Chargement de tes projets…</h3></div>
        ) : error ? (
          <div className="empty-projects" role="alert"><h3>Les projets sont indisponibles</h3><p>{error}</p><button type="button" className="text-button" onClick={onRetry}>Réessayer <ArrowRight size={15} /></button></div>
        ) : projects.length ? (
          <div className="project-grid">
            {projects.map((project, index) => <ProjectCard key={project.id} project={project} variant={index % 3 === 0 ? "one" : index % 3 === 1 ? "two" : "three"} onOpen={() => onOpen(project.id)} />)}
            <button className="new-project-card" type="button" onClick={onCreate}><span className="new-project-icon"><Plus size={21} /></span><b>Commencer un nouveau projet</b><span>Un nouvel espace, prêt à prendre forme.</span><span className="new-project-arrow"><ArrowRight size={16} /></span></button>
          </div>
        ) : (
          <div className="empty-projects"><span className="empty-icon"><FolderKanban size={22} /></span><h3>{search ? "Aucun projet trouvé" : "Ton espace commence ici"}</h3><p>{search ? "Essaie un autre nom ou efface ta recherche." : "Crée un projet pour y rassembler son contexte, ses documents et tes échanges avec l’assistant."}</p><button type="button" className="text-button" onClick={onCreate}>{search ? "Créer un projet" : "Créer mon premier projet"} <ArrowRight size={15} /></button></div>
        )}
      </section>
      <div className="home-bottom-note"><span className="note-sparkle"><Sparkles size={17} /></span><p><b>Un espace par idée.</b> Chaque projet garde son propre contexte, ses documents et ses conversations.</p><span className="note-illustration" aria-hidden="true">⌁</span></div>
    </section>
  );
}

function GeneralCoursesView({
  courses,
  allCourses,
  search,
  subjectFilter,
  yearFilter,
  reviewingCourse,
  onSearch,
  onSubjectFilter,
  onYearFilter,
  onFiles,
  onImportDrive,
  driveImporting,
  onSaveClassification,
  onReview,
  onBack,
  onExitReview,
  onRetry,
  loading,
  error,
  saving,
  onDownload,
  onDelete,
  onExtract,
  onIndex,
  onStudy,
  study,
  studyBusy,
  studyError,
  extractingCourseIds,
  indexingCourseIds,
}: {
  courses: CourseDocument[];
  allCourses: CourseDocument[];
  loading: boolean;
  error: string;
  saving: boolean;
  search: string;
  subjectFilter: string;
  yearFilter: string;
  reviewingCourse: CourseDocument | null;
  onSearch: (value: string) => void;
  onSubjectFilter: (value: string) => void;
  onYearFilter: (value: string) => void;
  onFiles: (files: FileList | null) => void | Promise<void>;
  onImportDrive: () => void;
  driveImporting: boolean;
  onSaveClassification: (id: string, subject: string, studyYear: string, courseName?: string) => void | Promise<void>;
  onDownload: (id: string) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  onReview: (id: string) => void;
  onBack: () => void;
  onExitReview: () => void;
  onRetry: () => void;
  onExtract: (id: string) => void | Promise<void>;
  onIndex: (id: string) => void | Promise<void>;
  onStudy: (id: string, mode: CourseStudyMode) => void | Promise<void>;
  study: CourseStudyResponse | null;
  studyBusy: boolean;
  studyError: string;
  extractingCourseIds: string[];
  indexingCourseIds: string[];
}) {
  const courseFileInput = useRef<HTMLInputElement>(null);
  const subjectOptions = Array.from(new Set([
    ...courseSubjectCatalog,
    ...allCourses.map((course) => course.subject).filter((subject) => subject && subject !== "À classer"),
  ])).sort((left, right) => left.localeCompare(right, "fr"));

  return (
    <section className="projects-home general-courses-home">
      <button className="back-projects" type="button" onClick={onBack}><ArrowLeft size={15} /> <span>Mes projets</span></button>
      <div className="home-intro general-courses-intro">
        <div className="eyebrow"><span className="eyebrow-line" /> ESPACE PERSONNEL</div>
        <div className="home-heading-row">
          <div><h1>Cours généraux<span className="hello-period">.</span></h1><p>Révise tes cours ici, indépendamment de tes projets.</p></div>
        </div>
        <div className="home-meta-row"><span><BookOpen size={16} /> {loading ? "…" : allCourses.length} cours</span><span className="meta-divider" /><span><FolderKanban size={16} /> Bibliothèque privée à ton compte</span></div>
      </div>
      <div className="course-add-toolbar">
        <label className="primary-button upload-button"><Upload size={17} /> {saving ? "Envoi…" : "Ajouter des cours"}<input ref={courseFileInput} type="file" multiple accept=".pdf,.doc,.docx,.ppt,.pptx,.epub,.png,.jpg,.jpeg,.webp" disabled={saving} onChange={(event) => { void onFiles(event.target.files); event.currentTarget.value = ""; }} /></label>
        <button className="secondary-button" type="button" disabled={saving || driveImporting} onClick={onImportDrive}><HardDriveDownload size={16} /> {driveImporting ? "Import Drive…" : "Importer depuis Google Drive"}</button>
      </div>
      <div className="general-courses-content">
        {error ? <div className="file-notice" role="alert"><span className="notice-icon"><CircleHelp size={16} /></span><span><b>Bibliothèque indisponible</b> · {error} <button className="text-button" type="button" onClick={onRetry}>Réessayer</button></span></div> : <div className="file-notice"><span className="notice-icon"><CircleHelp size={16} /></span><span><b>Fichiers privés</b> · Les supports sont conservés dans ton espace; leur texte peut être indexé après extraction.</span></div>}
        {reviewingCourse ? (
          <section className="course-review-panel">
            <button className="text-button" type="button" onClick={onExitReview}><ArrowLeft size={15} /> Tous les cours</button>
            <div className="feature-page-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> {reviewingCourse.course.toUpperCase()}</div><h2>{reviewingCourse.title}</h2><p>Révision indépendante de tes projets · {reviewingCourse.status}</p></div></div>
            <CourseStudyPanel result={study} busy={studyBusy} error={studyError} ready={reviewingCourse.extractionStatus === "extracted"} onGenerate={(mode) => { void onStudy(reviewingCourse.id, mode); }} />
            <Suspense fallback={<p className="course-document-preview-message" role="status">Chargement du lecteur PDF…</p>}>
              <CourseDocumentPreview file={reviewingCourse} />
            </Suspense>
            <CourseExtractionStatus course={reviewingCourse} busy={extractingCourseIds.includes(reviewingCourse.id)} indexing={indexingCourseIds.includes(reviewingCourse.id)} onExtract={onExtract} onIndex={onIndex} />
            <CourseExtractedText course={reviewingCourse} />
          </section>
        ) : (
          <>
            <div className="section-heading-row course-library-heading"><div><h2>Ma bibliothèque <span className="muted-count">{courses.length}</span></h2><p>Ces supports ne sont rattachés à aucun projet.</p></div></div>
            <div className="course-filter-row">
              <label className="search-box course-search"><Search size={17} /><input value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Rechercher un cours" aria-label="Rechercher un cours" />{search && <button type="button" onClick={() => onSearch("")} aria-label="Effacer la recherche"><X size={15} /></button>}</label>
              <label className="course-filter"><span>Matière</span><select value={subjectFilter} onChange={(event) => onSubjectFilter(event.target.value)}><option value="all">Toutes les matières</option>{subjectOptions.map((subject) => <option key={subject} value={subject}>{subject}</option>)}</select></label>
              <label className="course-filter"><span>Année d’étude</span><select value={yearFilter} onChange={(event) => onYearFilter(event.target.value)}><option value="all">Toutes les années</option>{studyYearOptions.map((year) => <option key={year} value={year}>{year}</option>)}</select></label>
            </div>
            <div className="course-library-list">
              {loading ? <div className="empty-documents" role="status"><b>Chargement de ta bibliothèque…</b></div>
                : error ? <div className="empty-documents" role="alert"><b>Les cours sont indisponibles.</b><button className="text-button" type="button" onClick={onRetry}>Réessayer <ArrowRight size={15} /></button></div>
                  : courses.length ? courses.map((course) => <CourseLibraryRow key={course.id} course={course} subjectOptions={subjectOptions} onSaveClassification={onSaveClassification} onDownload={onDownload} onDelete={onDelete} onReview={onReview} />)
                    : search ? <div className="empty-documents"><span className="empty-icon"><Search size={21} /></span><b>Aucun cours trouvé</b><p>Essaie avec un autre terme ou efface ta recherche.</p></div>
                      : <div className="empty-documents first-course-empty"><span className="empty-icon"><BookOpen size={21} /></span><b>Ta bibliothèque commence ici</b><p>Ajoute un support PDF, Word ou une image de cours. Il sera stocké dans ton espace privé, classable par matière et année, puis téléchargeable. Après extraction, son détail te permettra de générer une synthèse ou un QCM. Taille maximale : 50 Mo par fichier.</p><button className="primary-button" type="button" disabled={saving} onClick={() => courseFileInput.current?.click()}><Upload size={16} /> Ajouter mon premier cours</button></div>}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function CourseLibraryRow({ course, subjectOptions, onSaveClassification, onDownload, onDelete, onReview }: {
  course: CourseDocument;
  subjectOptions: string[];
  onSaveClassification: (id: string, subject: string, studyYear: string, courseName?: string) => void | Promise<void>;
  onDownload: (id: string) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  onReview: (id: string) => void;
}) {
  return (
    <article className="course-library-row" key={course.id}>
      <span className="document-icon document-plan"><BookOpen size={18} /></span>
      <span className="course-library-info"><b>{course.title}</b><small>{course.subject === "À classer" ? "Matière à choisir" : course.subject} · {course.studyYear} · {course.meta}</small></span>
      <label className="course-row-field course-row-name"><span>Nom du cours</span><input aria-label={`Nom du cours de ${course.title}`} defaultValue={course.course} onBlur={(event) => { const courseName = event.currentTarget.value.trim(); if (courseName && courseName !== course.course) void onSaveClassification(course.id, course.subject, course.studyYear, courseName); }} /></label>
      <label className="course-row-field course-row-subject"><span>Matière</span><select aria-label={`Matière de ${course.title}`} value={subjectOptions.includes(course.subject) ? course.subject : ""} onChange={(event) => { void onSaveClassification(course.id, event.target.value, course.studyYear, course.course); }}><option value="">Choisir une matière</option>{subjectOptions.map((subject) => <option key={subject} value={subject}>{subject}</option>)}</select></label>
      <label className="course-row-field course-row-year"><span>Année d’étude</span><select aria-label={`Année d’étude de ${course.title}`} value={course.studyYear} onChange={(event) => { void onSaveClassification(course.id, course.subject, event.target.value, course.course); }}>{studyYearOptions.map((year) => <option key={year} value={year}>{year}</option>)}</select></label>
      <span className="file-state"><i />{course.status}</span>
      <button className="icon-button" type="button" onClick={() => { void onDownload(course.id); }} aria-label={`Télécharger ${course.title}`} title="Télécharger"><Download size={16} /></button>
      <button className="icon-button" type="button" onClick={() => { void onDelete(course.id); }} aria-label={`Supprimer ${course.title}`} title="Supprimer"><Trash2 size={16} /></button>
      <button className="secondary-button" type="button" onClick={() => onReview(course.id)}>Réviser <ArrowRight size={15} /></button>
    </article>
  );
}

function ProjectCard({ project, variant, onOpen }: { project: Project; variant: "one" | "two" | "three"; onOpen: () => void }) {
  return (
    <article className="project-card">
      <button className="project-card-open" type="button" onClick={onOpen} aria-label={`Ouvrir le projet ${project.name}`}>
        <ProjectArtwork variant={variant} />
        <div className="project-card-body">
          <div className="project-card-kicker"><span className={`status-dot ${statusClass[project.status]}`} />{project.status}<span>·</span>{project.type}</div>
          <div className="project-card-title-row"><h3>{project.name}</h3><span className="card-arrow"><ArrowUpRightIcon /></span></div>
          <p className="project-card-summary">{project.summary}</p>
          <div className="project-card-progress"><div className="progress-label"><span>Avancement</span><b>{project.progress}%</b></div><div className="progress-track"><span style={{ width: `${project.progress}%` }} /></div></div>
          <div className="project-card-footer"><span><Clock3 size={14} />{project.updated}</span><span>{project.files.length} documents</span></div>
        </div>
      </button>
    </article>
  );
}

function ArrowUpRightIcon() {
  return <ArrowDownLeft size={16} className="arrow-up-right" />;
}

function NavItem({ active, icon, label, count, onClick }: { active: boolean; icon: ReactNode; label: string; count?: number; onClick: () => void }) {
  return <button className={`workspace-nav-item ${active ? "active" : ""}`} type="button" onClick={onClick}>{icon}<span>{label}</span>{count !== undefined && <small>{count}</small>}</button>;
}

function ChatView({
  project,
  chat,
  question,
  imageFiles,
  generalCourses,
  selectedCourseIds,
  onToggleCourse,
  isSubmitting,
  isLoadingThisChat,
  isHistoryLoading,
  onQuestion,
  onImageFiles,
  onRemoveImage,
  onSubmit,
  onNavigate,
  showAllHistory,
  onShowHistory,
}: {
  project: Project;
  chat: ChatItem[];
  question: string;
  imageFiles: File[];
  generalCourses: CourseDocument[];
  selectedCourseIds: string[];
  isSubmitting: boolean;
  isLoadingThisChat: boolean;
  isHistoryLoading: boolean;
  onToggleCourse: (courseId: string) => void;
  onQuestion: (value: string) => void;
  onImageFiles: (files: FileList | null) => void;
  onRemoveImage: (index: number) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onNavigate: (section: Section) => void;
  showAllHistory: boolean;
  onShowHistory: () => void;
}) {
  const recentQuestions = chat.filter((item) => item.role === "student").slice().reverse();
  const visibleRecentQuestions = showAllHistory ? recentQuestions : recentQuestions.slice(0, 3);
  const [coursePickerOpen, setCoursePickerOpen] = useState(false);
  const [courseSearch, setCourseSearch] = useState("");
  const [citationPreview, setCitationPreview] = useState<{
    citation: AssistantCitation;
    course: CourseDocument | null;
    projectDocument: ProjectDocument | null;
    sectionTitle: string;
    title: string;
    location: string | null;
  } | null>(null);
  const selectedCourses = generalCourses.filter((course) => selectedCourseIds.includes(course.id));
  const matchingCourses = generalCourses.filter((course) =>
    `${course.title} ${course.course} ${course.subject} ${course.studyYear}`.toLowerCase().includes(courseSearch.toLowerCase()),
  );
  const visibleMatchingCourses = matchingCourses.slice(0, 40);
  function openCitation(citation: AssistantCitation, sectionTitle: string, location: string | null) {
    const course = generalCourses.find((item) => item.id === citation.source_id) ?? null;
    const projectDocument = project.files.find((item) => item.id === citation.source_id) ?? null;
    setCitationPreview({
      citation,
      course,
      projectDocument,
      sectionTitle,
      title: citationSourceTitle(citation, generalCourses, project.files, sectionTitle),
      location,
    });
  }
  useEffect(() => {
    if (!citationPreview) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCitationPreview(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [citationPreview]);
  return (
    <div className="chat-layout">
      <section className="chat-panel" aria-label="Conversation avec ArchiProf">
        <div className="chat-session-header"><div className="assistant-identity"><div className="assistant-avatar"><img src={assistantPortrait} alt="" /></div><div><b>ArchiProf</b><span>Assistant pédagogique · {project.name}</span></div><span className="online-status"><i /> Réponses avec sources</span></div></div>
        <div className="chat-messages">
          <div className="date-divider"><span>Historique du projet</span></div>
          {chat.map((item) => item.role === "student" ? (
            <div className="message-row student-message" id={`message-${item.id}`} key={item.id}><div className="student-bubble">{item.text}{item.imageNames?.map((name) => <span className="student-image-attachment" key={name}><Paperclip size={12} />{name}</span>)}</div><span className="message-time">{item.time}</span></div>
          ) : (
            <div className="assistant-message-block" id={`message-${item.id}`} key={item.id}>
              <div className="message-assistant-avatar"><img src={assistantPortrait} alt="" /></div>
              <div className="assistant-message-content"><div className="assistant-message-meta"><b>ArchiProf</b><time>{item.time}</time></div><p className="assistant-intro">{item.text}</p>
                {item.error && <p role="alert">{item.error}</p>}
                {item.answer && <StructuredAnswer answer={item.answer} generalCourses={generalCourses} projectDocuments={project.files} onCitationClick={openCitation} />}
              </div>
            </div>
          ))}
          <div className="prompt-suggestions"><span>POUR CONTINUER</span><div>{suggestedQuestions.map((suggestion) => <button key={suggestion} type="button" onClick={() => onQuestion(suggestion)}>{suggestion}<ArrowRight size={13} /></button>)}</div></div>
        </div>
        <form className="chat-composer" onSubmit={onSubmit}>
          {imageFiles.length > 0 && <div className="chat-image-attachments" aria-label="Images jointes">{imageFiles.map((file, index) => <span key={`${file.name}-${index}`}><FileImage size={13} />{file.name}<button type="button" aria-label={`Retirer ${file.name}`} onClick={() => onRemoveImage(index)} disabled={isSubmitting}><X size={13} /></button></span>)}</div>}
          <textarea value={question} onChange={(event) => onQuestion(event.target.value)} placeholder="Pose une question sur ton projet ou tes cours…" rows={2} aria-label="Écrire une question" onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
          <div className="composer-footer"><span aria-live="polite"><Sparkles size={14} /> {isHistoryLoading ? "Chargement de l’historique…" : isLoadingThisChat ? "Recherche et préparation de la réponse…" : "Les réponses citent les sources disponibles"}</span><label className="icon-button composer-attach" title="Joindre une image" aria-label="Joindre une image"><Paperclip size={16} /><input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={isSubmitting || isHistoryLoading} onChange={(event) => { onImageFiles(event.target.files); event.currentTarget.value = ""; }} /></label><button className="send-button" type="submit" disabled={(!question.trim() && !imageFiles.length) || isSubmitting || isHistoryLoading} aria-label="Envoyer la question"><Send size={16} /></button></div>
        </form>
        <p className="chat-disclaimer">ArchiProf accompagne ta réflexion, mais ne remplace pas les retours de ton enseignant.</p>
      </section>
      <aside className="chat-context-panel">
        <section className="context-card project-context-card"><div className="context-card-heading"><span className="context-icon context-icon-sage"><FolderKanban size={16} /></span><span>CONTEXTE DU PROJET</span><button type="button" aria-label="Plus d’options"><MoreHorizontal size={17} /></button></div><h3>{project.name}</h3><p>{project.summary}</p><div className="context-tags"><span>{project.type}</span><span>{project.location}</span></div><button className="context-link" type="button" onClick={() => onNavigate("notes")}>Voir les notes du projet <ArrowRight size={14} /></button></section>
        <section className="context-card general-course-context"><div className="context-card-heading"><span className="context-icon context-icon-blue"><BookOpen size={16} /></span><span>COURS GÉNÉRAUX</span><span className="context-count">{selectedCourseIds.length}</span></div><p className="context-helper">{selectedCourseIds.length ? "Cours associés à ce projet." : "Aucun cours associé à ce projet."}</p>{selectedCourses.length > 0 && <div className="course-context-list">{selectedCourses.map((course) => <div className="course-context-option" key={course.id}><span><b>{course.course}</b><small>{course.title}</small></span><button className="course-context-remove" type="button" aria-label={`Retirer ${course.title} du projet`} onClick={() => onToggleCourse(course.id)}><X size={14} /></button></div>)}</div>}<button className="context-link" type="button" onClick={() => setCoursePickerOpen((open) => !open)}>{coursePickerOpen ? "Fermer la sélection" : "Ajouter ou retirer des cours"}<ArrowRight size={14} /></button>{coursePickerOpen && <div className="course-context-picker"><input type="search" aria-label="Rechercher un cours général" placeholder="Rechercher un cours…" value={courseSearch} onChange={(event) => setCourseSearch(event.target.value)} /><div className="course-context-list">{visibleMatchingCourses.length ? visibleMatchingCourses.map((course) => <label className="course-context-option" key={course.id}><input type="checkbox" checked={selectedCourseIds.includes(course.id)} onChange={() => onToggleCourse(course.id)} /><span><b>{course.course}</b><small>{course.title} · {course.studyYear}</small></span></label>) : <p className="course-context-empty">{generalCourses.length ? "Aucun cours ne correspond à cette recherche." : "Ajoute d’abord des cours dans ta bibliothèque."}</p>}</div>{matchingCourses.length > visibleMatchingCourses.length && <small className="course-context-note">40 résultats affichés. Précise la recherche pour affiner.</small>}</div>}<p className="context-prototype-note">Association enregistrée · analyse documentaire à venir</p></section>
        <section className="context-card sources-card"><div className="context-card-heading"><span className="context-icon context-icon-clay"><LibraryBig size={16} /></span><span>SOURCES DU PROJET</span><button type="button" aria-label="Voir les documents" onClick={() => onNavigate("documents")}><ArrowRight size={16} /></button></div><div className="source-count"><b>{project.files.length}</b><span>documents associés</span></div><div className="source-mini-list">{project.files.slice(0, 3).map((file) => <div className="source-mini" key={file.id}><span className="mini-file-icon"><ProjectIcon kind={file.icon} /></span><span><b>{file.name}</b><small>{file.state}</small></span></div>)}</div><button className="context-link" type="button" onClick={() => onNavigate("documents")}>Ouvrir la bibliothèque <ArrowRight size={14} /></button></section>
        <section className="context-card history-card"><div className="context-card-heading"><span className="context-icon context-icon-blue"><Clock3 size={16} /></span><span>HISTORIQUE RÉCENT</span></div><div className="history-list">{visibleRecentQuestions.length ? visibleRecentQuestions.map((item, index) => <button type="button" className="history-item" key={item.id} onClick={() => document.getElementById(`message-${item.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}><span className="history-index">{String(index + 1).padStart(2, "0")}</span><span><b>{item.text}</b><small>{item.time}</small></span><ChevronRight size={15} /></button>) : <p className="context-helper">Tes questions récentes apparaîtront ici.</p>}</div>{recentQuestions.length > 3 && <button className="context-link" type="button" onClick={onShowHistory}>{showAllHistory ? "Réduire l’historique" : "Voir l’historique complet"}<ArrowRight size={14} /></button>}</section>
      </aside>
      {citationPreview && <div className="citation-preview-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCitationPreview(null); }}>
        <section className="citation-preview-dialog" role="dialog" aria-modal="true" aria-labelledby="citation-preview-title">
          <header className="citation-preview-header">
            <div><span className="citation-preview-section">{citationPreview.sectionTitle}</span><h2 id="citation-preview-title">{citationPreview.title}</h2>{citationPreview.location && <p>{citationPreview.location}</p>}</div>
            <button type="button" className="icon-button" aria-label="Fermer la source" onClick={() => setCitationPreview(null)}><X size={18} /></button>
          </header>
          {citationPreview.course
            ? <Suspense fallback={<p role="status">Chargement du document…</p>}><CourseDocumentPreview key={`${citationPreview.course.id}-${citationPreview.citation.page_number ?? 1}`} file={citationPreview.course} initialPage={citationPreview.citation.page_number ?? 1} /></Suspense>
            : citationPreview.projectDocument
              ? <div>
                <Suspense fallback={<p role="status">Chargement du document…</p>}>
                  <CourseDocumentPreview
                    key={`${citationPreview.projectDocument.id}-${citationPreview.citation.page_number ?? 1}`}
                    file={{ ...citationPreview.projectDocument, title: citationPreview.projectDocument.name }}
                    bucket="project-documents"
                    initialPage={citationPreview.citation.page_number ?? 1}
                  />
                </Suspense>
                <ProjectDocumentExtractedText document={citationPreview.projectDocument} />
              </div>
              : <blockquote className="citation-preview-excerpt">{citationPreview.citation.excerpt}</blockquote>}
        </section>
      </div>}
    </div>
  );
}

function StructuredAnswer({ answer, generalCourses, projectDocuments, onCitationClick }: {
  answer: AssistantAnswer;
  generalCourses: CourseDocument[];
  projectDocuments: ProjectDocument[];
  onCitationClick: (citation: AssistantCitation, sectionTitle: string, location: string | null) => void;
}) {
  const sections = [
    { title: "Dans tes cours", tag: "COURS", className: "course-answer", content: answer.cours },
    {
      title: "Dans les documents du projet",
      tag: "PROJET",
      className: "project-document-answer",
      content: answer.documents_projet ?? {
        text: "Aucun document de projet pertinent n'a été retrouvé.",
        citations: [],
      },
    },
    { title: "Règle générale", tag: "GÉNÉRAL", className: "general-answer", content: answer.regle_generale },
    { title: "Source réglementaire locale", tag: "LOCAL", className: "local-answer", content: answer.source_reglementaire_locale },
  ];
  const generalText = answer.regle_generale.text.trim();
  const hasGeneralAnswer = answer.generation_status === "generated"
    && !/^Aucune? (?:règle|regle) (?:générale|generale) pertinente/i.test(generalText);
  const relevantSections = sections.filter((section) =>
    section.content.citations.length > 0 || (section.className === "general-answer" && hasGeneralAnswer),
  );
  const hasCitations = relevantSections.some((section) => section.content.citations.length > 0);
  const generationLabel = answer.generation_status === "generated"
    ? hasCitations ? "Réponse générée avec sources" : "Réponse générée sans source"
    : answer.generation_status === "no_sources"
      ? "Aucune source pertinente"
      : "Extraits des sources retrouvées";
  return (
    <div className="answer-structure">
      <span className="source-tag answer-mode-label">{generationLabel}</span>
      {relevantSections.map((section, index) => (
        <article className={`answer-section ${section.className}`} key={section.title}>
          <div className="answer-section-title"><span className="answer-section-mark">{String(index + 1).padStart(2, "0")}</span><span>{section.title}</span><span className="source-tag">{section.tag}</span></div>
          <p>{section.content.text}</p>
          {section.content.citations.map((citation, citationIndex) => {
            const slideLocator = citation.locator?.toLocaleLowerCase().startsWith("diapositive")
              ? citation.locator
              : `Diapositive ${citation.locator ?? citation.page_number ?? ""}`;
            const location = citation.locator_type === "slide"
              ? slideLocator
              : citation.page_number
                ? `Page ${citation.page_number}`
                : citation.locator;
            const sourceTitle = citationSourceTitle(citation, generalCourses, projectDocuments, section.title);
            return (
              <button className="citation-link citation-link-button" type="button" key={`${citation.source_id}-${citationIndex}`} aria-label={`Ouvrir la source ${sourceTitle}${location ? `, ${location}` : ""}`} onClick={() => onCitationClick(citation, section.title, location ?? null)}>
                <BookOpen size={14} />
                <span>
                  <b>{sourceTitle}</b>
                  {location && <small>{location}</small>}
                  <small>{citation.excerpt}</small>
                </span>
              </button>
            );
          })}
        </article>
      ))}
      {!relevantSections.length && answer.warning_no_source && answer.warning_no_source !== answer.source_reglementaire_locale.text && <div className="answer-hint"><Sparkles size={14} /> {answer.warning_no_source}</div>}
    </div>
  );
}

function DocumentsView({ project, files, linkedCourses, search, onSearch, onFiles, onAddSource, sourceSaving, uploadBusy, documentsError, extractingDocumentIds, onExtractDocument, driveImporting, onImportDrive, onReviewCourse, onAnalyzeImage }: {
  project: Project;
  files: Project["files"];
  linkedCourses: CourseDocument[];
  search: string;
  onSearch: (value: string) => void;
  onFiles: (files: FileList | null) => Promise<void>;
  onAddSource: (input: { title: string; text: string; sourceType: IngestSourceType; locality: string }) => Promise<void>;
  sourceSaving: boolean;
  uploadBusy: boolean;
  documentsError: string;
  extractingDocumentIds: string[];
  onExtractDocument: (documentId: string) => void | Promise<void>;
  driveImporting: boolean;
  onImportDrive: () => void;
  onReviewCourse: (courseId: string) => void;
  onAnalyzeImage: (file: ProjectDocument) => void | Promise<void>;
}) {
  const [sourceFormOpen, setSourceFormOpen] = useState(false);
  const [sourceTitle, setSourceTitle] = useState("");
  const [sourceType, setSourceType] = useState<IngestSourceType>("general");
  const [sourceText, setSourceText] = useState("");
  const [sourceLocality, setSourceLocality] = useState(project.location === "À préciser" ? "" : project.location);
  const [sourceError, setSourceError] = useState("");
  const [previewDocument, setPreviewDocument] = useState<ProjectDocument | null>(null);

  async function submitSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSourceError("");
    try {
      await onAddSource({ title: sourceTitle.trim(), text: sourceText.trim(), sourceType, locality: sourceLocality.trim() });
      setSourceTitle("");
      setSourceText("");
      setSourceFormOpen(false);
    } catch (error) {
      setSourceError(getErrorMessage(error));
    }
  }

  return (
    <section className="feature-page">
      <div className="feature-page-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> ESPACE DOCUMENTAIRE</div><h2>Bibliothèque du projet</h2><p>Retrouve les documents de « {project.name} » et leur état d’indexation.</p></div><div className="document-heading-actions"><button className="secondary-button" type="button" aria-expanded={sourceFormOpen} onClick={() => { setSourceFormOpen((open) => !open); setSourceError(""); }}><Plus size={16} /> Ajouter un texte source</button><label className={`primary-button upload-button${uploadBusy ? " is-disabled" : ""}`}><Upload size={17} /> {uploadBusy ? "Envoi…" : "Ajouter des fichiers"}<input type="file" multiple accept=".pdf,.doc,.docx,.ppt,.pptx,.epub,.png,.jpg,.jpeg,.webp" disabled={uploadBusy} onChange={(event) => { void onFiles(event.target.files); event.currentTarget.value = ""; }} /></label></div></div>
      {documentsError ? <div className="file-notice" role="alert"><span className="notice-icon"><CircleHelp size={16} /></span><span><b>Configuration des documents manquante</b> · {documentsError}</span></div> : <div className="file-notice"><span className="notice-icon"><CircleHelp size={16} /></span><span><b>Documents privés du projet</b> · Les fichiers sont enregistrés dans ton espace. Les images peuvent être jointes à une question de l’assistant.</span></div>}
      {sourceFormOpen && <form className="text-source-form" onSubmit={submitSource}>
        <div className="text-source-form-heading"><div><span className="eyebrow">NOUVELLE SOURCE</span><h3>Ajouter un extrait à la recherche</h3></div><button className="icon-button" type="button" aria-label="Fermer le formulaire" onClick={() => setSourceFormOpen(false)}><X size={17} /></button></div>
        <div className="text-source-fields">
          <label>Nom de la source<input required maxLength={140} value={sourceTitle} onChange={(event) => setSourceTitle(event.target.value)} placeholder="Ex. PLU de Lyon — stationnement" /></label>
          <label>Catégorie<select value={sourceType} onChange={(event) => { const nextType = event.target.value as IngestSourceType; setSourceType(nextType); if (nextType === "local_regulation" && !sourceLocality) setSourceLocality(project.location === "À préciser" ? "" : project.location); }}><option value="general">Règle générale</option><option value="local_regulation">Règlement local</option></select></label>
          {sourceType === "local_regulation" && <label>Commune concernée<input required maxLength={200} value={sourceLocality} onChange={(event) => setSourceLocality(event.target.value)} placeholder="Ex. Lyon" /></label>}
          <label className="text-source-content">Texte à indexer<textarea required maxLength={40000} rows={6} value={sourceText} onChange={(event) => setSourceText(event.target.value)} placeholder="Colle ici un extrait de cours, de règlement ou de référence…" /></label>
        </div>
        {sourceError && <p className="text-source-error" role="alert">{sourceError}</p>}
        <div className="text-source-form-footer"><span>{sourceText.length.toLocaleString("fr-FR")} / 40 000 caractères</span><button className="primary-button" type="submit" disabled={sourceSaving || !sourceTitle.trim() || !sourceText.trim() || (sourceType === "local_regulation" && !sourceLocality.trim())}>{sourceSaving ? "Enregistrement…" : "Enregistrer la source"}<ArrowRight size={15} /></button></div>
      </form>}
      <div className="document-toolbar"><label className="search-box"><Search size={16} /><input value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Rechercher un document" aria-label="Rechercher un document" /></label><button className="secondary-button" type="button" disabled={driveImporting} onClick={onImportDrive}><HardDriveDownload size={16} /> {driveImporting ? "Import Drive…" : "Importer depuis Google Drive"}</button></div>
      <div className="document-table">
        <div className="document-table-header"><span>DOCUMENT</span><span>ÉTAT</span><span>SOURCE</span><span /></div>
        {files.length ? files.map((file) => {
          const extracting = extractingDocumentIds.includes(file.id);
          const canExtract = file.extractionStatus === "pending" || file.extractionStatus === "failed" || file.extractionStatus === "unsupported";
          return <div className="document-row" key={file.id}>
            <div className="document-name">
              <span className={`document-icon document-${file.icon}`}><ProjectIcon kind={file.icon} /></span>
              <span><b>{file.name}</b><small>{file.meta}</small>{file.extractionError && <small role="alert">{file.extractionError}</small>}</span>
            </div>
            <span className="file-state"><i />{extracting ? "Extraction en cours…" : file.state}</span>
            <span className="file-source">Projet</span>
            <div className="document-row-actions">
              {canExtract && <button className="icon-button" type="button" title={file.extractionStatus === "pending" ? "Extraire le texte" : "Réessayer l’extraction"} aria-label={`${file.extractionStatus === "pending" ? "Extraire le texte de" : "Réessayer l’extraction de"} ${file.name}`} onClick={() => { void onExtractDocument(file.id); }} disabled={extracting}><RefreshCw size={17} /></button>}
              <button className="icon-button" type="button" title="Ouvrir le document" aria-label={`Ouvrir ${file.name}`} onClick={() => setPreviewDocument(file)}><BookOpen size={17} /></button>
              {file.icon === "image" && <button className="icon-button" type="button" title="Analyser avec l’IA" aria-label={`Analyser ${file.name} avec l’IA`} onClick={() => { void onAnalyzeImage(file); }}><Sparkles size={17} /></button>}
            </div>
          </div>;
        }) : <div className="empty-documents"><span className="empty-icon"><FileText size={21} /></span><b>Aucun document trouvé</b><p>Ajoute un fichier ou modifie ta recherche.</p></div>}
      </div>
      {linkedCourses.length > 0 && <section className="project-linked-courses"><div className="section-heading-row"><div><h3>Cours associés au projet</h3><p>Ces sources sont disponibles dans l’assistant.</p></div><span className="muted-count">{linkedCourses.length}</span></div><div className="project-linked-course-list">{linkedCourses.map((course) => <article className="project-linked-course" key={course.id}><span className="document-icon document-pdf"><BookOpen size={17} /></span><span><b>{course.title}</b><small>{course.course} · {course.status}</small></span><button className="secondary-button" type="button" onClick={() => onReviewCourse(course.id)}>Réviser <ArrowRight size={14} /></button></article>)}</div></section>}
      <div className="document-footnote"><span><Check size={15} /> {files.length + linkedCourses.length} documents dans cet espace</span><button type="button" disabled={driveImporting} onClick={onImportDrive}>Importer depuis Drive <ArrowRight size={14} /></button></div>
      {previewDocument && <div className="citation-preview-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setPreviewDocument(null); }}>
        <section className="citation-preview-dialog" role="dialog" aria-modal="true" aria-labelledby="project-document-preview-title">
          <header className="citation-preview-header"><div><span className="citation-preview-section">DOCUMENT DU PROJET</span><h2 id="project-document-preview-title">{previewDocument.name}</h2></div><button type="button" className="icon-button" aria-label="Fermer le document" onClick={() => setPreviewDocument(null)}><X size={18} /></button></header>
          <Suspense fallback={<p role="status">Chargement du document…</p>}><CourseDocumentPreview file={{ ...previewDocument, title: previewDocument.name }} bucket="project-documents" /></Suspense>
          <p className="project-document-extraction-state">{previewDocument.state}</p>
          {previewDocument.extractionError && <p role="alert">{previewDocument.extractionError}</p>}
          {previewDocument.extractionReport && <p>Rapport : {previewDocument.extractionReport.duration_ms} ms · {previewDocument.extractionReport.source_count} source(s)</p>}
          <ProjectDocumentExtractedText document={previewDocument} />
        </section>
      </div>}
    </section>
  );
}

function NotesView({ project }: { project: Project }) {
  return (
    <section className="feature-page notes-page"><div className="feature-page-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> EN CHANTIER</div><h2>Notes de projet</h2><p>Les idées et décisions à garder près de toi pour « {project.name} ».</p></div></div>{project.notes.length ? <div className="notes-board">{project.notes.map((note) => <article className={`note-card note-card-${note.tone}`} key={note.id}><span className="note-card-label">{note.label}</span><p>{note.text}</p><small>{note.created}</small></article>)}</div> : <div className="empty-projects"><span className="empty-icon"><Hammer size={22} /></span><h3>Espace en chantier</h3><p>La prise de notes n’est pas encore disponible pour ce projet.</p></div>}</section>
  );
}

function CreateProjectDialog({ name, type, description, courses, coursesLoading, coursesError, courseSearch, selectedCourseIds, saving, onName, onType, onDescription, onCourseSearch, onToggleCourse, onClose, onSubmit }: {
  name: string;
  type: string;
  description: string;
  courses: CourseDocument[];
  coursesLoading: boolean;
  coursesError: string;
  courseSearch: string;
  selectedCourseIds: string[];
  saving: boolean;
  onName: (value: string) => void;
  onType: (value: string) => void;
  onDescription: (value: string) => void;
  onCourseSearch: (value: string) => void;
  onToggleCourse: (courseId: string) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void | Promise<void>;
}) {
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
      <section className="create-modal" role="dialog" aria-modal="true" aria-labelledby="create-title">
        <div className="modal-header"><div><span className="modal-eyebrow">NOUVEL ESPACE DE TRAVAIL</span><h2 id="create-title">Donne forme à une idée.</h2></div><button className="icon-button" type="button" onClick={onClose} aria-label="Fermer" disabled={saving}><X size={19} /></button></div>
        <p className="modal-copy">Le projet sera privé à ton compte. Documents, notes et conversations ne sont pas encore sauvegardés.</p>
        <form onSubmit={onSubmit}>
          <label className="form-field"><span>Nom du projet</span><input autoFocus value={name} onChange={(event) => onName(event.target.value)} placeholder="Ex. Maison de quartier" required maxLength={80} disabled={saving} /></label>
          <label className="form-field"><span>Type de projet</span><select value={type} onChange={(event) => onType(event.target.value)} disabled={saving}><option>Projet d’architecture</option><option>Logement collectif</option><option>Équipement public</option><option>Réhabilitation</option><option>Projet libre</option></select></label>
          <label className="form-field"><span>Description / contexte</span><textarea value={description} onChange={(event) => onDescription(event.target.value)} placeholder="Décris brièvement le sujet, le lieu ou les objectifs du projet…" rows={3} maxLength={1000} disabled={saving} /></label>
          <section className="project-course-picker" aria-labelledby="project-course-title">
            <div className="project-course-heading"><b id="project-course-title">Cours généraux associés</b><span>{selectedCourseIds.length} sélectionné{selectedCourseIds.length > 1 ? "s" : ""}</span></div>
            <label className="form-field"><span className="visually-hidden">Rechercher un cours</span><input type="search" value={courseSearch} onChange={(event) => onCourseSearch(event.target.value)} placeholder="Rechercher par titre ou matière" disabled={saving} /></label>
            <div className="project-course-options">
              {coursesLoading ? <p role="status">Chargement des cours…</p> : coursesError ? <p role="alert">La bibliothèque de cours est indisponible.</p> : courses.length ? courses.map((course) => <label className="project-course-option" key={course.id}><input type="checkbox" checked={selectedCourseIds.includes(course.id)} onChange={() => onToggleCourse(course.id)} disabled={saving} /><span><b>{course.title}</b><small>{course.course} · {course.studyYear}</small></span></label>) : <p>{courseSearch ? "Aucun cours ne correspond à cette recherche." : "Aucun cours général disponible. Tu pourras en ajouter depuis la bibliothèque."}</p>}
            </div>
            <small className="project-course-hint">Facultatif. Seuls les cours sélectionnés seront associés à ce projet.</small>
          </section>
          <div className="modal-notice"><Sparkles size={16} /><span>La description sera conservée comme contexte. Les cours sont associés au projet, mais ne sont pas encore analysés par l’assistant.</span></div>
          <div className="modal-actions"><button className="secondary-button" type="button" onClick={onClose} disabled={saving}>Annuler</button><button className="primary-button" type="submit" disabled={!name.trim() || saving}>{saving ? "Enregistrement…" : "Créer le projet"} <ArrowRight size={15} /></button></div>
        </form>
      </section>
    </div>
  );
}

function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [passwordRecovery, setPasswordRecovery] = useState(false);

  useEffect(() => {
    const client = supabase;
    if (!client) {
      setSession(null);
      return;
    }

    const { data } = client.auth.onAuthStateChange((event, nextSession) => {
      setSession(nextSession);
      if (event === "PASSWORD_RECOVERY") setPasswordRecovery(true);
    });
    void client.auth.getSession().then(({ data: result, error }) => {
      if (error) {
        setSession(null);
        return;
      }
      setSession(result.session);
    });

    return () => data.subscription.unsubscribe();
  }, []);

  if (!supabase) return <AuthScreen />;
  if (session === undefined) return <main className="auth-loading" role="status">Chargement de ton espace…</main>;
  if (!session) return <AuthScreen />;
  if (passwordRecovery) {
    return <AuthScreen initialMode="update-password" onRecoveryComplete={() => setPasswordRecovery(false)} />;
  }

  const firstName = typeof session.user.user_metadata.first_name === "string"
    ? session.user.user_metadata.first_name.trim()
    : "";
  const lastName = typeof session.user.user_metadata.last_name === "string"
    ? session.user.user_metadata.last_name.trim()
    : "";
  const displayName = [firstName, lastName].filter(Boolean).join(" ") || session.user.email || "Compte étudiant";

  async function signOut() {
    if (!supabase) return;
    const { error } = await supabase.auth.signOut();
    if (!error) setSession(null);
  }

  return (
    <WorkspaceApp
      displayName={displayName}
      greetingName={firstName || null}
      userEmail={session.user.email ?? "Compte étudiant"}
      userId={session.user.id}
      onSignOut={signOut}
    />
  );
}

export default App;
