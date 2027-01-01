import {
  AgentFileMeta,
  formatTaskFilename,
  parseTaskNumber,
} from '../core/index.js';

interface DirectoryHandleWithPermissions extends FileSystemDirectoryHandle {
  queryPermission(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  values(): AsyncIterableIterator<FileSystemHandle>;
}

declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      id?: string;
      mode?: 'read' | 'readwrite';
    }) => Promise<DirectoryHandleWithPermissions>;
  }
}

const DB_NAME = 'multi_llm_bridge_fs';
const STORE_NAME = 'handles';
const FOLDER_KEY = 'project_folder';

// Fallback in-memory snapshot when File System Access API is unavailable
let fallbackSnapshot: AgentDirectorySnapshot | null = null;
let fallbackFolderName: string | null = null;

export function isFileSystemAccessSupported(): boolean {
  return typeof window.showDirectoryPicker === 'function';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadSavedHandle(): Promise<DirectoryHandleWithPermissions | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(FOLDER_KEY);
      req.onsuccess = () =>
        resolve((req.result as DirectoryHandleWithPermissions) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function saveHandle(handle: DirectoryHandleWithPermissions): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const req = tx.objectStore(STORE_NAME).put(handle, FOLDER_KEY);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export interface ProjectFolderStatus {
  supported: boolean;
  selected: boolean;
  name: string | null;
  hasPermission: boolean;
}

export async function getProjectFolderStatus(): Promise<ProjectFolderStatus> {
  const supported = isFileSystemAccessSupported();
  if (!supported) {
    return {
      supported: false,
      selected: Boolean(fallbackFolderName),
      name: fallbackFolderName,
      hasPermission: Boolean(fallbackFolderName),
    };
  }

  const handle = await loadSavedHandle();
  if (!handle) {
    return { supported: true, selected: false, name: null, hasPermission: false };
  }
  try {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    return {
      supported: true,
      selected: true,
      name: handle.name,
      hasPermission: perm === 'granted',
    };
  } catch {
    return { supported: true, selected: true, name: handle.name, hasPermission: false };
  }
}

export async function pickProjectFolder(): Promise<ProjectFolderStatus> {
  if (!window.showDirectoryPicker) {
    throw new Error(
      'Direct File System Access API is unavailable in this browser. Use "Load .agent Folder" (upload) + Download fallback.'
    );
  }
  const handle = await window.showDirectoryPicker({
    id: 'multi-llm-bridge-project',
    mode: 'readwrite',
  });
  await saveHandle(handle);
  return { supported: true, selected: true, name: handle.name, hasPermission: true };
}

export async function regrantProjectFolderPermission(): Promise<ProjectFolderStatus> {
  const handle = await loadSavedHandle();
  if (!handle) {
    return pickProjectFolder();
  }
  const perm = await handle.requestPermission({ mode: 'readwrite' });
  return {
    supported: true,
    selected: true,
    name: handle.name,
    hasPermission: perm === 'granted',
  };
}

/**
 * Fallback loader when File System Access API is unavailable:
 * reads files selected via `<input type="file" webkitdirectory>` or multi-file input.
 */
export async function loadFallbackAgentFiles(
  fileList: FileList
): Promise<ProjectFolderStatus> {
  let highestNum = 0;
  let latestTask: AgentFileMeta | null = null;
  let report: AgentFileMeta | null = null;
  let rootName = 'selected files';

  for (const file of Array.from(fileList)) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const parts = rel.split('/');
    if (parts.length > 1 && parts[0]) {
      rootName = parts[0];
    }

    // Only inspect files directly in `.agent/` (or top-level if user picked `.agent` directly)
    const inAgent =
      rel.includes('/.agent/') ||
      rel.startsWith('.agent/') ||
      parts.length <= 2;
    if (!inAgent) continue;

    const basename = parts[parts.length - 1] ?? file.name;
    if (basename.toLowerCase() === 'report.md') {
      report = {
        filename: 'report.md',
        content: await file.text(),
        lastModified: file.lastModified,
      };
      continue;
    }

    const num = parseTaskNumber(basename);
    if (num !== null && num > highestNum) {
      highestNum = num;
      latestTask = {
        filename: basename,
        content: await file.text(),
        lastModified: file.lastModified,
      };
    }
  }

  fallbackFolderName = rootName;
  fallbackSnapshot = {
    latestTask,
    report,
    nextTaskFilename: formatTaskFilename(highestNum + 1),
  };

  return {
    supported: false,
    selected: true,
    name: rootName,
    hasPermission: true,
  };
}

export interface AgentDirectorySnapshot {
  latestTask: AgentFileMeta | null;
  report: AgentFileMeta | null;
  nextTaskFilename: string;
}

async function requireGrantedHandle(): Promise<DirectoryHandleWithPermissions> {
  const handle = await loadSavedHandle();
  if (!handle) {
    throw new Error('No project folder selected. Click "Pick Folder" first.');
  }
  const perm = await handle.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted') {
    throw new Error(
      `Folder permission lost for "${handle.name}". Click "Re-grant Access" and try again.`
    );
  }
  return handle;
}

export async function readAgentDirectory(): Promise<AgentDirectorySnapshot> {
  if (!isFileSystemAccessSupported()) {
    return (
      fallbackSnapshot ?? {
        latestTask: null,
        report: null,
        nextTaskFilename: formatTaskFilename(1),
      }
    );
  }

  const rootHandle = await requireGrantedHandle();

  let agentDir: DirectoryHandleWithPermissions | null = null;
  try {
    agentDir = (await rootHandle.getDirectoryHandle('.agent', {
      create: false,
    })) as DirectoryHandleWithPermissions;
  } catch {
    return {
      latestTask: null,
      report: null,
      nextTaskFilename: formatTaskFilename(1),
    };
  }

  let highestNum = 0;
  let latestTaskHandle: FileSystemFileHandle | null = null;
  let latestTaskName = '';
  let reportHandle: FileSystemFileHandle | null = null;

  for await (const entry of agentDir.values()) {
    if (entry.kind !== 'file') continue;
    if (entry.name.toLowerCase() === 'report.md') {
      reportHandle = entry as FileSystemFileHandle;
      continue;
    }
    const num = parseTaskNumber(entry.name);
    if (num !== null && num > highestNum) {
      highestNum = num;
      latestTaskHandle = entry as FileSystemFileHandle;
      latestTaskName = entry.name;
    }
  }

  let latestTask: AgentFileMeta | null = null;
  if (latestTaskHandle) {
    const file = await latestTaskHandle.getFile();
    latestTask = {
      filename: latestTaskName,
      content: await file.text(),
      lastModified: file.lastModified,
    };
  }

  let report: AgentFileMeta | null = null;
  if (reportHandle) {
    const file = await reportHandle.getFile();
    report = {
      filename: 'report.md',
      content: await file.text(),
      lastModified: file.lastModified,
    };
  }

  return {
    latestTask,
    report,
    nextTaskFilename: formatTaskFilename(highestNum + 1),
  };
}

function triggerDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Writes `.agent/task-NNN.md` via File System Access API when supported,
 * or triggers a clean Markdown download fallback when unavailable.
 */
export async function writeAgentTaskFile(
  content: string
): Promise<{ filename: string; folderName: string; downloaded?: boolean }> {
  if (!isFileSystemAccessSupported()) {
    const filename = fallbackSnapshot?.nextTaskFilename ?? formatTaskFilename(1);
    triggerDownload(filename, content);
    // Advance fallback counter in memory
    const curNum = parseTaskNumber(filename) ?? 1;
    fallbackSnapshot = {
      latestTask: { filename, content, lastModified: Date.now() },
      report: fallbackSnapshot?.report ?? null,
      nextTaskFilename: formatTaskFilename(curNum + 1),
    };
    return {
      filename,
      folderName: fallbackFolderName ?? 'Downloads',
      downloaded: true,
    };
  }

  const rootHandle = await requireGrantedHandle();
  const agentDir = (await rootHandle.getDirectoryHandle('.agent', {
    create: true,
  })) as DirectoryHandleWithPermissions;

  // Always compute the next free task number right before writing so old files are never overwritten
  let highestNum = 0;
  for await (const entry of agentDir.values()) {
    if (entry.kind !== 'file') continue;
    const num = parseTaskNumber(entry.name);
    if (num !== null && num > highestNum) {
      highestNum = num;
    }
  }

  const filename = formatTaskFilename(highestNum + 1);
  const fileHandle = await agentDir.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();

  return { filename, folderName: rootHandle.name };
}
