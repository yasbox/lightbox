// File System Access API のうち、TypeScript の標準型に無いもの
type FsPermissionMode = 'read' | 'readwrite';

interface FileSystemHandle {
  queryPermission(desc?: { mode?: FsPermissionMode }): Promise<PermissionState>;
  requestPermission(desc?: { mode?: FsPermissionMode }): Promise<PermissionState>;
}

interface Window {
  showDirectoryPicker?(opts?: { id?: string; mode?: FsPermissionMode; startIn?: string }): Promise<FileSystemDirectoryHandle>;
  showOpenFilePicker?(opts?: {
    id?: string;
    multiple?: boolean;
    types?: { description?: string; accept: Record<string, string[]> }[];
  }): Promise<FileSystemFileHandle[]>;
}

interface DataTransferItem {
  getAsFileSystemHandle?(): Promise<FileSystemHandle | null>;
}
