export type HostInfo = {
  id: string;
  name: string;
  address: string;
  url?: string;
  online: boolean;
  mode?: string;
  error?: string | null;
  info?: Record<string, unknown> | null;
};

export type PeerConfig = {
  id: string;
  name: string;
  address: string;
  enabled: boolean;
};

export type SharedPrinterHost = {
  id: string;
  name: string;
  host: string;
  enabled: boolean;
};

export type PrinterInfo = {
  name: string;
  host: string;
  hostName?: string;
  driver?: string;
  port?: string;
  isDefault?: boolean;
  status?: string | number | null;
};

export type PrintOrder = {
  filename?: string;
  printer?: string;
  host?: string;
  hostId?: string;
  time?: string;
  ts?: number;
  settings?: string;
  message?: string;
  success?: boolean;
  jobId?: string | null;
};

export type QueueJob = {
  id: string | number;
  document?: string;
  status?: string;
};

export type ScanResult = {
  address: string;
  info?: { name?: string };
};

export type PrintSettings = {
  copies: string;
  color: string;
  duplex: string;
  orientation: string;
  paper: string;
  range: string;
  nup: string;
  scale: string;
  zoom: string;
  quality: string;
  collate: string;
};

export type ToastState = {
  message: string;
  type: 'success' | 'error';
};
