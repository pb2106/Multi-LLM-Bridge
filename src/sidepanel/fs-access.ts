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
  selected: boolean;
  name: string | null;
  hasPermission: boolean;
}

export async function getProjectFolderStatus(): Promise<ProjectFolderStatus> {
  const handle = await loadSavedHandle();
  if (!handle) {
    return { selected: false, name: null, hasPermission: false };
  }
  try {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    return {
      selected: true,
      name: handle.name,
      hasPermission: perm === 'granted',
    };
  } catch {
    return { selected: true, name: handle.name, hasPermission: false };
  }
}

export async function pickProjectFolder(): Promise<ProjectFolderStatus> {
  if (!window.showDirectoryPicker) {
    throw new Error('File System Access API is not supported in this browser context.');
  }
  const handle = await window.showDirectoryPicker({
    id: 'multi-llm-bridge-project',
    mode: 'readwrite',
  });
  await saveHandle(handle);
  return { selected: true, name: handle.name, hasPermission: true };
}

export async function regrantProjectFolderPermission(): Promise<ProjectFolderStatus> {
  const handle = await loadSavedHandle();
  if (!handle) {
    return pickProjectFolder();
  }
  const perm = await handle.requestPermission({ mode: 'readwrite' });
  return {
    selected: true,
    name: handle.name,
    hasPermission: perm === 'granted',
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
      `Folder permission lost for "${handle.name}". Click "Re-grant Folder Access" and try again.`
    );
  }
  return handle;
}

export async function readAgentDirectory(): Promise<AgentDirectorySnapshot> {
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

/**
 * Writes `.agent/<filename>` without overwriting existing task files.
 * Returns the actual filename written (auto-incremented if needed).
 */
export async function writeAgentTaskFile(
  content: string
): Promise<{ filename: string; folderName: string }> {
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
