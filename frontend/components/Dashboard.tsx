'use client';

import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  addPeer,
  addSharedPrinterHost,
  cancelJob as cancelPrinterJob,
  getAll,
  getAllOrders,
  getApiBase,
  getJobs,
  getPeers,
  getSharedPrinterHosts,
  printDocument,
  removePeer as removePeerApi,
  removeSharedPrinterHost as removeSharedPrinterHostApi,
  scanNetwork as scanNetworkApi,
  updatePeer,
  updateSharedPrinterHost,
} from '@/services';
import type {
  HostInfo,
  PeerConfig,
  PrinterInfo,
  PrintOrder,
  PrintSettings,
  QueueJob,
  ScanResult,
  SharedPrinterHost,
  ToastState,
} from '@/lib/types';

function isImageFile(file: File | null): boolean {
  if (!file) return false;
  const type = (file.type || '').toLowerCase();
  const name = file.name.toLowerCase();
  return (
    type.startsWith('image/') ||
    /\.(png|jpe?g|jfif|gif|bmp|webp|tif|tiff)$/i.test(name)
  );
}

function isTextFile(file: File | null): boolean {
  if (!file) return false;
  const type = (file.type || '').toLowerCase();
  return (
    type.startsWith('text/') ||
    ['application/json', 'application/xml', 'application/javascript'].includes(type) ||
    /\.(env|txt|md|csv|tsv|log|json|xml|ya?ml|ini|conf|config|toml|properties)$/i.test(file.name)
  );
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getPaperDimensions(paper: string): [number, number] {
  const name = paper.trim().toUpperCase();
  const sizes: Record<string, [number, number]> = {
    A3: [297, 420],
    A4: [210, 297],
    A5: [148, 210],
    B4: [250, 353],
    B5: [176, 250],
    LETTER: [216, 279],
    LEGAL: [216, 356],
    TABLOID: [279, 432],
  };
  if (sizes[name]) return sizes[name];

  const customSize = name.match(/^(\d+(?:\.\d+)?)\s*[X×]\s*(\d+(?:\.\d+)?)(?:\s*MM)?$/);
  if (customSize) return [Number(customSize[1]), Number(customSize[2])];
  return sizes.A4;
}

function getPreviewPageNumbers(range: string, total: number, limit: number): number[] {
  const normalized = range.trim();
  if (!normalized) return Array.from({ length: Math.min(total, limit) }, (_, index) => index + 1);

  const pages = new Set<number>();
  for (const part of normalized.split(',')) {
    const segment = part.trim();
    const span = segment.match(/^(\d+)\s*-\s*(\d+)$/);
    if (span) {
      const start = Math.max(1, Number(span[1]));
      const end = Math.min(total, Number(span[2]));
      for (let page = start; page <= end && pages.size < limit; page += 1) pages.add(page);
      continue;
    }
    const page = Number(segment);
    if (Number.isInteger(page) && page >= 1 && page <= total) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b).slice(0, limit);
}

function toGrayscalePngBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error('Canvas not supported'));
          return;
        }
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const data = imageData.data;
        for (let i = 0; i < data.length; i += 4) {
          const gray = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
          data[i] = gray;
          data[i + 1] = gray;
          data[i + 2] = gray;
        }
        ctx.putImageData(imageData, 0, 0);
        canvas.toBlob((blob) => {
          URL.revokeObjectURL(url);
          if (!blob) {
            reject(new Error('Failed to convert image to black & white'));
            return;
          }
          blob.arrayBuffer().then(resolve).catch(reject);
        }, 'image/png');
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load image for black & white conversion'));
    };
    img.src = url;
  });
}

const defaultSettings: PrintSettings = {
  copies: '1',
  color: 'color',
  duplex: 'one',
  orientation: 'auto',
  paper: '',
  range: '',
  nup: '1',
  scale: 'fit',
  zoom: '100',
  quality: 'normal',
  collate: '0',
};

type PrintProgressState = {
  phase: 'preparing' | 'printing' | 'done' | 'partial' | 'failed';
  filename: string;
  currentPrinter: string;
  total: number;
  completed: number;
  successes: number;
  failures: string[];
};

export default function Dashboard() {
  const [hosts, setHosts] = useState<HostInfo[]>([]);
  const [peerRecords, setPeerRecords] = useState<PeerConfig[]>([]);
  const [sharedPrinterHosts, setSharedPrinterHosts] = useState<SharedPrinterHost[]>([]);
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [orders, setOrders] = useState<PrintOrder[]>([]);
  const [jobs, setJobs] = useState<QueueJob[]>([]);
  const [scanItems, setScanItems] = useState<ScanResult[] | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewImageDimensions, setPreviewImageDimensions] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [pdfPreviewUrls, setPdfPreviewUrls] = useState<string[]>([]);
  const [pdfPreviewLoading, setPdfPreviewLoading] = useState(false);
  const [pdfPreviewError, setPdfPreviewError] = useState('');
  const [textPreviewContent, setTextPreviewContent] = useState('');
  const [textPreviewLoading, setTextPreviewLoading] = useState(false);
  const [textPreviewError, setTextPreviewError] = useState('');
  const pdfPreviewViewportRef = useRef<HTMLDivElement>(null);
  const [printing, setPrinting] = useState(false);
  const [printProgress, setPrintProgress] = useState<PrintProgressState | null>(null);
  const [settings, setSettings] = useState<PrintSettings>(defaultSettings);
  const [peerForm, setPeerForm] = useState({ address: '', name: '', pin: '' });
  const [sharedHostForm, setSharedHostForm] = useState({ host: '', name: '' });
  const refreshSeqRef = useRef(0);
  const refreshInFlightRef = useRef(false);

  const showToast = useCallback((message: string, type: ToastState['type'] = 'success') => {
    setToast({ message, type });
    window.setTimeout(() => setToast(null), 3500);
  }, []);

  function clearDocumentSelection() {
    if (fileInputRef.current) fileInputRef.current.value = '';
    setFile(null);
  }

  const previewNup = Math.max(1, Math.min(16, Number.parseInt(settings.nup, 10) || 1));

  const refreshAll = useCallback(async (options?: { force?: boolean }) => {
    if (refreshInFlightRef.current && !options?.force) return;
    const seq = ++refreshSeqRef.current;
    refreshInFlightRef.current = true;
    try {
      const [data, peerData, sharedHostData] = await Promise.all([
        getAll(),
        getPeers(),
        getSharedPrinterHosts(),
      ]);
      if (seq !== refreshSeqRef.current) return;
      const nextHosts = data.hosts || [];
      const nextPrinters = data.printers || [];
      setHosts(nextHosts);
      setPeerRecords(peerData.peers || []);
      setSharedPrinterHosts(sharedHostData.sharedPrinterHosts || []);
      setPrinters(nextPrinters);
      const valid = new Set(nextPrinters.map((p) => `${p.host}::${p.name}`));
      setSelected((prev) => {
        const next = new Set<string>();
        for (const key of prev) if (valid.has(key)) next.add(key);
        return next;
      });
    } finally {
      if (seq === refreshSeqRef.current) refreshInFlightRef.current = false;
    }
  }, []);

  const refreshOrders = useCallback(async () => {
    const data = await getAllOrders();
    const list = [...(data.orders || [])].sort((a, b) => {
      const tb = Number(b.ts) || 0;
      const ta = Number(a.ts) || 0;
      if (tb !== ta) return tb - ta;
      return String(b.time || '').localeCompare(String(a.time || ''));
    });
    setOrders(list.slice(0, 40));
  }, []);

  useEffect(() => {
    (async () => {
      try {
        await refreshAll({ force: true });
        await refreshOrders();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to load', 'error');
      }
    })();
  }, [refreshAll, refreshOrders, showToast]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      refreshAll().catch(() => {});
      refreshOrders().catch(() => {});
    }, 5000);
    return () => window.clearInterval(timer);
  }, [refreshAll, refreshOrders]);

  useEffect(() => {
    setPreviewImageDimensions(null);
    if (!file) {
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return url;
    });
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    let cancelled = false;

    if (!file) {
      setPdfPreviewUrls([]);
      setPdfPreviewLoading(false);
      setPdfPreviewError('');
      return;
    }
    if (!(
      (file.type || '').toLowerCase() === 'application/pdf' ||
      file.name.toLowerCase().endsWith('.pdf')
    )) {
      setPdfPreviewUrls([]);
      setPdfPreviewLoading(false);
      setPdfPreviewError('');
      return;
    }

    setPdfPreviewLoading(true);
    setPdfPreviewError('');
    setPdfPreviewUrls([]);

    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        const data = new Uint8Array(await file.arrayBuffer());
        const task = pdfjs.getDocument({ data });
        const pdf = await task.promise;
        const pageNumbers = getPreviewPageNumbers(settings.range, pdf.numPages, pdf.numPages);
        const urls: string[] = [];

        for (const pageNumber of pageNumbers) {
          if (cancelled) return;
          const page = await pdf.getPage(pageNumber);
          const viewport = page.getViewport({ scale: 1.25 });
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          if (!context) throw new Error('Canvas not supported');
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await page.render({ canvasContext: context, viewport }).promise;
          urls.push(canvas.toDataURL('image/png'));
        }

        if (!cancelled) setPdfPreviewUrls(urls);
      } catch (error) {
        if (!cancelled) {
          setPdfPreviewError(error instanceof Error ? error.message : 'Unable to preview PDF');
        }
      } finally {
        if (!cancelled) setPdfPreviewLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [file, previewNup, settings.orientation, settings.range]);

  useEffect(() => {
    let cancelled = false;
    setTextPreviewContent('');
    setTextPreviewError('');

    if (!file || !isTextFile(file)) {
      setTextPreviewLoading(false);
      return;
    }

    if (file.size > 1024 * 1024) {
      setTextPreviewLoading(false);
      setTextPreviewError('Text preview is limited to files up to 1 MB.');
      return;
    }

    setTextPreviewLoading(true);
    void file.text()
      .then((content) => {
        if (!cancelled) setTextPreviewContent(content);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setTextPreviewError(
            error instanceof Error ? error.message : 'Unable to read this text file.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setTextPreviewLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [file]);

  useEffect(() => {
    if (pdfPreviewViewportRef.current) {
      pdfPreviewViewportRef.current.scrollTop = 0;
    }
  }, [pdfPreviewUrls]);

  const singleSelection = useMemo(() => {
    if (selected.size !== 1) return null;
    const key = [...selected][0];
    const [host, ...rest] = key.split('::');
    return { host, printer: rest.join('::') };
  }, [selected]);

  const selectionHint =
    selected.size === 0
      ? 'Select one or more printers above'
      : `${selected.size} printer(s) selected`;
  const previewColumns = Math.ceil(Math.sqrt(previewNup));
  const previewRows = Math.ceil(previewNup / previewColumns);
  const paperDimensions = getPaperDimensions(settings.paper || 'A4');
  const previewLandscape =
    settings.orientation === 'landscape' ||
    (settings.orientation === 'auto' &&
      (previewImageDimensions
        ? previewImageDimensions.width > previewImageDimensions.height
        : paperDimensions[0] > paperDimensions[1]));
  const previewPageWidth = previewLandscape
    ? Math.max(...paperDimensions)
    : Math.min(...paperDimensions);
  const previewPageHeight = previewLandscape
    ? Math.min(...paperDimensions)
    : Math.max(...paperDimensions);
  const previewZoom = Math.max(10, Math.min(400, Number.parseInt(settings.zoom, 10) || 100));

  async function onAddPeer(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await addPeer(peerForm);
      setPeerForm({ address: '', name: '', pin: '' });
      showToast('PC registered');
      await refreshAll({ force: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Add failed', 'error');
    }
  }

  async function removePeer(id: string) {
    try {
      await removePeerApi(id);
      showToast('PC removed');
      await refreshAll({ force: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Remove failed', 'error');
    }
  }

  async function setPeerEnabled(peer: PeerConfig, enabled: boolean) {
    setPeerRecords((prev) =>
      prev.map((item) => (item.id === peer.id ? { ...item, enabled } : item))
    );
    if (!enabled) {
      setHosts((prev) => prev.filter((item) => item.id !== peer.id));
      setPrinters((prev) => prev.filter((item) => item.host !== peer.id));
      setSelected((prev) => {
        const next = new Set<string>();
        for (const key of prev) {
          if (!key.startsWith(`${peer.id}::`)) next.add(key);
        }
        return next;
      });
    }
    try {
      await updatePeer({ id: peer.id, enabled });
      showToast(enabled ? 'Agent enabled' : 'Agent disabled');
      await refreshAll({ force: true });
    } catch (err) {
      setPeerRecords((prev) =>
        prev.map((item) => (item.id === peer.id ? { ...item, enabled: peer.enabled } : item))
      );
      showToast(err instanceof Error ? err.message : 'Agent update failed', 'error');
      await refreshAll({ force: true }).catch(() => {});
    }
  }

  async function onAddSharedPrinterHost(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await addSharedPrinterHost(sharedHostForm);
      setSharedHostForm({ host: '', name: '' });
      showToast('Shared printer PC added');
      await refreshAll({ force: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Add failed', 'error');
    }
  }

  async function setSharedPrinterHostEnabled(host: SharedPrinterHost, enabled: boolean) {
    setSharedPrinterHosts((prev) =>
      prev.map((item) => (item.id === host.id ? { ...item, enabled } : item))
    );
    try {
      await updateSharedPrinterHost({ id: host.id, enabled });
      showToast(enabled ? 'Shared printer PC enabled' : 'Shared printer PC disabled');
      await refreshAll({ force: true });
    } catch (err) {
      setSharedPrinterHosts((prev) =>
        prev.map((item) => (item.id === host.id ? { ...item, enabled: host.enabled } : item))
      );
      showToast(err instanceof Error ? err.message : 'Update failed', 'error');
      await refreshAll({ force: true }).catch(() => {});
    }
  }

  async function removeSharedPrinterHost(id: string) {
    try {
      await removeSharedPrinterHostApi(id);
      showToast('Shared printer PC removed');
      await refreshAll({ force: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Remove failed', 'error');
    }
  }

  async function scanNetwork() {
    setScanItems([]);
    try {
      const data = await scanNetworkApi();
      setScanItems(data.discovered || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Scan failed', 'error');
      setScanItems(null);
    }
  }

  async function addFromScan(address: string, name: string) {
    try {
      await addPeer({ address, name, pin: '' });
      showToast('Agent added');
      await refreshAll({ force: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Add failed', 'error');
    }
  }

  async function loadQueue() {
    if (!singleSelection) {
      setJobs([]);
      showToast('Select exactly one printer to view its queue', 'error');
      return;
    }
    try {
      const data = await getJobs(singleSelection.host, singleSelection.printer);
      setJobs(data.jobs || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Queue failed', 'error');
    }
  }

  async function cancelJob(id: string | number) {
    if (!singleSelection) return;
    try {
      await cancelPrinterJob(singleSelection.host, singleSelection.printer, id);
      showToast('Cancel requested');
      await loadQueue();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cancel failed', 'error');
    }
  }

  function togglePrinter(key: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function printSelected() {
    if (!file) {
      showToast('Choose a document first', 'error');
      return;
    }
    if (!selected.size) {
      showToast('Select at least one printer', 'error');
      return;
    }

    const targets = [...selected];
    setPrintProgress({
      phase: 'preparing',
      filename: file.name,
      currentPrinter: '',
      total: targets.length,
      completed: 0,
      successes: 0,
      failures: [],
    });
    setPrinting(true);

    try {
      let filename = file.name;
      let buffer: ArrayBuffer;
      if (settings.color === 'mono' && isImageFile(file)) {
        buffer = await toGrayscalePngBuffer(file);
        filename = file.name.replace(/\.[^.]+$/, '') + '-bw.png';
      } else {
        buffer = await file.arrayBuffer();
      }

      let successes = 0;
      const failures: string[] = [];
      for (let index = 0; index < targets.length; index += 1) {
        const key = targets[index];
        const [host, ...rest] = key.split('::');
        const printer = rest.join('::');
        setPrintProgress({
          phase: 'printing',
          filename: file.name,
          currentPrinter: printer,
          total: targets.length,
          completed: index,
          successes,
          failures: [...failures],
        });

        try {
          await printDocument({
            host,
            printer,
            filename,
            buffer,
            settings,
          });
          successes += 1;
        } catch (err) {
          failures.push(
            `${printer}: ${err instanceof Error ? err.message : 'failed'}`
          );
        }
        setPrintProgress({
          phase: 'printing',
          filename: file.name,
          currentPrinter: printer,
          total: targets.length,
          completed: index + 1,
          successes,
          failures: [...failures],
        });
      }

      const phase = failures.length ? (successes ? 'partial' : 'failed') : 'done';
      setPrintProgress({
        phase,
        filename: file.name,
        currentPrinter: '',
        total: targets.length,
        completed: targets.length,
        successes,
        failures,
      });
      if (failures.length) showToast(failures[0].slice(0, 180), 'error');
      else showToast(`Printed on ${successes} printer(s)`);

      try {
        await refreshOrders();
      } catch (err) {
        showToast(
          err instanceof Error ? `Print sent; history refresh failed: ${err.message}` : 'Print sent; history refresh failed',
          'error'
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Print preparation failed';
      setPrintProgress((current) => ({
        phase: 'failed',
        filename: current?.filename || file.name,
        currentPrinter: current?.currentPrinter || '',
        total: current?.total || targets.length,
        completed: current?.completed || 0,
        successes: current?.successes || 0,
        failures: [...(current?.failures || []), message],
      }));
      showToast(message, 'error');
    } finally {
      setPrinting(false);
    }
  }

  const isPdf =
    !!file &&
    ((file.type || '').toLowerCase() === 'application/pdf' ||
      file.name.toLowerCase().endsWith('.pdf'));
  const isImage = isImageFile(file);
  const isText = isTextFile(file);

  return (
    <>
      <header>
        <div>
          <h1>Print Hub</h1>
          <p>Office LAN network printer dashboard · API {getApiBase()}</p>
        </div>
        <div className="toolbar">
          <button
            type="button"
            className="secondary"
            onClick={async () => {
              try {
                await refreshAll({ force: true });
                showToast('Printers refreshed');
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'Refresh failed', 'error');
              }
            }}
          >
            Refresh printers
          </button>
          <button type="button" className="secondary" onClick={scanNetwork}>
            Scan network
          </button>
          <button
            type="button"
            className="secondary"
            onClick={async () => {
              try {
                await refreshOrders();
                showToast('History refreshed');
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'Refresh failed', 'error');
              }
            }}
          >
            Refresh history
          </button>
        </div>
      </header>

      <main>
        <section>
          <h2>Add office PC / printer agent</h2>
          <form onSubmit={onAddPeer}>
            <div className="form-row">
              <label>
                Agent address
                <input
                  value={peerForm.address}
                  onChange={(e) => setPeerForm((form) => ({ ...form, address: e.target.value }))}
                  placeholder="Agent-PC-IP:4001"
                  required
                />
              </label>
              <label>
                Display name
                <input
                  value={peerForm.name}
                  onChange={(e) => setPeerForm((form) => ({ ...form, name: e.target.value }))}
                  placeholder="Office-PC-1"
                />
              </label>
              <label>
                Agent PIN
                <input
                  type="password"
                  value={peerForm.pin}
                  onChange={(e) => setPeerForm((form) => ({ ...form, pin: e.target.value }))}
                  placeholder="optional"
                />
              </label>
            </div>
            <div className="actions">
              <button type="submit">Add PC</button>
              <span className="muted">Registers an Agent running on the office LAN</span>
            </div>
          </form>
        </section>

        <div className="grid-2">
          <section>
            <h2>Registered office PCs</h2>
            <ul className="host-list">
              {!peerRecords.length && <li className="empty">No registered PCs</li>}
              {peerRecords.map((peer) => {
                const host = hosts.find((item) => item.id === peer.id);
                return (
                  <li key={peer.id} className="host-item">
                    <div>
                      <div>
                        <strong>{peer.name}</strong>
                      </div>
                      <div className="host-meta">
                        {peer.address} ·{' '}
                        {!peer.enabled ? (
                          'Disabled'
                        ) : host?.online ? (
                          <>
                            <span className="status-dot online" />
                            Online
                          </>
                        ) : (
                          <>
                            <span className="status-dot offline" />
                            Offline
                          </>
                        )}
                      </div>
                      {peer.enabled && host?.error ? (
                        <div className="host-meta">{host.error}</div>
                      ) : null}
                      <label className="host-meta">
                        <input
                          type="checkbox"
                          checked={peer.enabled}
                          onChange={(event) => setPeerEnabled(peer, event.target.checked)}
                        />
                        Enabled
                      </label>
                    </div>
                    <button type="button" className="danger" onClick={() => removePeer(peer.id)}>
                      Remove
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
          <section>
            <h2>Network scan results</h2>
            <ul className="scan-list">
              {scanItems === null && (
                <li className="empty">Click “Scan network” to discover Agents</li>
              )}
              {scanItems && !scanItems.length && (
                <li className="empty">No new Agents found</li>
              )}
              {scanItems?.map((d) => {
                const name = d.info?.name || d.address;
                return (
                  <li key={d.address} className="scan-item">
                    <div>
                      <strong>{name}</strong>
                      <div className="printer-meta">{d.address}</div>
                    </div>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => addFromScan(d.address, name)}
                    >
                      Add
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        <section>
          <h2>Shared printer PCs</h2>
          <form onSubmit={onAddSharedPrinterHost}>
            <div className="form-row">
              <label>
                Printer PC hostname / IP
                <input
                  value={sharedHostForm.host}
                  onChange={(event) =>
                    setSharedHostForm((form) => ({ ...form, host: event.target.value }))
                  }
                  placeholder="192.168.29.123"
                  required
                />
              </label>
              <label>
                Display name
                <input
                  value={sharedHostForm.name}
                  onChange={(event) =>
                    setSharedHostForm((form) => ({ ...form, name: event.target.value }))
                  }
                  placeholder="Printer-PC"
                />
              </label>
            </div>
            <div className="actions">
              <button type="submit">Add shared PC</button>
              <span className="muted">Only enabled PCs are queried by the Agent</span>
            </div>
          </form>
          <ul className="host-list">
            {!sharedPrinterHosts.length && (
              <li className="empty">No shared printer PCs registered</li>
            )}
            {sharedPrinterHosts.map((host) => (
              <li key={host.id} className="host-item">
                <div>
                  <strong>{host.name}</strong>
                  <div className="host-meta">{host.host}</div>
                  <label className="host-meta">
                    <input
                      type="checkbox"
                      checked={host.enabled}
                      onChange={(event) =>
                        setSharedPrinterHostEnabled(host, event.target.checked)
                      }
                    />
                    Enabled
                  </label>
                </div>
                <button
                  type="button"
                  className="danger"
                  onClick={() => removeSharedPrinterHost(host.id)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2>Printers</h2>
          <ul className="printer-list">
            {!printers.length && (
              <li className="empty">No printers available from online Agents</li>
            )}
            {printers.map((p) => {
              const key = `${p.host}::${p.name}`;
              return (
                <li key={key} className="printer-item">
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.has(key)}
                      onChange={(e) => togglePrinter(key, e.target.checked)}
                    />
                    <span>
                      <strong>{p.name}</strong>
                      <div className="printer-meta">
                        {p.hostName || p.host}
                        {p.isDefault ? ' · default' : ''}
                        {p.port ? ` · ${p.port}` : ''}
                        {p.status != null && p.status !== '' ? ` · status ${p.status}` : ''}
                      </div>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </section>

        <section>
          <h2>Print document</h2>
          <div className="print-layout">
            <div className="print-settings">
              <div className="form-row form-row-stacked">
                <label>
                  Document
                  <input
                    ref={fileInputRef}
                    type="file"
                    onChange={(e) => setFile(e.target.files?.[0] || null)}
                  />
                </label>
                <label>
                  Copies
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={settings.copies}
                    onChange={(e) => setSettings((s) => ({ ...s, copies: e.target.value }))}
                  />
                </label>
                <label>
                  Color mode
                  <select
                    value={settings.color}
                    onChange={(e) => setSettings((s) => ({ ...s, color: e.target.value }))}
                  >
                    <option value="color">Color</option>
                    <option value="mono">Black &amp; White</option>
                  </select>
                </label>
                <label>
                  Duplex
                  <select
                    value={settings.duplex}
                    onChange={(e) => setSettings((s) => ({ ...s, duplex: e.target.value }))}
                  >
                    <option value="one">One-sided</option>
                    <option value="long">Long edge</option>
                    <option value="short">Short edge</option>
                  </select>
                </label>
                <label>
                  Layout
                  <select
                    value={settings.orientation}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, orientation: e.target.value }))
                    }
                  >
                    <option value="auto">Auto</option>
                    <option value="portrait">Portrait</option>
                    <option value="landscape">Landscape</option>
                  </select>
                </label>
                <label>
                  Paper
                  <input
                    value={settings.paper}
                    onChange={(e) => setSettings((s) => ({ ...s, paper: e.target.value }))}
                    placeholder="A4"
                  />
                </label>
                <label>
                  Page range
                  <input
                    value={settings.range}
                    onChange={(e) => setSettings((s) => ({ ...s, range: e.target.value }))}
                    placeholder="1-3,5"
                  />
                </label>
                <label>
                  Pages per sheet (n-up)
                  <input
                    type="number"
                    min={1}
                    max={16}
                    value={settings.nup}
                    onChange={(e) => setSettings((s) => ({ ...s, nup: e.target.value }))}
                  />
                </label>
                <label>
                  Scale
                  <select
                    value={settings.scale}
                    onChange={(e) => setSettings((s) => ({ ...s, scale: e.target.value }))}
                  >
                    <option value="fit">Fit</option>
                    <option value="actual">Actual</option>
                    <option value="custom">Custom</option>
                  </select>
                </label>
                <label>
                  Zoom %
                  <input
                    type="number"
                    min={10}
                    max={400}
                    value={settings.zoom}
                    onChange={(e) => setSettings((s) => ({ ...s, zoom: e.target.value }))}
                  />
                </label>
                <label>
                  Quality
                  <select
                    value={settings.quality}
                    onChange={(e) => setSettings((s) => ({ ...s, quality: e.target.value }))}
                  >
                    <option value="draft">Draft</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                  </select>
                </label>
                <label>
                  Collate
                  <select
                    value={settings.collate}
                    onChange={(e) => setSettings((s) => ({ ...s, collate: e.target.value }))}
                  >
                    <option value="0">No</option>
                    <option value="1">Yes</option>
                  </select>
                </label>
              </div>
              <div className="actions">
                <button
                  type="button"
                  disabled={printing}
                  onClick={printSelected}
                >
                  Print to selected printers
                </button>
                {file && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={printing}
                    onClick={clearDocumentSelection}
                  >
                    Cancel
                  </button>
                )}
                <span className="muted">{selectionHint}</span>
              </div>
            </div>
            <div className="file-preview">
              <div className="file-preview-meta">
                {file
                  ? `${file.name} · ${formatFileSize(file.size)} · ${file.type || 'unknown type'}`
                  : 'No file selected'}
              </div>
              <div
                ref={isPdf ? pdfPreviewViewportRef : undefined}
                className={`file-preview-frame${settings.color === 'mono' ? ' is-bw' : ''}${isPdf ? ' is-pdf' : ''}${isText ? ' is-text' : ''}`}
              >
                {!file && (
                  <div className="file-preview-placeholder">Select a document to preview</div>
                )}
                {file && isImage && previewUrl && (
                  <div
                    className="file-preview-sheet"
                    style={{ aspectRatio: `${previewPageWidth} / ${previewPageHeight}` }}
                  >
                    <div
                      className="file-preview-sheet-grid"
                      style={{
                        gridTemplateColumns: `repeat(${previewColumns}, minmax(0, 1fr))`,
                        gridTemplateRows: `repeat(${previewRows}, minmax(0, 1fr))`,
                      }}
                    >
                      {Array.from({ length: previewNup }, (_, index) => (
                        <div className="file-preview-cell" key={index}>
                          {index === 0 && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={previewUrl}
                              alt={file.name}
                              className={settings.scale === 'actual' ? 'is-actual' : undefined}
                              style={{ transform: `scale(${previewZoom / 100})` }}
                              onLoad={(event) =>
                                setPreviewImageDimensions({
                                  width: event.currentTarget.naturalWidth,
                                  height: event.currentTarget.naturalHeight,
                                })
                              }
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {file && isPdf && previewUrl && (
                  <>
                    {pdfPreviewLoading && (
                      <div className="file-preview-placeholder">Loading PDF preview...</div>
                    )}
                    {!pdfPreviewLoading && pdfPreviewError && (
                      <div className="file-preview-placeholder">
                        {pdfPreviewError}
                      </div>
                    )}
                    {!pdfPreviewLoading && !pdfPreviewError && (
                      <div className="pdf-preview-stack">
                        {Array.from(
                          { length: Math.ceil(pdfPreviewUrls.length / previewNup) },
                          (_, sheetIndex) => (
                            <div
                              className="file-preview-sheet pdf-preview-sheet"
                              key={sheetIndex}
                              style={{ aspectRatio: `${previewPageWidth} / ${previewPageHeight}` }}
                            >
                              <div
                                className="file-preview-sheet-grid"
                                style={{
                                  gridTemplateColumns: `repeat(${previewColumns}, minmax(0, 1fr))`,
                                  gridTemplateRows: `repeat(${previewRows}, minmax(0, 1fr))`,
                                }}
                              >
                                {Array.from({ length: previewNup }, (_, nupIndex) => {
                                  const pageIndex = sheetIndex * previewNup + nupIndex;
                                  return (
                                    <div className="file-preview-cell" key={nupIndex}>
                                      {pdfPreviewUrls[pageIndex] && (
                                        // eslint-disable-next-line @next/next/no-img-element
                                        <img
                                          src={pdfPreviewUrls[pageIndex]}
                                          alt={`${file.name} page ${pageIndex + 1}`}
                                          className={settings.scale === 'actual' ? 'is-actual' : undefined}
                                          style={{ transform: `scale(${previewZoom / 100})` }}
                                        />
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )
                        )}
                      </div>
                    )}
                  </>
                )}
                {file && isText && (
                  textPreviewLoading ? (
                    <div className="file-preview-placeholder">Loading text preview...</div>
                  ) : textPreviewError ? (
                    <div className="file-preview-placeholder">{textPreviewError}</div>
                  ) : (
                    <pre className="file-preview-text">{textPreviewContent}</pre>
                  )
                )}
                {file && !isImage && !isPdf && !isText && (
                  <div className="file-preview-placeholder">
                    Preview not available for this file type.
                    <br />
                    Selected: {file.name}
                  </div>
                )}
              </div>
              <div className="file-preview-settings" aria-label="Current print settings">
                {[
                  ['Copies', settings.copies || '1'],
                  ['Color', settings.color === 'mono' ? 'Black & White' : 'Color'],
                  [
                    'Duplex',
                    settings.duplex === 'long'
                      ? 'Long edge'
                      : settings.duplex === 'short'
                        ? 'Short edge'
                        : 'One-sided',
                  ],
                  ['Layout', settings.orientation],
                  ['Paper', settings.paper || 'A4 (default)'],
                  ['Page range', settings.range.trim() || 'All pages'],
                  ['Pages per sheet', String(previewNup)],
                  ['Scale', settings.scale],
                  ['Zoom', `${previewZoom}%`],
                  ['Quality', settings.quality],
                  ['Collate', settings.collate === '1' ? 'Yes' : 'No'],
                ].map(([label, value]) => (
                  <span key={label}>
                    <strong>{label}:</strong> {value}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        <div className="grid-2">
          <section>
            <h2>Selected printer queue</h2>
            <div className="actions" style={{ marginBottom: '0.75rem' }}>
              <button type="button" className="secondary" onClick={loadQueue}>
                Load queue
              </button>
            </div>
            <ul className="job-list">
              {!jobs.length && (
                <li className="empty">Select a single printer, then load queue</li>
              )}
              {jobs.map((j) => (
                <li key={String(j.id)} className="job-item">
                  <div>
                    <div>
                      <strong>#{j.id}</strong> {j.document || ''}
                    </div>
                    <div className="printer-meta">{j.status || ''}</div>
                  </div>
                  <button type="button" className="danger" onClick={() => cancelJob(j.id)}>
                    Cancel
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h2>Print order history</h2>
            <ul className="order-list">
              {!orders.length && <li className="empty">No orders yet</li>}
              {orders.map((o, i) => (
                <li key={`${o.ts}-${o.filename}-${i}`} className="order-item">
                  <div>
                    <div>
                      <span className={`badge ${o.success ? 'ok' : 'fail'}`}>
                        {o.success ? 'OK' : 'FAIL'}
                      </span>{' '}
                      <strong>{o.filename || ''}</strong>
                    </div>
                    <div className="printer-meta">
                      {o.host || ''} · {o.printer || ''} · {o.time || ''}
                    </div>
                    <div className="printer-meta">{o.settings || ''}</div>
                    {o.message ? <div className="printer-meta">{o.message}</div> : null}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </main>

      {printProgress && (
        <div className="print-modal-backdrop">
          <section
            className="print-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="print-progress-title"
            aria-live="polite"
          >
            <div
              className={`print-status-icon ${printProgress.phase}`}
              aria-hidden="true"
            >
              {(printProgress.phase === 'preparing' || printProgress.phase === 'printing') && (
                <span className="print-spinner" />
              )}
              {printProgress.phase === 'done' && 'Done'}
              {printProgress.phase === 'partial' && '!'}
              {printProgress.phase === 'failed' && '!'}
            </div>
            <h2 id="print-progress-title">
              {printProgress.phase === 'preparing' && 'Preparing print job'}
              {printProgress.phase === 'printing' && 'Printing in progress'}
              {printProgress.phase === 'done' && 'Print request completed'}
              {printProgress.phase === 'partial' && 'Print completed with errors'}
              {printProgress.phase === 'failed' && 'Print failed'}
            </h2>
            <p className="print-progress-message">
              {printProgress.phase === 'preparing' &&
                `Preparing ${printProgress.filename}`}
              {printProgress.phase === 'printing' &&
                `Waiting for ${printProgress.currentPrinter} to finish printing (${printProgress.completed + 1} of ${printProgress.total})`}
              {printProgress.phase === 'done' &&
                `Printed on ${printProgress.successes} printer(s).`}
              {printProgress.phase === 'partial' &&
                `${printProgress.successes} printer(s) accepted the request; ${printProgress.failures.length} failed.`}
              {printProgress.phase === 'failed' &&
                (printProgress.successes
                  ? `The request failed on ${printProgress.failures.length} printer(s).`
                  : 'The print request could not be completed.')}
            </p>
            <div
              className="print-progress-track"
              role="progressbar"
              aria-label="Print request progress"
              aria-valuemin={0}
              aria-valuemax={printProgress.total}
              aria-valuenow={printProgress.completed}
            >
              <div
                className="print-progress-value"
                style={{
                  width: `${(printProgress.completed / printProgress.total) * 100}%`,
                }}
              />
              {(printProgress.phase === 'preparing' || printProgress.phase === 'printing') && (
                <div className="print-progress-motion" />
              )}
            </div>
            <p className="print-progress-count">
              {printProgress.completed} of {printProgress.total} printer(s) processed
            </p>
            {printProgress.failures.length > 0 && (
              <ul className="print-progress-errors">
                {printProgress.failures.map((failure, index) => (
                  <li key={`${failure}-${index}`}>{failure}</li>
                ))}
              </ul>
            )}
            <p className="print-progress-note">
              The request stays open until the printer finishes the job.
            </p>
            {!printing && (
              <div className="actions print-modal-actions">
                <button type="button" onClick={() => setPrintProgress(null)}>
                  Close
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {toast && <div className={`toast show ${toast.type}`}>{toast.message}</div>}
    </>
  );
}
