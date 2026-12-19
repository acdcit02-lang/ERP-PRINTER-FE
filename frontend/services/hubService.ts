import { apiRequest, jsonPost } from './apiClient';
import type {
  HostInfo,
  PeerConfig,
  PrinterInfo,
  PrintOrder,
  PrintSettings,
  QueueJob,
  ScanResult,
  SharedPrinterHost,
} from '@/lib/types';

export type AllHostsResponse = {
  hosts?: HostInfo[];
  printers?: PrinterInfo[];
};

export type PeersResponse = {
  peers?: PeerConfig[];
};

export type SharedPrinterHostsResponse = {
  sharedPrinterHosts?: SharedPrinterHost[];
};

export type OrdersResponse = {
  orders?: PrintOrder[];
};

export type ScanResponse = {
  discovered?: ScanResult[];
};

export type JobsResponse = {
  jobs?: QueueJob[];
};

export type AddPeerPayload = {
  address: string;
  name: string;
  pin: string;
};

export type UpdatePeerPayload = {
  id: string;
  enabled: boolean;
};

export type AddSharedPrinterHostPayload = {
  host: string;
  name: string;
};

export type UpdateSharedPrinterHostPayload = {
  id: string;
  enabled: boolean;
};

export type PrintDocumentPayload = {
  host: string;
  printer: string;
  filename: string;
  buffer: ArrayBuffer;
  settings: PrintSettings;
};

export function getAll(): Promise<AllHostsResponse> {
  return apiRequest<AllHostsResponse>('/api/all');
}

export function getAllOrders(): Promise<OrdersResponse> {
  return apiRequest<OrdersResponse>('/api/all_orders');
}

export function scanNetwork(): Promise<ScanResponse> {
  return apiRequest<ScanResponse>('/api/scan');
}

export function getPeers(): Promise<PeersResponse> {
  return apiRequest<PeersResponse>('/api/peers');
}

export function addPeer(payload: AddPeerPayload): Promise<unknown> {
  return apiRequest('/api/peers/add', jsonPost(payload));
}

export function removePeer(id: string): Promise<unknown> {
  return apiRequest(`/api/peers/remove?id=${encodeURIComponent(id)}`, {
    method: 'POST',
  });
}

export function updatePeer(payload: UpdatePeerPayload): Promise<unknown> {
  return apiRequest('/api/peers/update', jsonPost(payload));
}

export function getSharedPrinterHosts(): Promise<SharedPrinterHostsResponse> {
  return apiRequest<SharedPrinterHostsResponse>('/api/shared-printer-hosts');
}

export function addSharedPrinterHost(payload: AddSharedPrinterHostPayload): Promise<unknown> {
  return apiRequest('/api/shared-printer-hosts/add', jsonPost(payload));
}

export function updateSharedPrinterHost(
  payload: UpdateSharedPrinterHostPayload
): Promise<unknown> {
  return apiRequest('/api/shared-printer-hosts/update', jsonPost(payload));
}

export function removeSharedPrinterHost(id: string): Promise<unknown> {
  return apiRequest(`/api/shared-printer-hosts/remove?id=${encodeURIComponent(id)}`, {
    method: 'POST',
  });
}

export function getJobs(host: string, printer: string): Promise<JobsResponse> {
  const qs = new URLSearchParams({ host, printer });
  return apiRequest<JobsResponse>(`/api/jobs?${qs}`);
}

export function cancelJob(
  host: string,
  printer: string,
  id: string | number
): Promise<unknown> {
  const qs = new URLSearchParams({
    host,
    printer,
    id: String(id),
  });
  return apiRequest(`/api/cancel?${qs}`, { method: 'POST' });
}

export function printDocument(payload: PrintDocumentPayload): Promise<unknown> {
  const qs = new URLSearchParams({
    host: payload.host,
    printer: payload.printer,
    ...payload.settings,
  });
  return apiRequest(`/api/print?${qs}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Filename': payload.filename,
    },
    body: payload.buffer,
  });
}