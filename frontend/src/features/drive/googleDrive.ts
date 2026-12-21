type GoogleTokenResponse = {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

type GooglePickerDocument = {
  id?: string;
  name?: string;
  mimeType?: string;
};

type GooglePickerResponse = {
  action: string;
  docs?: GooglePickerDocument[];
};

type GooglePicker = {
  setVisible: (visible: boolean) => void;
};

type GoogleDocsView = {
  setMimeTypes: (mimeTypes: string) => GoogleDocsView;
  setMode: (mode: string) => GoogleDocsView;
};

type GooglePickerBuilder = {
  addView: (view: string | GoogleDocsView) => GooglePickerBuilder;
  setAppId: (appId: string) => GooglePickerBuilder;
  setCallback: (callback: (response: GooglePickerResponse) => void) => GooglePickerBuilder;
  setDeveloperKey: (key: string) => GooglePickerBuilder;
  setLocale: (locale: string) => GooglePickerBuilder;
  setMaxItems: (count: number) => GooglePickerBuilder;
  setOAuthToken: (token: string) => GooglePickerBuilder;
  setTitle: (title: string) => GooglePickerBuilder;
  build: () => GooglePicker;
};

export type GoogleDriveConfig = {
  clientId: string;
  apiKey: string;
  appId: string;
};

declare global {
  interface Window {
    gapi?: { load: (name: string, callback: () => void) => void };
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: GoogleTokenResponse) => void;
            error_callback: (error: { type: string }) => void;
          }) => { requestAccessToken: (config?: { prompt?: string }) => void };
        };
      };
      picker?: {
        Action: { CANCEL: string; PICKED: string };
        DocsView: new (viewId: string) => GoogleDocsView;
        DocsViewMode: { LIST: string };
        ViewId: { DOCS: string };
        PickerBuilder: new () => GooglePickerBuilder;
      };
    };
  }
}

const driveFileScope = "https://www.googleapis.com/auth/drive.file openid email";
const selectableMimeTypes = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/epub+zip",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.google-apps.document",
  "application/vnd.google-apps.presentation",
];
const supportedExtensions = new Set(["pdf", "doc", "docx", "ppt", "pptx", "epub", "png", "jpg", "jpeg", "webp"]);
const googleWorkspaceExports: Record<string, { extension: string; mimeType: string }> = {
  "application/vnd.google-apps.document": {
    extension: "docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  "application/vnd.google-apps.presentation": {
    extension: "pptx",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  },
};
const scriptPromises = new Map<string, Promise<void>>();
const configStorageKey = "archiprof:google-drive-config";
let cachedAccessToken: { value: string; expiresAt: number } | null = null;

export function getGoogleDriveConfig(): GoogleDriveConfig {
  try {
    const savedConfig = window.localStorage.getItem(configStorageKey);
    if (savedConfig) {
      const parsed = JSON.parse(savedConfig) as Partial<GoogleDriveConfig>;
      return {
        clientId: parsed.clientId?.trim() || import.meta.env.VITE_GOOGLE_DRIVE_CLIENT_ID || "",
        apiKey: parsed.apiKey?.trim() || import.meta.env.VITE_GOOGLE_DRIVE_API_KEY || "",
        appId: parsed.appId?.trim() || import.meta.env.VITE_GOOGLE_DRIVE_APP_ID || "",
      };
    }
  } catch {
    // Continue with the optional deployment defaults when local storage is unavailable.
  }
  return {
    clientId: import.meta.env.VITE_GOOGLE_DRIVE_CLIENT_ID || "",
    apiKey: import.meta.env.VITE_GOOGLE_DRIVE_API_KEY || "",
    appId: import.meta.env.VITE_GOOGLE_DRIVE_APP_ID || "",
  };
}

export function saveGoogleDriveConfig(config: GoogleDriveConfig) {
  window.localStorage.setItem(configStorageKey, JSON.stringify({
    clientId: config.clientId.trim(),
    apiKey: config.apiKey.trim(),
    appId: config.appId.trim(),
  }));
}

export function isGoogleDriveConfigured() {
  const config = getGoogleDriveConfig();
  return !!(config.clientId && config.apiKey && config.appId);
}

function loadGoogleScript(id: string, src: string): Promise<void> {
  const existingPromise = scriptPromises.get(id);
  if (existingPromise) return existingPromise;

  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.id = id;
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Le service Google Drive n’a pas pu être chargé."));
    document.head.append(script);
  });
  scriptPromises.set(id, promise);
  void promise.catch(() => scriptPromises.delete(id));
  return promise;
}

export async function prepareGoogleDrivePicker() {
  const config = getGoogleDriveConfig();
  if (!config.clientId || !config.apiKey || !config.appId) return;
  if (!window.gapi) await loadGoogleScript("google-api-client", "https://apis.google.com/js/api.js");
  if (!window.google?.accounts?.oauth2) await loadGoogleScript("google-identity-services", "https://accounts.google.com/gsi/client");
  if (!window.gapi || !window.google?.accounts?.oauth2) throw new Error("Les composants OAuth de Google Drive sont indisponibles.");
  if (!window.google.picker) {
    await new Promise<void>((resolve) => window.gapi!.load("picker", resolve));
  }
  if (!window.google.picker) throw new Error("Le sélecteur Google Drive n’a pas pu être initialisé.");
}

function requestDriveAccessToken(prompt = ""): Promise<string> {
  const { clientId } = getGoogleDriveConfig();
  if (!clientId || !window.google?.accounts?.oauth2) {
    return Promise.reject(new Error("Google Drive n’est pas configuré pour cette application."));
  }
  if (!prompt && cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 30_000) {
    return Promise.resolve(cachedAccessToken.value);
  }

  return new Promise((resolve, reject) => {
    const client = window.google!.accounts!.oauth2!.initTokenClient({
      client_id: clientId,
      scope: driveFileScope,
      callback: (response) => {
        if (!response.access_token) {
          reject(new Error(response.error_description || "L’accès à Google Drive n’a pas été autorisé."));
          return;
        }
        cachedAccessToken = {
          value: response.access_token,
          expiresAt: Date.now() + Math.max(0, response.expires_in ?? 0) * 1000,
        };
        resolve(response.access_token);
      },
      error_callback: () => reject(new Error("La fenêtre d’autorisation Google a été fermée.")),
    });
    client.requestAccessToken({ prompt });
  });
}

export async function connectGoogleDrive(): Promise<string> {
  const accessToken = await requestDriveAccessToken("select_account");
  const response = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) throw new Error("Le compte Google n’a pas pu être identifié.");
  const profile = await response.json() as { email?: string };
  if (!profile.email) throw new Error("Google n’a pas transmis l’adresse du compte autorisé.");
  return profile.email;
}

export async function disconnectGoogleDrive() {
  const accessToken = cachedAccessToken?.value;
  cachedAccessToken = null;
  if (!accessToken) return;
  await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: accessToken }),
  }).catch(() => undefined);
}

async function downloadDriveFile(document: GooglePickerDocument, accessToken: string): Promise<File> {
  if (!document.id || !document.name || !document.mimeType) {
    throw new Error("Google Drive a renvoyé un fichier incomplet.");
  }
  const workspaceExport = googleWorkspaceExports[document.mimeType];
  const extension = workspaceExport?.extension ?? document.name.split(".").pop()?.toLowerCase() ?? "";
  if (!supportedExtensions.has(extension)) {
    throw new Error(`Le format de « ${document.name} » n’est pas pris en charge.`);
  }
  const baseName = workspaceExport ? document.name : document.name.replace(/\.[^.]+$/, "");
  const fileName = `${baseName}.${extension}`.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
  const endpoint = workspaceExport
    ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(document.id)}/export?mimeType=${encodeURIComponent(workspaceExport.mimeType)}`
    : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(document.id)}?alt=media`;
  const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new Error(`Téléchargement impossible pour « ${document.name} » (${response.status}).`);
  const blob = await response.blob();
  if (blob.size <= 0 || blob.size > 50 * 1024 * 1024) {
    throw new Error(`« ${document.name} » est vide ou dépasse la limite de 50 Mo.`);
  }
  return new File([blob], fileName, { type: workspaceExport?.mimeType ?? blob.type });
}

export async function selectGoogleDriveFiles(): Promise<File[]> {
  if (!isGoogleDriveConfigured()) {
    throw new Error("Renseigne les paramètres de l’intégration Google Drive dans Compte Google.");
  }
  if (!window.google?.accounts?.oauth2 || !window.google.picker) {
    throw new Error("Le sélecteur Google Drive n’est pas prêt. Recharge la page et réessaie.");
  }
  const accessTokenRequest = requestDriveAccessToken();
  const accessToken = await accessTokenRequest;
  const pickerApi = window.google?.picker;
  if (!pickerApi) throw new Error("Le sélecteur Google Drive n’est pas prêt.");
  const config = getGoogleDriveConfig();

  return new Promise((resolve, reject) => {
    const picker = new pickerApi.PickerBuilder()
      .addView(new pickerApi.DocsView(pickerApi.ViewId.DOCS)
        .setMimeTypes(selectableMimeTypes.join(","))
        .setMode(pickerApi.DocsViewMode.LIST))
      .setOAuthToken(accessToken)
      .setDeveloperKey(config.apiKey)
      .setAppId(config.appId)
      .setLocale("fr")
      .setTitle("Importer depuis Google Drive")
      .setMaxItems(20)
      .setCallback((result) => {
        if (result.action === pickerApi.Action.CANCEL) {
          resolve([]);
          return;
        }
        if (result.action !== pickerApi.Action.PICKED) return;
        void Promise.all((result.docs ?? []).map((document) => downloadDriveFile(document, accessToken)))
          .then(resolve)
          .catch(reject);
      })
      .build();
    picker.setVisible(true);
  });
}