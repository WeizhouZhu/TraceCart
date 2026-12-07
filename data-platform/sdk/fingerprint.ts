import { DATA_VERSION } from "../../contracts/data-version";
// 能力组件保存摘要和支持状态，原始画布内容不进入研究记录。
const textEncoder = new TextEncoder();

async function sha256(value: string | Uint8Array) {
  if (!globalThis.crypto?.subtle) return null;
  const bytes = typeof value === "string" ? textEncoder.encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function canvasComponent() {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 80;
    const context = canvas.getContext("2d");
    if (!context) return { supported: false };
    context.textBaseline = "alphabetic";
    context.fillStyle = "#f60";
    context.fillRect(14, 8, 90, 36);
    context.fillStyle = "#069";
    context.font = "17px Arial";
    context.fillText("Market 123 🛒", 4, 54);
    context.globalCompositeOperation = "multiply";
    context.fillStyle = "rgba(102, 204, 0, 0.7)";
    context.beginPath();
    context.arc(160, 35, 28, 0, Math.PI * 2);
    context.fill();
    return { supported: true, hash: await sha256(canvas.toDataURL()) };
  } catch (error) {
    return { supported: true, error: error instanceof Error ? error.name : "unknown" };
  }
}

async function webglComponent() {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const gl = canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl") as WebGLRenderingContext | null;
    if (!gl) return { supported: false };
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    const extensions = gl.getSupportedExtensions() ?? [];
    gl.clearColor(0.17, 0.31, 0.53, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return {
      supported: true,
      vendor: String(gl.getParameter(gl.VENDOR) ?? ""),
      renderer: String(gl.getParameter(gl.RENDERER) ?? ""),
      unmaskedVendor: debug ? String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) ?? "") : null,
      unmaskedRenderer: debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) ?? "") : null,
      version: String(gl.getParameter(gl.VERSION) ?? ""),
      shadingLanguageVersion: String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION) ?? ""),
      maxTextureSize: Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) ?? 0),
      extensions,
      renderHash: await sha256(new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4).map((_, index, data) => {
        if (index === 0) gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return data[index];
      })),
    };
  } catch (error) {
    return { supported: true, error: error instanceof Error ? error.name : "unknown" };
  }
}

async function audioComponent() {
  const OfflineContext = globalThis.OfflineAudioContext;
  if (!OfflineContext) return { supported: false };
  try {
    const context = new OfflineContext(1, 4_410, 44_100);
    const oscillator = context.createOscillator();
    const compressor = context.createDynamicsCompressor();
    oscillator.type = "triangle";
    oscillator.frequency.value = 10_000;
    compressor.threshold.value = -50;
    compressor.knee.value = 40;
    compressor.ratio.value = 12;
    compressor.attack.value = 0;
    compressor.release.value = 0.25;
    oscillator.connect(compressor);
    compressor.connect(context.destination);
    oscillator.start(0);
    const rendered = await context.startRendering();
    const samples = rendered.getChannelData(0).slice(3_500);
    return { supported: true, sampleRate: rendered.sampleRate, hash: await sha256(new Uint8Array(samples.buffer)) };
  } catch (error) {
    return { supported: true, error: error instanceof Error ? error.name : "unknown" };
  }
}

async function permissionStates() {
  const result: Record<string, string> = {};
  if (!navigator.permissions?.query) return result;
  for (const name of ["geolocation", "notifications", "camera", "microphone", "clipboard-read"] as PermissionName[]) {
    try { result[name] = (await navigator.permissions.query({ name })).state; } catch { result[name] = "unsupported"; }
  }
  return result;
}

function storageCapabilities() {
  const test = (storage: Storage | undefined) => {
    if (!storage) return false;
    try { storage.setItem("__tc_probe", "1"); storage.removeItem("__tc_probe"); return true; } catch { return false; }
  };
  return {
    cookieEnabled: navigator.cookieEnabled,
    localStorage: test(globalThis.localStorage),
    sessionStorage: test(globalThis.sessionStorage),
    indexedDb: "indexedDB" in globalThis,
    cacheStorage: "caches" in globalThis,
  };
}

function fontSummary() {
  const candidates = ["Arial", "Times New Roman", "Courier New", "Microsoft YaHei", "SimSun", "PingFang SC", "Noto Sans CJK SC", "Ubuntu", "Roboto", "Helvetica Neue"];
  if (!document.fonts?.check) return { supported: false, available: [] };
  return { supported: true, available: candidates.filter((font) => document.fonts.check(`16px "${font}"`)) };
}

export async function collectBrowserSnapshot(pageViewId: string, dataVersion = DATA_VERSION) {
  const connection = (navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number; rtt?: number; saveData?: boolean } }).connection;
  const userAgentData = (navigator as Navigator & { userAgentData?: { brands?: unknown; mobile?: boolean; platform?: string } }).userAgentData;
  return {
    snapshotId: crypto.randomUUID(),
    pageViewId,
    clientTimestamp: new Date().toISOString(),
    dataVersion,
    components: {
      navigator: {
        userAgent: navigator.userAgent,
        userAgentData: userAgentData ? { brands: userAgentData.brands, mobile: userAgentData.mobile, platform: userAgentData.platform } : null,
        platform: navigator.platform,
        vendor: navigator.vendor,
        languages: navigator.languages,
        hardwareConcurrency: navigator.hardwareConcurrency,
        deviceMemory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
        maxTouchPoints: navigator.maxTouchPoints,
        webdriver: navigator.webdriver,
        pdfViewerEnabled: navigator.pdfViewerEnabled,
      },
      locale: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, locale: Intl.DateTimeFormat().resolvedOptions().locale },
      display: {
        screenWidth: screen.width, screenHeight: screen.height,
        availableWidth: screen.availWidth, availableHeight: screen.availHeight,
        colorDepth: screen.colorDepth, pixelDepth: screen.pixelDepth,
        viewportWidth: innerWidth, viewportHeight: innerHeight,
        outerWidth, outerHeight, devicePixelRatio,
      },
      preferences: {
        colorSchemeDark: matchMedia("(prefers-color-scheme: dark)").matches,
        reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
        forcedColors: matchMedia("(forced-colors: active)").matches,
      },
      storage: storageCapabilities(),
      capabilities: {
        webAssembly: "WebAssembly" in globalThis,
        webGpu: "gpu" in navigator,
        webRtc: "RTCPeerConnection" in globalThis,
        serviceWorker: "serviceWorker" in navigator,
        sharedWorker: "SharedWorker" in globalThis,
        broadcastChannel: "BroadcastChannel" in globalThis,
        visualViewport: "visualViewport" in globalThis,
        pointerEvent: "PointerEvent" in globalThis,
        touchEvent: "TouchEvent" in globalThis,
      },
      network: connection ? { effectiveType: connection.effectiveType, downlink: connection.downlink, rtt: connection.rtt, saveData: connection.saveData } : null,
      plugins: Array.from(navigator.plugins ?? [], (plugin) => ({ name: plugin.name, filename: plugin.filename })),
      mimeTypes: Array.from(navigator.mimeTypes ?? [], (mime) => mime.type),
      fonts: fontSummary(),
      permissions: await permissionStates(),
      canvas: await canvasComponent(),
      webgl: await webglComponent(),
      audio: await audioComponent(),
    },
  };
}
